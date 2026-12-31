import { Permission, Role, ProjectRole, PermissionScope, getPermissionScope } from './permission-definitions';
import { User } from '@/models/User';
import { Project } from '@/models/Project';
import { CustomRole } from '@/models/CustomRole';
import { isProjectTeamMember } from './project-team-membership';
import { getCachedPermissions } from './permission-cache';

export interface UserPermissions {
  globalPermissions: Permission[];
  projectPermissions: Map<string, Permission[]>; // projectId -> permissions
  userRole: Role;
  customRole?: {
    _id: string;
    name: string;
    permissions: Permission[];
  };
  projectRoles: Map<string, ProjectRole>; // projectId -> projectRole
}

/** Org roles that may read their projects but not add work to them (Q6). */
export const READ_ONLY_ORG_ROLES = new Set<Role>([Role.VIEWER, Role.CLIENT]);
const CREATE_WORK_PERMISSIONS = new Set<Permission>([
  Permission.TASK_CREATE,
  Permission.STORY_CREATE,
  Permission.EPIC_CREATE
]);

export class PermissionService {
  /** Cached per user (read-only; do not mutate the returned object). */
  static getUserPermissions(userId: string): Promise<UserPermissions> {
    const id = String(userId);
    return getCachedPermissions(id, () => this.loadUserPermissions(id));
  }

  private static async loadUserPermissions(userId: string): Promise<UserPermissions> {
    const user: any = await User.findById(userId)
      .select('_id role customRole')
      .populate('customRole', '_id name permissions')
      .lean();

    if (!user) {
      throw new Error('User not found');
    }

    // Get global permissions based on user role and custom role
    let globalPermissions = this.getGlobalPermissions(user.role as Role);

    // If user has a custom role, merge those permissions
    if (user.customRole) {
      const customRole = user.customRole as any;
      globalPermissions = Array.from(new Set([...globalPermissions, ...customRole.permissions]));
    }

    // Get project-specific permissions
    const projectPermissions = new Map<string, Permission[]>();
    const projectRoles = new Map<string, ProjectRole>();

    // Find all projects where user is a team member
    const projects = await Project.find({
      // F22: a soft-deleted project gives its members no access.
      is_deleted: { $ne: true },
      $or: [
        // `teamMembers` is an array of subdocuments ({ memberId, hourlyRate }),
        // so the member id lives one level down. Matching the array itself never
        // hit, which meant a project the user is ONLY a team member of was never
        // loaded here and they ended up with no project permissions at all.
        { 'teamMembers.memberId': user._id },
        { createdBy: user._id },
        { client: user._id },
        { 'projectRoles.user': user._id }
      ]
    })
      // Only fetch fields needed by getUserProjectRole / isProjectTeamMember.
      .select('_id createdBy client teamMembers.memberId projectRoles')
      .lean<any[]>();

    for (const project of projects) {
      const projectRole = this.getUserProjectRole(user, project);
      const permissions = this.getProjectPermissions(projectRole);

      // Viewers and clients never create work items, even when added to a
      // project's team (which makes them project members).
      const allowed = READ_ONLY_ORG_ROLES.has(user.role as Role)
        ? permissions.filter((permission) => !CREATE_WORK_PERMISSIONS.has(permission))
        : permissions;

      projectPermissions.set(project._id.toString(), allowed);
      projectRoles.set(project._id.toString(), projectRole);
    }

    return {
      globalPermissions,
      projectPermissions,
      userRole: user.role as Role,
      customRole: user.customRole ? {
        _id: (user.customRole as any)._id.toString(),
        name: (user.customRole as any).name,
        permissions: (user.customRole as any).permissions
      } : undefined,
      projectRoles
    };
  }

  static async hasPermission(
    userId: string,
    permission: Permission,
    projectId?: string
  ): Promise<boolean> {
    const userPermissions = await this.getUserPermissions(userId);
    return this.hasPermissionIn(userPermissions, permission, projectId);
  }

  /**
   * Is `permission` actually granted to the user's role (or custom role)?
   *
   * Use this, not `hasPermissionIn`, when an OWN-scoped permission
   * (`user:read`, `user:update`, …) guards data about *other* people.
   * `hasPermissionIn` answers "may they act on their own record", which is
   * always yes for OWN permissions, so it would let every role through.
   */
  static isGrantedIn(userPermissions: UserPermissions, permission: Permission): boolean {
    return userPermissions.globalPermissions.includes(permission);
  }

  /**
   * Same check as `hasPermission`, against permissions already loaded with
   * `getUserPermissions`. Each `hasPermission` call re-reads the user and all
   * their projects, so a route needing several checks should load once and
   * use this.
   */
  static hasPermissionIn(
    userPermissions: UserPermissions,
    permission: Permission,
    projectId?: string
  ): boolean {
    const scope = getPermissionScope(permission);

    switch (scope) {
      case PermissionScope.GLOBAL:
        return userPermissions.globalPermissions.includes(permission);

      case PermissionScope.PROJECT:
        // A permission granted globally (via the user's org-wide role, e.g. Admin
        // or Project Manager) already applies across the organization. Don't
        // additionally require the referenced project to still exist/resolve -
        // that would incorrectly block deletion of things like sprints whose
        // project can't be looked up, even though the role grant is unconditional.
        if (userPermissions.globalPermissions.includes(permission)) {
          return true;
        }

        if (!projectId) {
          // For project-scoped permissions without a global grant, we need a project context
          return false;
        }

        // Check project-specific permissions
        const projectPermissions = userPermissions.projectPermissions.get(projectId);
        return projectPermissions ? projectPermissions.includes(permission) : false;

      case PermissionScope.OWN:
        // For own permissions, user always has access to their own resources
        return true;

      default:
        return false;
    }
  }

  static async hasAnyPermission(
    userId: string,
    permissions: Permission[],
    projectId?: string
  ): Promise<boolean> {
    for (const permission of permissions) {
      if (await this.hasPermission(userId, permission, projectId)) {
        return true;
      }
    }
    return false;
  }

  static async hasAllPermissions(
    userId: string,
    permissions: Permission[],
    projectId?: string
  ): Promise<boolean> {
    for (const permission of permissions) {
      if (!(await this.hasPermission(userId, permission, projectId))) {
        return false;
      }
    }
    return true;
  }

  static async canAccessProject(userId: string, projectId: string): Promise<boolean> {
    const userPermissions = await this.getUserPermissions(userId);

    // Check if user has PROJECT_VIEW_ALL permission (allows viewing all projects)
    if (userPermissions.globalPermissions.includes(Permission.PROJECT_VIEW_ALL)) {
      // Verify the project belongs to the user's organization
      const user = await User.findById(userId);
      if (user) {
        const project = await Project.findById(projectId);
        if (project && user.organization.toString() === project.organization.toString()) {
          return true;
        }
      }
    }

    // Admin and Super Admin can access all projects (backward compatibility)
    if (userPermissions.userRole === Role.ADMIN || userPermissions.userRole === Role.SUPER_ADMIN) {
      return true;
    }

    // Check if user has access to this specific project
    return userPermissions.projectPermissions.has(projectId);
  }

  /**
   * `canAccessProject` against permissions already loaded, for a project the
   * caller has already fetched. The caller must check the project belongs to
   * the user's organisation; this only answers "may this user see it".
   */
  static canAccessProjectIn(userPermissions: UserPermissions, projectId: string): boolean {
    if (userPermissions.globalPermissions.includes(Permission.PROJECT_VIEW_ALL)) return true;
    if (userPermissions.userRole === Role.ADMIN || userPermissions.userRole === Role.SUPER_ADMIN) return true;
    return userPermissions.projectPermissions.has(projectId);
  }

  static async canManageProject(userId: string, projectId: string): Promise<boolean> {
    return this.hasPermission(userId, Permission.PROJECT_UPDATE, projectId);
  }

  static async getAccessibleProjects(userId: string): Promise<string[]> {
    const userPermissions = await this.getUserPermissions(userId);

    // Check if user has PROJECT_VIEW_ALL permission (allows viewing all projects)
    if (userPermissions.globalPermissions.includes(Permission.PROJECT_VIEW_ALL)) {
      const user = await User.findById(userId);
      if (user) {
        const allProjects = await Project.find({
          organization: user.organization,
          is_deleted: { $ne: true }
        }).select('_id');
        return allProjects.map(p => p._id.toString());
      }
    }

    // Admin and Super Admin can access all projects (backward compatibility)
    if (userPermissions.userRole === Role.ADMIN || userPermissions.userRole === Role.SUPER_ADMIN) {
      const user = await User.findById(userId);
      if (user) {
        const allProjects = await Project.find({
          organization: user.organization,
          is_deleted: { $ne: true }
        }).select('_id');
        return allProjects.map(p => p._id.toString());
      }
    }

    // Return projects where user has access
    return Array.from(userPermissions.projectPermissions.keys());
  }

  static async filterProjectsByAccess(userId: string, projectIds: string[]): Promise<string[]> {
    const accessibleProjects = await this.getAccessibleProjects(userId);
    return projectIds.filter(id => accessibleProjects.includes(id));
  }

  private static getGlobalPermissions(role: Role): Permission[] {
    const { ROLE_PERMISSIONS } = require('./permission-definitions');
    return ROLE_PERMISSIONS[role] || [];
  }

  private static getProjectPermissions(projectRole: ProjectRole): Permission[] {
    const { PROJECT_ROLE_PERMISSIONS } = require('./permission-definitions');
    return PROJECT_ROLE_PERMISSIONS[projectRole] || [];
  }

  private static getUserProjectRole(user: any, project: any): ProjectRole {
    // Check if user has a specific project role assigned
    if (project.projectRoles && project.projectRoles.length > 0) {
      const userProjectRole = project.projectRoles.find(
        (role: any) => role.user.toString() === user._id.toString()
      );

      if (userProjectRole) {
        return userProjectRole.role as ProjectRole;
      }
    }

    // Check if user is the project creator
    if (project.createdBy.toString() === user._id.toString()) {
      return ProjectRole.PROJECT_MANAGER;
    }

    // Check if user is the client
    if (project.client && project.client.toString() === user._id.toString()) {
      return ProjectRole.PROJECT_CLIENT;
    }

    // Check if user is a team member
    // `teamMembers` holds subdocuments ({ memberId, hourlyRate }), not bare
    // ObjectIds. Comparing the subdocument itself never matched, so every team
    // member fell through to PROJECT_VIEWER and lost their project-scoped
    // stand-up permissions.
    //
    // `isProjectTeamMember` is the only place that knows the shape, so this
    // keeps working if the Project.find above ever starts populating
    // `teamMembers.memberId` - an inline comparison would quietly drop every
    // member back to PROJECT_VIEWER the day that happens.
    const isTeamMember = isProjectTeamMember(project, user._id);

    if (isTeamMember) {
      // Default to project member, but could be enhanced with specific project roles
      return ProjectRole.PROJECT_MEMBER;
    }

    // Default to viewer if user has some access but no specific role
    return ProjectRole.PROJECT_VIEWER;
  }

  static async requirePermission(
    userId: string,
    permission: Permission,
    projectId?: string
  ): Promise<void> {
    const hasPermission = await this.hasPermission(userId, permission, projectId);

    if (!hasPermission) {
      throw new Error(`Insufficient permissions: ${permission}`);
    }
  }

  static async requireAnyPermission(
    userId: string,
    permissions: Permission[],
    projectId?: string
  ): Promise<void> {
    const hasAnyPermission = await this.hasAnyPermission(userId, permissions, projectId);

    if (!hasAnyPermission) {
      throw new Error(`Insufficient permissions: ${permissions.join(', ')}`);
    }
  }

  static async requireAllPermissions(
    userId: string,
    permissions: Permission[],
    projectId?: string
  ): Promise<void> {
    const hasAllPermissions = await this.hasAllPermissions(userId, permissions, projectId);

    if (!hasAllPermissions) {
      throw new Error(`Insufficient permissions: ${permissions.join(', ')}`);
    }
  }

  static async requireProjectAccess(userId: string, projectId: string): Promise<void> {
    const canAccess = await this.canAccessProject(userId, projectId);

    if (!canAccess) {
      throw new Error('Access denied to project');
    }
  }

  static async requireProjectManagement(userId: string, projectId: string): Promise<void> {
    const canManage = await this.canManageProject(userId, projectId);

    if (!canManage) {
      throw new Error('Project management access denied');
    }
  }
}

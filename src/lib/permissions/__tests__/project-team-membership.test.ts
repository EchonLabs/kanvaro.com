import mongoose from 'mongoose';
import { isProjectAssignableMember, isProjectTeamMember } from '../project-team-membership';

describe('isProjectTeamMember', () => {
  const USER = new mongoose.Types.ObjectId();
  const OTHER = new mongoose.Types.ObjectId();

  it('matches the real subdocument shape', () => {
    const project = { teamMembers: [{ memberId: OTHER }, { memberId: USER, hourlyRate: 40 }] };

    expect(isProjectTeamMember(project, USER)).toBe(true);
    expect(isProjectTeamMember(project, USER.toString())).toBe(true);
  });

  it('matches a populated memberId', () => {
    const project = { teamMembers: [{ memberId: { _id: USER, firstName: 'Dev' } }] };

    expect(isProjectTeamMember(project, USER.toString())).toBe(true);
  });

  it('still matches a legacy flat id element', () => {
    expect(isProjectTeamMember({ teamMembers: [USER] }, USER.toString())).toBe(true);
    expect(isProjectTeamMember({ teamMembers: [USER.toString()] }, USER)).toBe(true);
  });

  it('still matches a legacy flat element that has been populated', () => {
    const project = { teamMembers: [{ _id: USER, firstName: 'Dev' }] };

    expect(isProjectTeamMember(project, USER.toString())).toBe(true);
  });

  it('rejects a non-member', () => {
    expect(isProjectTeamMember({ teamMembers: [{ memberId: OTHER }] }, USER)).toBe(false);
  });

  // The failure mode this helper exists to prevent: a subdocument stringifies
  // to something that must never be treated as an id match.
  it('never matches on a stringified subdocument', () => {
    const project = { teamMembers: [{ memberId: OTHER }] };

    expect(isProjectTeamMember(project, '[object Object]')).toBe(false);
    expect(isProjectTeamMember(project, String({ memberId: OTHER }))).toBe(false);
  });

  it('is false for missing, empty or malformed input', () => {
    expect(isProjectTeamMember(null, USER)).toBe(false);
    expect(isProjectTeamMember(undefined, USER)).toBe(false);
    expect(isProjectTeamMember({}, USER)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: [] }, USER)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: 'nope' }, USER)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: [null, undefined, {}] }, USER)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: [{ memberId: USER }] }, null)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: [{ memberId: USER }] }, undefined)).toBe(false);
    expect(isProjectTeamMember({ teamMembers: [{ memberId: USER }] }, '')).toBe(false);
  });
});

describe('isProjectAssignableMember', () => {
  const USER = new mongoose.Types.ObjectId();

  it('accepts a user given a working role through projectRoles', () => {
    for (const role of ['project_manager', 'project_member', 'project_qa_lead', 'project_tester']) {
      expect(isProjectAssignableMember({ projectRoles: [{ user: USER, role }] }, USER)).toBe(true);
    }
  });

  it('leaves out users whose only role is project_client or project_viewer', () => {
    for (const role of ['project_client', 'project_viewer']) {
      expect(isProjectAssignableMember({ projectRoles: [{ user: USER, role }] }, USER)).toBe(false);
    }
    // ...but a working role next to a viewer entry for someone else still counts
    expect(isProjectAssignableMember({
      projectRoles: [{ user: new mongoose.Types.ObjectId(), role: 'project_viewer' }, { user: USER, role: 'project_tester' }]
    }, USER)).toBe(true);
  });

  it('still accepts team members and the creator', () => {
    expect(isProjectAssignableMember({ teamMembers: [{ memberId: USER }] }, USER)).toBe(true);
    expect(isProjectAssignableMember({ createdBy: USER }, USER)).toBe(true);
  });
});

import mongoose, { Schema, Document } from 'mongoose'
import { clearPermissionCacheOnWrite } from '@/lib/permissions/permission-cache'
import { TASK_STATUS_CATEGORIES, type TaskStatusCategory } from '@/constants/taskStatuses'

export interface IProject extends Document {
  name: string
  description: string
  status: 'draft' | 'planning' | 'active' | 'on_hold' | 'completed' | 'cancelled'
  priority: 'low' | 'medium' | 'high' | 'critical'
  isDraft: boolean
  isBillableByDefault: boolean
  organization: mongoose.Types.ObjectId
  createdBy: mongoose.Types.ObjectId
  teamMembers: Array<{
    memberId: mongoose.Types.ObjectId
    hourlyRate?: number
  }>
  memberRates?: Array<{
    user: mongoose.Types.ObjectId
    hourlyRate: number
  }>
  client?: mongoose.Types.ObjectId
  projectNumber: number
  // Project-specific roles for team members
  projectRoles: {
    user: mongoose.Types.ObjectId
    role: 'project_manager' | 'project_member' | 'project_viewer' | 'project_client' | 'project_account_manager' | 'project_qa_lead' | 'project_tester'
    assignedBy: mongoose.Types.ObjectId
    assignedAt: Date
  }[]
  startDate: Date
  endDate?: Date
  budget?: {
    total: number
    spent: number
    currency: string
    categories: {
      materials: number
      overhead: number
      external: number
    }
    lastUpdated: Date
    updatedBy: mongoose.Types.ObjectId
  }
  accountManager?: mongoose.Types.ObjectId
  settings: {
    allowTimeTracking: boolean
    allowManualTimeSubmission: boolean
    allowExpenseTracking: boolean
    requireApproval: boolean
    notifications: {
      taskUpdates: boolean
      budgetAlerts: boolean
      deadlineReminders: boolean
    }
    kanbanStatuses?: Array<{
      key: string
      title: string
      color?: string
      order: number
      // What this status means, independent of its label. Optional: when unset,
      // resolveTaskStatusCategory() falls back to the built-in map, so existing
      // projects need no migration.
      category?: TaskStatusCategory
    }>
    taskCategories?: Array<{
      key: string
      title: string
      order: number
    }>
  }
  tags: string[]
  customFields: Record<string, any>
  attachments: {
    name: string
    url: string
    size: number
    type: string
    uploadedBy: mongoose.Types.ObjectId
    uploadedAt: Date
  }[]
  externalLinks?: {
    figma?: string[]
    documentation?: string[]
  }
  // Test management - versions array
  versions: {
    name: string
    version: string
    description?: string
    releaseDate?: Date
    isReleased: boolean
    createdBy: mongoose.Types.ObjectId
    createdAt: Date
  }[]
  archived: boolean
  /** Soft delete (F22): hidden everywhere, children kept so it can be undone. */
  is_deleted?: boolean
  deletedAt?: Date
  deletedBy?: mongoose.Types.ObjectId
  createdAt: Date
  updatedAt: Date
}

const ProjectSchema = new Schema<IProject>({
  name: { type: String, required: true, trim: true },
  description: String,
  status: { 
    type: String, 
    enum: ['draft', 'planning', 'active', 'on_hold', 'completed', 'cancelled'],
    default: 'planning'
  },
  priority: {
    type: String,
    enum: ['low', 'medium', 'high', 'critical'],
    default: 'medium'
  },
  isDraft: { type: Boolean, default: false },
  organization: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  projectNumber: { type: Number, required: true },
  teamMembers: [{
    memberId: { type: Schema.Types.ObjectId, ref: 'User' },
    hourlyRate: { type: Number, min: 0 }
  }],
  isBillableByDefault: { type: Boolean, default: true },
  memberRates: [{
    user: { type: Schema.Types.ObjectId, ref: 'User' },
    hourlyRate: Number
  }],
  client: { type: Schema.Types.ObjectId, ref: 'User' },
  // Project-specific roles
  projectRoles: [{
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: { 
      type: String, 
      enum: ['project_manager', 'project_member', 'project_viewer', 'project_client', 'project_account_manager', 'project_qa_lead', 'project_tester'],
      required: true 
    },
    assignedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    assignedAt: { type: Date, default: Date.now }
  }],
  startDate: { type: Date, required: true },
  endDate: Date,
  budget: {
    total: Number,
    spent: { type: Number, default: 0 },
    currency: { type: String, default: 'USD' },
    categories: {
      materials: { type: Number, default: 0 },
      overhead: { type: Number, default: 0 },
      external: { type: Number, default: 0 }
    },
    defaultHourlyRate: { type: Number, default: 0 },
    lastUpdated: { type: Date, default: Date.now },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' }
  },
  accountManager: { type: Schema.Types.ObjectId, ref: 'User' },
  settings: {
    allowTimeTracking: { type: Boolean, default: true },
    allowManualTimeSubmission: { type: Boolean, default: true },
    allowExpenseTracking: { type: Boolean, default: true },
    requireApproval: { type: Boolean, default: false },
    notifications: {
      taskUpdates: { type: Boolean, default: true },
      budgetAlerts: { type: Boolean, default: true },
      deadlineReminders: { type: Boolean, default: true }
    },
    kanbanStatuses: [{
      key: { type: String, required: true },
      title: { type: String, required: true },
      color: String,
      order: { type: Number, required: true },
      category: { type: String, enum: TASK_STATUS_CATEGORIES }
    }],
    taskCategories: [{
      key: { type: String, required: true, trim: true, maxlength: 50 },
      title: { type: String, required: true, trim: true, maxlength: 50 },
      order: { type: Number, required: true }
    }]
  },
  tags: [{ type: String, trim: true }],
  customFields: { type: Schema.Types.Mixed, default: {} },
  attachments: [{
    name: { type: String, required: true },
    url: { type: String, required: true },
    size: { type: Number, required: true },
    type: { type: String, required: true },
    uploadedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    uploadedAt: { type: Date, default: Date.now }
  }],
  externalLinks: {
    figma: { type: [String], default: [] },
    documentation: { type: [String], default: [] }
  },
  // Test management - versions array
  versions: [{
    name: { type: String, required: true, trim: true, maxlength: 200 },
    version: { type: String, required: true, trim: true, maxlength: 50 },
    description: { type: String, maxlength: 1000 },
    releaseDate: Date,
    isReleased: { type: Boolean, default: false },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    createdAt: { type: Date, default: Date.now }
  }],
  archived: { type: Boolean, default: false },
  // Soft delete (F22). Queries filter `is_deleted: { $ne: true }`.
  is_deleted: { type: Boolean, default: false },
  deletedAt: Date,
  deletedBy: { type: Schema.Types.ObjectId, ref: 'User' }
}, {
  timestamps: true,
  minimize: false // Prevent Mongoose from removing empty objects
})

// Indexes
ProjectSchema.index({ organization: 1, status: 1 })
ProjectSchema.index({ organization: 1, priority: 1 })
ProjectSchema.index({ createdBy: 1 })
ProjectSchema.index({ 'teamMembers.memberId': 1 })
ProjectSchema.index({ organization: 1, 'teamMembers.memberId': 1 })
ProjectSchema.index({ organization: 1, name: 1 })
ProjectSchema.index({ startDate: 1, endDate: 1 })
ProjectSchema.index({ archived: 1 })
ProjectSchema.index({ organization: 1, archived: 1 })
ProjectSchema.index({ organization: 1, createdAt: -1 })
ProjectSchema.index({ organization: 1, updatedAt: -1 })
ProjectSchema.index({ organization: 1, status: 1, createdAt: -1 })
ProjectSchema.index({ organization: 1, projectNumber: 1 }, { unique: true })
ProjectSchema.index({ client: 1 })
ProjectSchema.index({ 'projectRoles.user': 1 })
ProjectSchema.index({ organization: 1, client: 1 })

// Team, client, creator and project-role changes must reach cached permissions at once.
clearPermissionCacheOnWrite(ProjectSchema)

export const Project = mongoose.models.Project || mongoose.model<IProject>('Project', ProjectSchema)

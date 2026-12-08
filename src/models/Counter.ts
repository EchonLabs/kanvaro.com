import mongoose, { Schema, Document } from 'mongoose'

export interface ICounter extends Document {
  scope: 'project' | 'task' | 'lesson'
  organization?: mongoose.Types.ObjectId
  project?: mongoose.Types.ObjectId
  seq: number
  updatedAt: Date
}

const CounterSchema = new Schema<ICounter>({
  scope: { type: String, enum: ['project', 'task', 'lesson'], required: true },
  organization: { type: Schema.Types.ObjectId, ref: 'Organization' },
  project: { type: Schema.Types.ObjectId, ref: 'Project' },
  seq: { type: Number, default: 0 },
  updatedAt: { type: Date, default: Date.now }
})

// Unique keys per scope
CounterSchema.index({ scope: 1, organization: 1 }, { unique: true, partialFilterExpression: { scope: 'project' } })
CounterSchema.index({ scope: 1, project: 1 }, { unique: true, partialFilterExpression: { scope: 'task' } })
CounterSchema.index({ scope: 1, project: 1, organization: 1 }, { unique: true, partialFilterExpression: { scope: 'lesson' } })

export const Counter = mongoose.models.Counter || mongoose.model<ICounter>('Counter', CounterSchema)

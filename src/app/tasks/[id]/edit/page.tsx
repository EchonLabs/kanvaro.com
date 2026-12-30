'use client'

import { useEffect, useState, useCallback, useMemo, useRef, ChangeEvent } from 'react'
import { useRouter, useParams } from 'next/navigation'
import { MainLayout } from '@/components/layout/MainLayout'
import { useBreadcrumb } from '@/contexts/BreadcrumbContext'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Textarea } from '@/components/ui/textarea'
import { RichTextEditor } from '@/components/ui/RichTextEditor'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useNotify } from '@/lib/notify'
import { Checkbox } from '@/components/ui/Checkbox'
import { AttachmentList } from '@/components/ui/AttachmentList'
import { Loader2, ArrowLeft, CheckCircle, Plus, Trash2, Target, User, Clock, Calendar, Paperclip, X, Settings2 } from 'lucide-react'
import { useAuthContext } from '@/contexts/AuthContext'
import { SubtasksEditor, SubtaskItem } from '@/components/tasks/SubtasksEditor'
import { TaskDependencies, syncTaskDependencies } from '@/components/tasks/TaskDependencies'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionGate } from '@/lib/permissions/permission-components'
import LoadDefaultCategoriesButton from '@/components/tasks/LoadDefaultCategoriesButton'
import TaskCategoryManagerModal from '@/components/tasks/TaskCategoryManagerModal'

const STATUS_OPTIONS = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'todo', label: 'To Do' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'review', label: 'Review' },
  { value: 'testing', label: 'Testing' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' }
] as const

type TaskStatus = typeof STATUS_OPTIONS[number]['value']
type TaskPriority = 'low' | 'medium' | 'high' | 'critical'
type TaskType = 'task' | 'bug' | 'feature' | 'improvement' | 'subtask'

type SubtaskStatus = TaskStatus

interface Subtask {
  _id?: string
  title: string
  description?: string
  status: SubtaskStatus
  isCompleted: boolean
  createdAt?: string
  updatedAt?: string
}

interface User {
  _id: string
  firstName: string
  lastName: string
  email: string
  projectHourlyRate?: number
}

interface Project {
  _id: string
  name: string
}

interface Story {
  _id: string
  title: string
  epic?: {
    _id: string
    title: string
  }
}

interface Epic {
  _id: string
  title: string
  project: {
    _id: string
    name: string
  }
}

interface TaskFormState {
  title: string
  description: string
  status: TaskStatus
  priority: TaskPriority
  type: TaskType
  project?: string
  assignedTo?: string
  dueDate?: string
  labels?: string
  estimatedHours?: number
  story?: string
  epic?: string
  isBillable?: boolean
  category?: string
  // storyPoints?: number
}

const mapTaskFormState = (data: any): TaskFormState => ({
  title: data?.title ?? '',
  description: data?.description ?? '',
  status: (data?.status ?? 'backlog') as TaskStatus,
  priority: (data?.priority ?? 'medium') as TaskPriority,
  type: (data?.type ?? 'task') as TaskType,
  project: data?.project?._id ?? undefined,
  assignedTo: data?.assignedTo?._id ?? undefined,
  dueDate: data?.dueDate ? new Date(data.dueDate).toISOString().split('T')[0] : undefined,
  labels: Array.isArray(data?.labels) ? data.labels.join(', ') : undefined,
  estimatedHours: typeof data?.estimatedHours === 'number' ? data.estimatedHours : undefined,
  story: data?.story?._id ?? data?.story ?? undefined,
  epic: data?.epic?._id ?? data?.epic ?? undefined,
  isBillable: typeof data?.isBillable === 'boolean' ? data.isBillable : undefined,
  category: typeof data?.category === 'string' ? data.category : undefined,
  // storyPoints: typeof data?.storyPoints === 'number' ? data.storyPoints : undefined
})

const mapSubtasksFromResponse = (input: any): SubtaskItem[] => {
  if (!Array.isArray(input)) return []
  return input.map((item: any) => ({
    _id: typeof item?._id === 'string' ? item._id : (item?._id ? String(item._id) : undefined),
    title: item?.title ?? '',
    description: item?.description ?? '',
    status: (item?.status ?? 'todo') as TaskStatus,
    isCompleted: typeof item?.isCompleted === 'boolean' ? item.isCompleted : item?.status === 'done',
    assignedTo: item?.assignedTo?._id || item?.assignedTo || undefined,
    story: item?.story?._id || item?.story || undefined,
    dueDate: item?.dueDate || undefined,
    type: item?.type || 'subtask',
    priority: item?.priority || 'medium',
    estimatedHours: item?.estimatedHours !== undefined && item?.estimatedHours !== null ? item.estimatedHours : undefined,
    subtasks: Array.isArray(item?.subtasks)
      ? item.subtasks.map((nested: any) => ({
          _id: typeof nested?._id === 'string' ? nested._id : (nested?._id ? String(nested._id) : undefined),
          title: nested?.title ?? '',
          description: nested?.description ?? '',
          status: (nested?.status ?? 'todo') as TaskStatus,
          isCompleted: typeof nested?.isCompleted === 'boolean' ? nested.isCompleted : nested?.status === 'done'
        }))
      : []
  }))
}

const sanitizeSubtasksForPayload = (subtasks: SubtaskItem[]) =>
  subtasks
    .filter((subtask) => subtask.title.trim().length > 0)
    .map((subtask) => ({
      _id: subtask._id,
      title: subtask.title.trim(),
      description: subtask.description?.trim() || undefined,
      status: subtask.status || 'todo',
      isCompleted: subtask.status === 'done' ? true : !!subtask.isCompleted,
      assignedTo: subtask.assignedTo || undefined,
      story: subtask.story || undefined,
      dueDate: subtask.dueDate || undefined,
      type: subtask.type || 'subtask',
      priority: subtask.priority || 'medium',
      estimatedHours: subtask.estimatedHours !== undefined && subtask.estimatedHours !== null && subtask.estimatedHours !== ''
        ? Number(subtask.estimatedHours)
        : undefined,
      subtasks: (subtask.subtasks || [])
        .filter((n) => n.title.trim().length > 0)
        .map((n) => ({
          _id: n._id,
          title: n.title.trim(),
          description: n.description?.trim() || undefined,
          status: n.status || 'todo',
          isCompleted: n.status === 'done' ? true : !!n.isCompleted
        }))
    }))

const normalizeSubtasksForCompare = (subtasks: SubtaskItem[]) =>
  sanitizeSubtasksForPayload(subtasks).map((subtask) => ({
    _id: subtask._id ?? null,
    title: subtask.title,
    description: subtask.description ?? '',
    status: subtask.status,
    isCompleted: subtask.isCompleted,
    assignedTo: subtask.assignedTo ?? null,
    story: subtask.story ?? null,
    dueDate: subtask.dueDate ? new Date(subtask.dueDate).toISOString().split('T')[0] : null,
    type: subtask.type ?? 'subtask',
    priority: subtask.priority ?? 'medium',
    estimatedHours: subtask.estimatedHours ?? null,
    subtasks: (subtask.subtasks || []).map((n) => ({
      _id: n._id ?? null,
      title: n.title,
      description: n.description ?? '',
      status: n.status,
      isCompleted: n.isCompleted
    }))
  }))

interface AttachmentDraft {
  _id?: string
  name: string
  url: string
  size: number
  type: string
  uploadedAt: string
  uploadedById?: string
  uploadedByName?: string
}

interface CurrentUser {
  id: string
  firstName: string
  lastName: string
  email: string
}

const mapAttachmentsFromResponse = (input: any): AttachmentDraft[] => {
  if (!Array.isArray(input)) return []
  return input
    .filter((item: any) => typeof item?.name === 'string' && typeof item?.url === 'string')
    .map((item: any) => {
      const uploadedBy = item?.uploadedBy
      const uploadedById =
        typeof uploadedBy === 'string'
          ? uploadedBy
          : typeof uploadedBy?._id === 'string'
            ? uploadedBy._id
            : undefined

      const uploadedByName =
        typeof uploadedBy === 'object' && uploadedBy !== null
          ? `${uploadedBy.firstName || ''} ${uploadedBy.lastName || ''}`.trim() ||
          uploadedBy.email ||
          'Unknown'
          : undefined

      return {
        _id: typeof item?._id === 'string' ? item._id : undefined,
        name: item.name,
        url: item.url,
        size: typeof item.size === 'number' ? item.size : 0,
        type: typeof item.type === 'string' ? item.type : 'application/octet-stream',
        uploadedAt: item.uploadedAt ? new Date(item.uploadedAt).toISOString() : new Date().toISOString(),
        uploadedById,
        uploadedByName
      }
    })
}

const normalizeAttachmentsForCompare = (attachments: AttachmentDraft[]) =>
  attachments.map((attachment) => ({
    name: attachment.name,
    url: attachment.url,
    size: attachment.size,
    type: attachment.type,
    uploadedById: attachment.uploadedById ?? null
  }))

const mapCurrentUser = (input: any): CurrentUser | null => {
  if (!input) return null
  const id = typeof input.id === 'string' ? input.id : (typeof input._id === 'string' ? input._id : '')
  if (!id) return null
  return {
    id,
    firstName: input.firstName || '',
    lastName: input.lastName || '',
    email: input.email || ''
  }
}

const extractAssigneeObjects = (data: any): Array<{
  _id: string
  firstName: string
  lastName: string
  email: string
  hourlyRate?: string
  deleted?: boolean
}> => {
  const assignees: Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
    deleted?: boolean
  }> = []

  if (Array.isArray(data?.assignedTo)) {
    data.assignedTo.forEach((assignee: any) => {

      let userId: string | undefined
      let firstName: string = ''
      let lastName: string = ''
      let email: string = ''
      let hourlyRate: string | undefined
      const deleted = Boolean(assignee?.user?.deleted)

      // New format: { user: populated User object, firstName, lastName, email, hourlyRate }
      if (typeof assignee === 'object' && assignee?.user) {
        if (typeof assignee.user === 'object' && assignee.user._id) {
          // Populated user object
          userId = String(assignee.user._id)
          firstName = assignee.user.firstName || assignee.firstName || ''
          lastName = assignee.user.lastName || assignee.lastName || ''
          email = assignee.user.email || assignee.email || ''
        } else {
          // User ObjectId string
          userId = String(assignee.user)
          firstName = assignee.firstName || ''
          lastName = assignee.lastName || ''
          email = assignee.email || ''
        }
        hourlyRate = assignee.hourlyRate !== undefined ? String(assignee.hourlyRate) : undefined
      }
      // Legacy format: direct ObjectId
      else if (typeof assignee === 'string') {
        userId = assignee
      }
      // Legacy format: { _id: ObjectId }
      else if (typeof assignee === 'object' && assignee?._id) {
        userId = String(assignee._id)
        hourlyRate = assignee.hourlyRate !== undefined ? String(assignee.hourlyRate) : undefined
      }

      if (userId) {
        assignees.push({
          _id: userId,
          firstName,
          lastName,
          email,
          hourlyRate,
          deleted
        })
      }
    })
  }
  return assignees
}

export default function EditTaskPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuthContext()

  const router = useRouter()
  const params = useParams()

  // Where the editor was opened from, when that was not the task list — the
  // sprint planning checklist sends `returnTo` so Back, Cancel and Save lead
  // there. Same-origin paths only, so the parameter cannot redirect off-site.
  const returnTo = () => {
    const value = new URLSearchParams(window.location.search).get('returnTo')
    return value && value.startsWith('/') && !value.startsWith('//') ? value : null
  }
  const goBack = () => {
    const target = returnTo()
    if (target) router.push(target)
    else router.back()
  }
  const taskId = params.id as string
  const { setItems } = useBreadcrumb()

  const [task, setTask] = useState<TaskFormState | null>(null)
  const [originalTask, setOriginalTask] = useState<TaskFormState | null>(null)
  const [taskHasSprint, setTaskHasSprint] = useState(false)
  const [subtasks, setSubtasks] = useState<SubtaskItem[]>([])
  const [originalSubtasks, setOriginalSubtasks] = useState<SubtaskItem[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [loadingUsers, setLoadingUsers] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [loadingProjects, setLoadingProjects] = useState(false)
  const [stories, setStories] = useState<Story[]>([])
  const [epics, setEpics] = useState<Epic[]>([])
  const [categories, setCategories] = useState<Array<{ key: string; title: string; order: number }>>([])
  const [loadingStories, setLoadingStories] = useState(false)
  const [loadingEpics, setLoadingEpics] = useState(false)
  const [loadingCategories, setLoadingCategories] = useState(false)
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false)
  const [storyQuery, setStoryQuery] = useState('')
  const [epicQuery, setEpicQuery] = useState('')
  const [categoryQuery, setCategoryQuery] = useState('')
  const [projectFilterQuery, setProjectFilterQuery] = useState('')
  const [assignedToFilterQuery, setAssignedToFilterQuery] = useState('')
  const [assignedTo, setAssignedTo] = useState<Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
  }>>([])
  const [originalAssignedTo, setOriginalAssignedTo] = useState<Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
  }>>([])
  const [assigneeHourlyRates, setAssigneeHourlyRates] = useState<Record<string, string>>({})
  const [labelsInput, setLabelsInput] = useState('')
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([])
  const [originalAttachments, setOriginalAttachments] = useState<AttachmentDraft[]>([])
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false)
  const attachmentInputRef = useRef<HTMLInputElement>(null)
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null)
  const [taskDependencies, setTaskDependencies] = useState<any[]>([])
  const [originalDependencies, setOriginalDependencies] = useState<any[]>([])
  const [taskBlocking, setTaskBlocking] = useState<any[]>([])
  const [originalBlocking, setOriginalBlocking] = useState<any[]>([])

  // Use the notification hook
  const { success: notifySuccess, error: notifyError } = useNotify()

  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)

  const updateAssignees = useCallback((updater: (prev: Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
  }>) => Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
  }>) => {
    setAssignedTo(prev => {
      const next = updater(prev)
      return next
    })
  }, [])

  const handleCategoriesUpdated = useCallback((updatedCategories: Array<{ key: string; title: string; order: number }>, deleteInfo?: { deletedKey: string; targetKey?: string }) => {
    setCategories(updatedCategories)
    setTask(prev => {
      if (!prev) return prev
      if (deleteInfo && (prev.category === deleteInfo.deletedKey || prev.category?.toLowerCase() === deleteInfo.deletedKey?.toLowerCase())) {
        return { ...prev, category: deleteInfo.targetKey || undefined }
      }
      return updatedCategories.some(category => category.key === prev.category)
        ? prev
        : { ...prev, category: undefined }
    })
  }, [])

  const fetchTask = useCallback(async () => {
    // Set breadcrumb
    setItems([
      { label: 'Tasks', href: '/tasks' },
      { label: 'Edit Task' }
    ])

    try {
      setLoading(true)
      const res = await fetch(`/api/tasks/${taskId}`)
      const data = await res.json()

      if (data.success) {
        const mappedTask = mapTaskFormState(data.data)
        const mappedSubtasks = mapSubtasksFromResponse(data.data?.subtasks)
        const mappedAttachments = mapAttachmentsFromResponse(data.data?.attachments)
        const initialAssignees = extractAssigneeObjects(data.data)
        const normalizedTask = {
          ...mappedTask,
          assignedTo: initialAssignees[0]?._id ?? mappedTask.assignedTo
        }

        setTask(normalizedTask)
        setOriginalTask(normalizedTask)
        setTaskHasSprint(!!data.data?.sprint)
        setSubtasks(mappedSubtasks)
        setOriginalSubtasks(mappedSubtasks)
        setAttachments(mappedAttachments)
        setOriginalAttachments(mappedAttachments)
        setLabelsInput(Array.isArray(data.data?.labels) ? data.data.labels.join(', ') : '')
        updateAssignees(() => initialAssignees)
        setOriginalAssignedTo(initialAssignees)
        setTaskDependencies(data.data?.dependencies || [])
        setOriginalDependencies(data.data?.dependencies || [])
        setTaskBlocking(data.data?.blockingTasks || [])
        setOriginalBlocking(data.data?.blockingTasks || [])

        // Initialize hourly rates
        const initialRates: Record<string, string> = {}
        initialAssignees.forEach(assignee => {
          if (assignee.hourlyRate !== undefined) {
            initialRates[assignee._id] = assignee.hourlyRate
          }
        })
        setAssigneeHourlyRates(initialRates)
        // Reset filter queries
        setProjectFilterQuery('')
        setAssignedToFilterQuery('')
        fetchProjects()

        // Fetch team members for the project if one is set
        // On initial load: fetch team members and preserve existing assignee if valid
        if (normalizedTask.project) {
          fetchProjectTeamMembers(normalizedTask.project, normalizedTask.assignedTo)
          fetchStories(normalizedTask.project)
          fetchEpics(normalizedTask.project)
        } else {
          // If no project, clear users
          setUsers([])
          updateAssignees(() => [])
          setStories([])
          setEpics([])
          setCategories([])
        }
      } else {
        notifyError({ title: 'Failed to Load Task', message: data.error || 'Failed to load task' })
      }
    } catch (e) {
      notifyError({ title: 'Failed to Load Task', message: 'Failed to load task' })
    } finally {
      setLoading(false)
    }
  }, [taskId, updateAssignees])


  // Auth initialization - trigger data loading
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      setLoading(false)
      fetchTask()
    } else if (!authLoading && !isAuthenticated) {
      router.push('/login')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, isAuthenticated])

  // Set currentUser from auth context
  useEffect(() => {
    if (user) {
      const mapped = mapCurrentUser(user)
      if (mapped) setCurrentUser(mapped)
    }
  }, [user])

  useEffect(() => {
    if (taskId) {
      fetchTask()
    }
  }, [taskId, fetchTask])

  const fetchProjects = async () => {
    setLoadingProjects(true)
    try {
      const response = await fetch('/api/projects?limit=1000&page=1')
      const data = await response.json()

      if (data.success && Array.isArray(data.data)) {
        setProjects(data.data.map((p: any) => ({ _id: p._id, name: p.name })))
      } else {
        setProjects([])
      }
    } catch (error) {
      console.error('Failed to fetch projects:', error)
      setProjects([])
    } finally {
      setLoadingProjects(false)
    }
  }

  const fetchProjectTeamMembers = async (projectId: string, preserveAssigneeId?: string) => {
    if (!projectId) {
      setUsers([])
      setCategories([])
      updateAssignees(() => [])
      return
    }

    setLoadingUsers(true)
    setLoadingCategories(true)
    try {
      const response = await fetch(`/api/projects/${projectId}`)
      const data = await response.json()

      if (!response.ok || !data.success || !data.data) {
        setUsers([])
        setCategories([]) 
        updateAssignees(() => [])
        return
      }

      const rawMembers = Array.isArray(data.data.teamMembers)
        ? data.data.teamMembers
        : []

      // Transform populated team members data
      const teamMembers: User[] = rawMembers
        .map((member: any) => ({
          _id: String(member.memberId._id),
          firstName: member.memberId.firstName,
          lastName: member.memberId.lastName,
          email: member.memberId.email || '',
          projectHourlyRate: member.hourlyRate
        }))
        .filter((member: User): boolean => Boolean(member._id && member.firstName && member.lastName))

      setUsers(teamMembers)
      const projectCategories = Array.isArray(data.data.settings?.taskCategories)
        ? [...data.data.settings.taskCategories].sort((a: any, b: any) => a.order - b.order)
        : []
      setCategories(projectCategories)

      // Set billable default from project
      const billableDefault = typeof data.data.isBillableByDefault === 'boolean' ? data.data.isBillableByDefault : true
      setTask((prev) => prev ? ({ ...prev, isBillable: billableDefault }) : prev)

      updateAssignees((prev) => {
        // A removed member is in no project's list; keep them until someone takes them off.
        const valid = prev.filter(assignee => (assignee as { deleted?: boolean }).deleted || teamMembers.some((member) => String(member._id) === String(assignee._id)))
        const preserveId = preserveAssigneeId ? String(preserveAssigneeId) : undefined
        if (preserveId && teamMembers.some((member) => String(member._id) === preserveId)) {
          const preservedMember = teamMembers.find(m => String(m._id) === preserveId)
          if (preservedMember && !valid.some(v => v._id === preserveId)) {
            valid.push({
              _id: preservedMember._id,
              firstName: preservedMember.firstName,
              lastName: preservedMember.lastName,
              email: preservedMember.email,
              hourlyRate: assigneeHourlyRates[preserveId] || ''
            })
          }
        }
        return valid
      })
    } catch (error) {
      console.error('Failed to fetch project team members:', error)
      setUsers([])
      setCategories([])
      updateAssignees(() => [])
    } finally {
      setLoadingUsers(false)
      setLoadingCategories(false)
    }
  }

  const fetchStories = async (projectId: string) => {
    if (!projectId) {
      setStories([])
      return
    }

    setLoadingStories(true)
    try {
      const response = await fetch(`/api/stories?projectId=${projectId}`)
      const data = await response.json()

      if (data.success && Array.isArray(data.data)) {
        setStories(data.data)
      } else {
        setStories([])
      }
    } catch (err) {
      console.error('Failed to fetch stories:', err)
      setStories([])
    } finally {
      setLoadingStories(false)
    }
  }

  const fetchEpics = async (projectId: string) => {
    if (!projectId) {
      setEpics([])
      return
    }

    setLoadingEpics(true)
    try {
      const response = await fetch(`/api/epics?project=${encodeURIComponent(projectId)}&limit=100`)
      const data = await response.json()

      if (data.success && Array.isArray(data.data)) {
        setEpics(data.data)
      } else {
        setEpics([])
      }
    } catch (err) {
      console.error('Failed to fetch epics:', err)
      setEpics([])
    } finally {
      setLoadingEpics(false)
    }
  }

  const filteredProjectOptions = useMemo(() => {
    const query = projectFilterQuery.trim().toLowerCase()
    const list = !query ? projects : projects.filter((project) => project.name.toLowerCase().includes(query))
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [projects, projectFilterQuery])

  const filteredAssignedToOptions = useMemo(() => {
    const query = assignedToFilterQuery.trim().toLowerCase()
    const list = !query
      ? users
      : users.filter((user) =>
          `${user.firstName || ''} ${user.lastName || ''}`.toLowerCase().includes(query) ||
          (user.email && user.email.toLowerCase().includes(query))
        )
    return [...list].sort((a, b) => {
      const nameA = `${a.firstName || ''} ${a.lastName || ''}`.trim()
      const nameB = `${b.firstName || ''} ${b.lastName || ''}`.trim()
      return nameA.localeCompare(nameB, undefined, { sensitivity: 'base', numeric: true })
    })
  }, [users, assignedToFilterQuery])

  const handleAssigneeAdded = useCallback((userId: string) => {
    updateAssignees((prev) => {
      if (prev.some(a => a._id === userId)) return prev
      const member = users.find(u => u._id === userId)
      if (member) {
        return [
          ...prev,
          {
            _id: member._id,
            firstName: member.firstName,
            lastName: member.lastName,
            email: member.email,
            hourlyRate: member.projectHourlyRate !== undefined ? String(member.projectHourlyRate) : undefined
          }
        ]
      }
      return prev
    })
  }, [updateAssignees, users])

  const uploadAttachmentFile = useCallback(async (file: File) => {
    if (!currentUser) {
      throw new Error('User information is still loading. Please try again.')
    }

    const formDataUpload = new FormData()
    formDataUpload.append('attachment', file)
    const displayName = `${currentUser.firstName} ${currentUser.lastName}`.trim() || currentUser.email
    if (displayName) {
      formDataUpload.append('uploadedByName', displayName)
    }

    const response = await fetch('/api/uploads/attachments', {
      method: 'POST',
      body: formDataUpload
    })

    const uploadResult = await response.json().catch(() => ({ error: 'Failed to upload attachment' }))
    if (!response.ok || !uploadResult?.success) {
      throw new Error(uploadResult.error || 'Failed to upload attachment')
    }

    const attachmentData = uploadResult.data
    setAttachments((prev) => [
      ...prev,
      {
        name: attachmentData.name,
        url: attachmentData.url,
        size: attachmentData.size,
        type: attachmentData.type,
        uploadedAt: attachmentData.uploadedAt,
        uploadedByName: attachmentData.uploadedByName || displayName,
        uploadedById: currentUser.id
      }
    ])
  }, [currentUser])

  const handleAttachmentInputChange = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''

    try {
      setIsUploadingAttachment(true)
      await uploadAttachmentFile(file)
    } catch (err) {
      notifyError({ title: 'Upload Failed', message: err instanceof Error ? err.message : 'Failed to upload attachment' })
    } finally {
      setIsUploadingAttachment(false)
    }
  }, [uploadAttachmentFile])

  const handleAttachmentButtonClick = useCallback(() => {
    if (!currentUser) {
      notifyError({ title: 'User Loading', message: 'User information is still loading. Please try again shortly.' })
      return
    }
    attachmentInputRef.current?.click()
  }, [currentUser, notifyError])

  const handleAttachmentDelete = useCallback((index: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== index))
  }, [])

  const handleSave = async () => {
    if (!task) return

    if (!task.project) {
      notifyError({ title: 'Validation Error', message: 'Project is required' })
      return
    }

    if (!task.category) {
      notifyError({ title: 'Validation Error', message: 'Category is required' })
      return
    }

    if (assignedTo.length === 0) {
      notifyError({ title: 'Validation Error', message: 'Please assign this task to at least one team member' })
      return
    }

    try {
      const preparedSubtasks = sanitizeSubtasksForPayload(subtasks)

      // Check subtask completion rules before submitting
      const hasIncomplete = preparedSubtasks.some(st => {
        const isStDone = st.isCompleted || st.status === 'done'
        if (!isStDone) return true
        return (st.subtasks || []).some(n => !n.isCompleted && n.status !== 'done')
      })

      let finalStatus = task.status
      if (finalStatus === 'done' && hasIncomplete) {
        notifyError({
          title: 'Completion Blocked',
          message: 'Cannot mark task as complete: all subtasks and nested subtasks must be completed first.'
        })
        setSaving(false)
        return
      } else if (preparedSubtasks.length > 0 && !hasIncomplete) {
        finalStatus = 'done'
      }

      const preparedAttachments = attachments
        .filter((attachment) => attachment.name && attachment.url)
        .map((attachment) => ({
          name: attachment.name.trim(),
          url: attachment.url.trim(),
          size: attachment.size ?? 0,
          type: attachment.type || 'application/octet-stream',
          uploadedAt: attachment.uploadedAt,
          uploadedBy: attachment.uploadedById || currentUser?.id || ''
        }))
        .filter((attachment) => attachment.uploadedBy)

      // Parse labels from comma-separated string
      const labels = labelsInput
        ? labelsInput.split(',').map(label => label.trim()).filter(label => label.length > 0)
        : []

      const res = await fetch(`/api/tasks/${taskId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: task.title,
          description: task.description,
          status: finalStatus,
          priority: task.priority,
          type: task.type,
          project: task.project || undefined,
          assignedTo: assignedTo.map(assignee => ({
            user: assignee._id,
            firstName: assignee.firstName,
            lastName: assignee.lastName,
            email: assignee.email,
            hourlyRate: assignee.hourlyRate ? parseFloat(assignee.hourlyRate) : undefined
          })),
          dueDate: task.dueDate || undefined,
          labels: labels,
          estimatedHours: task.estimatedHours || undefined,
          isBillable: task.isBillable,
          category: task.category || undefined,
          //  storyPoints: task.storyPoints || undefined,
          story: task.story || undefined,
          epic: task.epic || undefined,
          subtasks: preparedSubtasks,
          attachments: preparedAttachments
        })
      })

      const data = await res.json()

      if (data.success) {
        // Sync staged dependencies if any changed
        await syncTaskDependencies(
          taskId,
          originalDependencies,
          originalBlocking,
          taskDependencies,
          taskBlocking
        )
        setOriginalDependencies(taskDependencies)
        setOriginalBlocking(taskBlocking)

        // Optimistically update the UI immediately without re-fetching
        // The API already returns the updated task data
        const mappedTask = mapTaskFormState(data.data)
        const mappedSubtasks = mapSubtasksFromResponse(data.data?.subtasks)
        const mappedAttachments = mapAttachmentsFromResponse(data.data?.attachments)
        const updatedAssignees = extractAssigneeObjects(data.data)

        setTask(mappedTask)
        setOriginalTask(mappedTask)
        setSubtasks(mappedSubtasks)
        setOriginalSubtasks(mappedSubtasks)
        setAttachments(mappedAttachments)
        setOriginalAttachments(mappedAttachments)
        setLabelsInput(Array.isArray(data.data?.labels) ? data.data.labels.join(', ') : '')
        updateAssignees(() => updatedAssignees)
        setOriginalAssignedTo(updatedAssignees)
        notifySuccess({ title: 'Task Updated', message: 'Task updated successfully' })
        setTimeout(() => {
          router.push(returnTo() ?? '/tasks')
        }, 1200)
      } else {
        notifyError({ title: 'Failed to Save Task', message: data.error || 'Failed to save task' })
      }
    } catch (e: any) {
      notifyError({ title: 'Failed to Save Task', message: e?.message || 'Failed to save task' })
    } finally {
      setSaving(false)
    }
  }

  const comparableOriginalSubtasks = useMemo(() => normalizeSubtasksForCompare(originalSubtasks), [originalSubtasks])
  const comparableCurrentSubtasks = useMemo(() => normalizeSubtasksForCompare(subtasks), [subtasks])
  const comparableOriginalAttachments = useMemo(() => normalizeAttachmentsForCompare(originalAttachments), [originalAttachments])
  const comparableCurrentAttachments = useMemo(() => normalizeAttachmentsForCompare(attachments), [attachments])
  const attachmentListItems = useMemo(() => {
    return attachments.map((attachment) => ({
      name: attachment.name,
      url: attachment.url,
      size: attachment.size,
      type: attachment.type,
      uploadedAt: attachment.uploadedAt,
      uploadedBy:
        attachment.uploadedByName ||
        (attachment.uploadedById && attachment.uploadedById === currentUser?.id
          ? `${currentUser.firstName || ''} ${currentUser.lastName || ''}`.trim() || currentUser.email || 'You'
          : 'Unknown')
    }))
  }, [attachments, currentUser])

  const isDirty = useMemo(() => {
    if (!task || !originalTask) return false
    const taskChanged = JSON.stringify(task) !== JSON.stringify(originalTask)
    const subtasksChanged = JSON.stringify(comparableCurrentSubtasks) !== JSON.stringify(comparableOriginalSubtasks)
    const attachmentsChanged = JSON.stringify(comparableCurrentAttachments) !== JSON.stringify(comparableOriginalAttachments)

    // Check labels separately since they're stored in a separate state
    const originalLabelsStr = Array.isArray(originalTask.labels) ? originalTask.labels.join(', ') : (originalTask.labels || '')
    const labelsChanged = labelsInput.trim() !== originalLabelsStr.trim()

    const assigneesChanged = JSON.stringify(assignedTo) !== JSON.stringify(originalAssignedTo)

    const initialDepIds = (originalDependencies || []).map((t: any) => (t?._id || t).toString()).sort()
    const currentDepIds = (taskDependencies || []).map((t: any) => (t?._id || t).toString()).sort()
    const dependenciesChanged = JSON.stringify(initialDepIds) !== JSON.stringify(currentDepIds)

    const initialBlkIds = (originalBlocking || []).map((t: any) => (t?._id || t).toString()).sort()
    const currentBlkIds = (taskBlocking || []).map((t: any) => (t?._id || t).toString()).sort()
    const blockingChanged = JSON.stringify(initialBlkIds) !== JSON.stringify(currentBlkIds)

    return taskChanged || subtasksChanged || labelsChanged || attachmentsChanged || assigneesChanged || dependenciesChanged || blockingChanged
  }, [
    task,
    originalTask,
    comparableCurrentSubtasks,
    comparableOriginalSubtasks,
    comparableCurrentAttachments,
    comparableOriginalAttachments,
    labelsInput,
    assignedTo,
    originalAssignedTo,
    taskDependencies,
    originalDependencies,
    taskBlocking,
    originalBlocking
  ])

  const isValid = useMemo(() => {
    if (!task) return false
    // Check all required fields
    return !!(task.title?.trim() && task.project && task.category && assignedTo.length > 0)
  }, [task, assignedTo])


  if (loading) {
    return (
      <MainLayout>
        <div className="flex items-center justify-center h-64">
          <div className="text-center">
            <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4 text-primary" />
            <p className="text-muted-foreground">Loading task...</p>
          </div>
        </div>
      </MainLayout>
    )
  }

  if (!task) {
    return (
      <MainLayout>
        <div className="max-w-3xl mx-auto">
          <Button variant="ghost" onClick={goBack} className="mb-4">
            <ArrowLeft className="h-4 w-4 mr-2" /> Back
          </Button>
        </div>
      </MainLayout>
    )
  }

  // Required-field messages so users know why Save is disabled
  const missingProject = !task.project && !loadingProjects
  const missingTitle = !task.title?.trim()
  const missingAssignee = !!task.project && assignedTo.length === 0 && !loadingUsers
  const missingCategory = !!task.project && !task.category && !loadingCategories
  const saveBlockReason = missingProject
    ? 'Select a project to save'
    : missingTitle
      ? 'Enter a title to save'
      : missingAssignee
        ? 'Assign at least one team member to save'
        : missingCategory
          ? 'Select a category to save'
          : null

  return (
    <MainLayout>
      <div className="w-full max-w-5xl mx-auto space-y-4">
        <Button variant="ghost" onClick={goBack} className="text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)]">
          <ArrowLeft className="h-4 w-4 mr-2" /> Back
        </Button>

        <div className="flex items-center gap-3">
          <Target className="h-8 w-8 flex-shrink-0" strokeWidth={1.5} style={{ color: 'var(--apple-card-gradient)' }} />
          <div>
            <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight leading-tight text-[var(--apple-label)]">Edit Task</h1>
            <p className="text-[15px] text-[var(--apple-secondary-label)] mt-0.5">Update task details and configuration</p>
          </div>
        </div>

        <Card>
          <CardHeader>
            <CardTitle>Task Details</CardTitle>
          </CardHeader>
          <CardContent className="space-y-6">
            <div className="grid gap-4 min-w-0">
              <div>
                <label className="text-sm font-medium flex items-center gap-2">
                  <Target className="h-4 w-4" />
                  Project *
                </label>
                <Select
                  value={task.project || ''}
                  onValueChange={(v) => {
                    const newProjectId = v || undefined
                    const currentAssigneeId = task?.assignedTo

                    // Update project but DON'T clear assignee yet - will be validated when team members load
                    setTask((prev) => prev ? ({ ...prev, project: newProjectId, story: undefined, epic: undefined, category: undefined }) : prev)
                    setProjectFilterQuery('')
                    setAssignedToFilterQuery('')
                    setCategoryQuery('')

                    // Fetch team members for new project and preserve assignee if they're in the new team
                    if (newProjectId) {
                      // Pass current assignee ID to preserve it if valid in new project
                      fetchProjectTeamMembers(newProjectId, currentAssigneeId)
                      fetchStories(newProjectId)
                      fetchEpics(newProjectId)
                    } else {
                      setUsers([])
                      updateAssignees(() => [])
                      setStories([])
                      setEpics([])
                      setCategories([])
                    }
                  }}
                  disabled={loadingProjects}
                  required
                >
                  <SelectTrigger className={`mt-1 ${missingProject ? 'border-red-500 focus:ring-red-500/30' : ''}`}>
                    <SelectValue placeholder={loadingProjects ? "Loading projects..." : "Select project"} />
                  </SelectTrigger>
                  <SelectContent className="z-[10050] p-0">
                    <div
                      className="p-2"
                      onPointerDown={(e) => e.stopPropagation()}
                      onKeyDown={(e) => e.stopPropagation()}
                    >
                      <Input
                        value={projectFilterQuery}
                        onChange={(e) => setProjectFilterQuery(e.target.value)}
                        placeholder="Search projects"
                        className="mb-2"
                        autoFocus
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          e.stopPropagation()
                          // Prevent Select from handling keyboard navigation when typing
                          if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === 'Escape') {
                            e.preventDefault()
                          }
                        }}
                        onFocus={(e) => e.stopPropagation()}
                      />
                      <div className="max-h-56 overflow-y-auto">
                        {loadingProjects ? (
                          <div className="px-2 py-1 text-xs text-muted-foreground flex items-center space-x-2">
                            <Loader2 className="h-4 w-4 animate-spin" />
                            <span>Loading projects...</span>
                          </div>
                        ) : filteredProjectOptions.length === 0 ? (
                          <div className="px-2 py-1 text-xs text-muted-foreground">No matching projects</div>
                        ) : (
                          filteredProjectOptions.map((project) => (
                            <SelectItem key={project._id} value={project._id}>
                              {project.name}
                            </SelectItem>
                          ))
                        )}
                      </div>
                    </div>
                  </SelectContent>
                </Select>
                {missingProject && (
                  <p className="mt-1 text-xs text-red-500">Select a project to save</p>
                )}
              </div>
              <div>
                <label className="text-sm font-medium">Title *</label>
                <Input
                  value={task.title}
                  onChange={(e) => setTask((prev) => prev ? ({ ...prev, title: e.target.value }) : prev)}
                  className={`mt-1 ${missingTitle ? 'border-red-500 focus-visible:ring-red-500/30' : ''}`}
                />
                {missingTitle && (
                  <p className="mt-1 text-xs text-red-500">Enter a title to save</p>
                )}
              </div>
              <div>
                <label className="text-sm font-medium">Description</label>
                <div className="mt-1 min-w-0 overflow-hidden">
                  <RichTextEditor
                    value={task.description}
                    onChange={(value) => setTask((prev) => prev ? ({ ...prev, description: value }) : prev)}
                    placeholder="Enter task description with rich formatting..."
                    maxLength={10000}
                    showCharCount={true}
                  />
                </div>
                <p className="text-xs text-muted-foreground mt-1">
                  Maximum 10,000 characters.
                </p>
              </div>
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="min-w-0">
                  <label className="text-sm font-medium">Status</label>
                  <Select value={task.status} onValueChange={(v) => setTask((prev) => prev ? ({ ...prev, status: v as TaskStatus }) : prev)} disabled={!taskHasSprint}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {STATUS_OPTIONS.map((option) => (
                        <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0">
                  <label className="text-sm font-medium">Priority</label>
                  <Select value={task.priority} onValueChange={(v) => setTask((prev) => prev ? ({ ...prev, priority: v as TaskPriority }) : prev)}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="min-w-0">
                  <label className="text-sm font-medium">Type</label>
                  <Select value={task.type} onValueChange={(v) => setTask((prev) => prev ? ({ ...prev, type: v as TaskType }) : prev)}>
                    <SelectTrigger className="mt-1"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="task">Task</SelectItem>
                      <SelectItem value="bug">Bug</SelectItem>
                      <SelectItem value="feature">Feature</SelectItem>
                      <SelectItem value="improvement">Improvement</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div>
                <label className="text-sm font-medium flex items-center gap-2">
                  <User className="h-4 w-4" />
                  Assigned To *
                </label>
                <div className="space-y-2 mt-1">
                  <Select
                    value=""
                    onValueChange={(value) => {
                      if (!assignedTo.some(assignee => assignee._id === value)) {
                        const selectedUser = users.find(u => u._id === value)
                        if (selectedUser) {
                          console.log('Selected user:', selectedUser)
                          updateAssignees(prev => [...prev, {
                            _id: selectedUser._id,
                            firstName: selectedUser.firstName,
                            lastName: selectedUser.lastName,
                            email: selectedUser.email,
                            hourlyRate: assigneeHourlyRates[selectedUser._id] || ''
                          }])
                        }
                      }
                    }}
                    disabled={loadingUsers || !task.project}
                  >
                    <SelectTrigger className={missingAssignee ? 'border-red-500 focus:ring-red-500/30' : ''}>
                      <SelectValue placeholder={
                        loadingUsers
                          ? 'Loading team members...'
                          : !task.project
                            ? 'Select project first'
                            : users.length === 0
                              ? 'No team members available'
                              : 'Select team members'
                      } />
                    </SelectTrigger>
                    <SelectContent className="z-[10050] p-0">
                      <div className="p-2">
                        <Input
                          value={assignedToFilterQuery}
                          onChange={(e) => setAssignedToFilterQuery(e.target.value)}
                          placeholder="Search team members"
                          className="mb-2"
                        />
                        <div className="max-h-56 overflow-y-auto">
                          {loadingUsers ? (
                            <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                              <Loader2 className="h-4 w-4 animate-spin" />
                              <span>Loading members...</span>
                            </div>
                          ) : users.length === 0 ? (
                            <div className="px-2 py-1 text-xs text-muted-foreground">
                              No team members found for this project
                            </div>
                          ) : (
                            filteredAssignedToOptions.length === 0 ? (
                              <div className="px-2 py-1 text-xs text-muted-foreground">
                                No matching team members
                              </div>
                            ) : (
                              filteredAssignedToOptions.map((member: User) => {
                                const isSelected = assignedTo.some(assignee => assignee._id === member._id)
                                return (
                                  <SelectItem
                                    key={member._id}
                                    value={member._id}
                                    disabled={isSelected}
                                    className={isSelected ? 'opacity-50 cursor-not-allowed' : ''}
                                  >
                                    <div className="flex items-center justify-between w-full">
                                      <span>{member.firstName} {member.lastName}</span>
                                      {member.email && (
                                        <span className="text-xs text-muted-foreground ml-2 truncate max-w-[180px]">
                                          {member.email}
                                        </span>
                                      )}
                                    </div>
                                  </SelectItem>
                                )
                              })
                            )
                          )}
                        </div>
                      </div>
                    </SelectContent>
                  </Select>
                  {assignedTo.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {assignedTo.map((assignee) => {
                        return (
                          <span
                            key={assignee._id}
                            className="inline-flex items-center gap-1 text-xs bg-muted px-2 py-1 rounded"
                          >
                            <span>{assignee.firstName} {assignee.lastName}</span>
                            <button
                              type="button"
                              aria-label="Remove assignee"
                              className="text-muted-foreground hover:text-foreground focus:outline-none"
                              onClick={() => {
                                updateAssignees(prev => prev.filter((a) => a._id !== assignee._id))
                              }}
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )
                      })}
                    </div>
                  )}
                  {missingAssignee && (
                    <p className="text-xs text-red-500">Assign at least one team member to save</p>
                  )}
                </div>
              </div>

              {task.project && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="min-w-0">
                    <label className="text-sm font-medium">User Story</label>
                    <Select
                      value={task.story || ''}
                      onValueChange={(value) => {
                        const selectedStory = stories.find(s => s._id === value)
                        setTask((prev) => prev ? ({
                          ...prev,
                          story: value,
                          epic: selectedStory?.epic?._id || undefined
                        }) : prev)
                      }}
                      onOpenChange={(open) => { if (open) setStoryQuery('') }}
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder={loadingStories ? 'Loading stories...' : 'Select a story'} />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={storyQuery}
                            onChange={(e) => setStoryQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder={loadingStories ? 'Loading stories...' : 'Type to search stories'}
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {loadingStories ? (
                              <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Loading stories...</span>
                              </div>
                            ) : (() => {
                              const q = storyQuery.toLowerCase().trim()
                              const filtered = stories.filter(s =>
                                !q || s.title.toLowerCase().includes(q)
                              )
                              .sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base', numeric: true }))

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching stories</div>
                                )
                              }

                              return filtered.map((story) => (
                                <SelectItem key={story._id} value={story._id}>
                                  <div className="truncate max-w-xs" title={story.title}>
                                    {story.title}
                                  </div>
                                </SelectItem>
                              ))
                            })()}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="min-w-0">
                    <label className="text-sm font-medium">Epic</label>
                    <Select
                      value={task.epic || ''}
                      onValueChange={(value) => setTask((prev) => prev ? ({ ...prev, epic: value || undefined }) : prev)}
                      disabled={loadingEpics}
                      onOpenChange={(open) => { if (open) setEpicQuery('') }}
                    >
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder={loadingEpics ? 'Loading epics...' : 'Select an epic'} />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={epicQuery}
                            onChange={(e) => setEpicQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder={loadingEpics ? 'Loading epics...' : 'Type to search epics'}
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {loadingEpics ? (
                              <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Loading epics...</span>
                              </div>
                            ) : (() => {
                              const q = epicQuery.toLowerCase().trim()
                              let availableEpics: Epic[] = []

                              if (!task.story) {
                                // No story selected, show all epics
                                availableEpics = epics
                              } else {
                                // Story selected, check if it has an epic
                                const selectedStory = stories.find(s => s._id === task.story)
                                if (selectedStory?.epic) {
                                  // Story has an epic, show only that epic
                                  const epicExists = epics.find(e => e._id === selectedStory.epic!._id)
                                  if (epicExists) {
                                    availableEpics = [epicExists]
                                  }
                                } else {
                                  // Story selected but no epic, show all epics
                                  availableEpics = epics
                                }
                              }

                              const filtered = availableEpics.filter(e =>
                                !q || e.title.toLowerCase().includes(q)
                              )
                              .sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base', numeric: true }))

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching epics</div>
                                )
                              }

                              return filtered.map((epic) => (
                                <SelectItem key={epic._id} value={epic._id}>
                                  <div className="truncate max-w-xs" title={epic.title}>
                                    {epic.title}
                                  </div>
                                </SelectItem>
                              ))
                            })()}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                  </div>
                </div>
              )}

              {task.project && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="min-w-0">
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="text-sm font-medium">Category *</label>
                      <PermissionGate permission={Permission.PROJECT_UPDATE} projectId={task.project}>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => setIsCategoryManagerOpen(true)}
                          className="h-7 px-2 text-xs"
                        >
                          <Settings2 className="h-3.5 w-3.5" />
                          Manage
                        </Button>
                      </PermissionGate>
                    </div>
                    <Select
                      value={task.category || ''}
                      onValueChange={(value) => setTask((prev) => prev ? ({ ...prev, category: value || undefined }) : prev)}
                      disabled={loadingCategories}
                      onOpenChange={(open) => { if (open) setCategoryQuery('') }}
                    >
                      <SelectTrigger className={`mt-1 ${missingCategory ? 'border-red-500 focus:ring-red-500/30' : ''}`}>
                        <SelectValue placeholder={loadingCategories ? 'Loading categories...' : 'Select a category'} />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={categoryQuery}
                            onChange={(e) => setCategoryQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder={loadingCategories ? 'Loading categories...' : 'Type to search categories'}
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {loadingCategories ? (
                              <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Loading categories...</span>
                              </div>
                            ) : (() => {
                              const q = categoryQuery.toLowerCase().trim()
                              const filtered = categories.filter(c =>
                                !q || c.title.toLowerCase().includes(q)
                              )

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No categories found for this project</div>
                                )
                              }

                              return filtered.map((category) => (
                                <SelectItem key={category.key} value={category.key}>
                                  <div className="truncate max-w-xs" title={category.title}>
                                    {category.title}
                                  </div>
                                </SelectItem>
                              ))
                            })()}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                    {!loadingCategories && categories.length === 0 && task.project && (
                      <LoadDefaultCategoriesButton projectId={task.project} onLoaded={setCategories} />
                    )}
                    {missingCategory && (
                      <p className="mt-1 text-xs text-red-500">Select a category to save</p>
                    )}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                <div className="min-w-0">
                  <label className="text-sm font-medium flex items-center gap-2">
                    <Clock className="h-4 w-4" />
                    Estimated Hours
                  </label>
                  <Input
                    type="number"
                    step="0.5"
                    value={task.estimatedHours || ''}
                    onChange={(e) => setTask((prev) => prev ? ({
                      ...prev,
                      estimatedHours: e.target.value ? parseFloat(e.target.value) : undefined
                    }) : prev)}
                    placeholder="e.g., 8"
                    className="mt-1"
                    min="0"
                  />
                </div>

                <div className="min-w-0">
                  <label className="text-sm font-medium flex items-center gap-2">
                    <Calendar className="h-4 w-4" />
                    Due Date
                  </label>
                  <Input
                    type="date"
                    value={task.dueDate || ''}
                    onChange={(e) => setTask((prev) => prev ? ({ ...prev, dueDate: e.target.value || undefined }) : prev)}
                    className="mt-1"
                  />
                </div>

                <div className="flex items-center justify-between min-w-0">
                  <div>
                    <label className="text-sm font-medium text-foreground">Billable</label>
                    <p className="text-xs text-muted-foreground">Override project default for this task.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={task.isBillable || false}
                    onChange={(e) => setTask((prev) => prev ? ({ ...prev, isBillable: e.target.checked }) : prev)}
                  />
                </div>
              </div>

              <div className="min-w-0">
                <label className="text-sm font-medium">Labels</label>
                <Input
                  value={labelsInput}
                  onChange={(e) => setLabelsInput(e.target.value)}
                  placeholder="e.g., frontend, urgent, design"
                  className="mt-1"
                />
                <p className="text-xs text-muted-foreground mt-1">Separate multiple labels with commas</p>
              </div>

              <div className="space-y-4 border-t pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-lg font-medium flex items-center gap-2">
                    <Paperclip className="h-4 w-4 text-muted-foreground" />
                    Attachments
                  </h3>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAttachmentButtonClick}
                    disabled={isUploadingAttachment}
                    className="flex items-center gap-2"
                  >
                    <Plus className="h-4 w-4" />
                    Add Attachment
                  </Button>
                </div>
                <input
                  type="file"
                  ref={attachmentInputRef}
                  onChange={handleAttachmentInputChange}
                  className="hidden"
                />
                {isUploadingAttachment && (
                  <div className="flex items-center space-x-2 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin" />
                    <span>Uploading attachment...</span>
                  </div>
                )}
                <AttachmentList
                  attachments={attachmentListItems}
                  onDelete={handleAttachmentDelete}
                  canDelete
                />
              </div>
            </div>

            <SubtasksEditor
              subtasks={subtasks}
              onChange={setSubtasks}
              users={users}
              stories={stories}
              onAssigneeAdded={handleAssigneeAdded}
            />

            <TaskDependencies
              taskId={taskId}
              projectId={task?.project as any}
              taskStatus={task?.status}
              initialBlockedBy={taskDependencies}
              initialBlocking={taskBlocking}
              staged={true}
              onChange={({ blockedBy, blocking }) => {
                setTaskDependencies(blockedBy)
                setTaskBlocking(blocking)
              }}
            />

            <div className="flex items-center justify-end space-x-2 pt-2">
              {saveBlockReason && (
                <span className="text-xs text-red-500 mr-auto">{saveBlockReason}</span>
              )}
              <Button variant="outline" onClick={() => router.push(returnTo() ?? '/tasks')}>Cancel</Button>
              <Button onClick={handleSave} disabled={saving || !isDirty || !isValid}>
                {saving ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />Saving...
                  </>
                ) : 'Save Changes'}
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
      <TaskCategoryManagerModal
        isOpen={isCategoryManagerOpen}
        onClose={() => setIsCategoryManagerOpen(false)}
        projectId={task?.project || ''}
        onCategoriesUpdated={handleCategoriesUpdated}
      />
    </MainLayout>
  )
}

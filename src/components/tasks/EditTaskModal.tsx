'use client'

import { useState, useEffect, useCallback } from 'react'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Badge } from '@/components/ui/Badge'
import { RichTextEditor } from '@/components/ui/RichTextEditor'
import { Tooltip, TooltipContent, TooltipTrigger, TooltipProvider } from '@/components/ui/tooltip'
import {
  X,
  Save,
  User,
  Loader2,
  Settings2
} from 'lucide-react'
import { useNotify } from '@/lib/notify'
import { SubtasksEditor, SubtaskItem } from '@/components/tasks/SubtasksEditor'
import { TaskDependencies, syncTaskDependencies } from '@/components/tasks/TaskDependencies'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionGate } from '@/lib/permissions/permission-components'
import LoadDefaultCategoriesButton from './LoadDefaultCategoriesButton'
import TaskCategoryManagerModal from '@/components/tasks/TaskCategoryManagerModal'
import { TaskStatus } from '@/models/Task'

interface TaskCategory {
  key: string
  title: string
  order: number
}

interface EditTaskModalProps {
  isOpen: boolean
  onClose: () => void
  task: any
  onTaskUpdated: () => void
  onRefreshTasks?: () => void
}

interface User {
  _id: string
  firstName: string
  lastName: string
  email: string
  projectHourlyRate?: number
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

type SubtaskStatus = 'backlog' | 'todo' | 'in_progress' | 'review' | 'testing' | 'done' | 'cancelled'

interface Subtask {
  _id?: string
  title: string
  description?: string
  status: SubtaskStatus
  isCompleted: boolean
}

const SUBTASK_STATUS_OPTIONS: Array<{ value: SubtaskStatus; label: string }> = [
  { value: 'backlog', label: 'Backlog' },
  { value: 'todo', label: 'To Do' },
  { value: 'in_progress', label: 'In Progress' },
  { value: 'review', label: 'Review' },
  { value: 'testing', label: 'Testing' },
  { value: 'done', label: 'Done' },
  { value: 'cancelled', label: 'Cancelled' }
]

const getTaskProjectId = (task: any): string => {
  if (!task) return ''
  if (typeof task.project === 'string') return task.project
  return typeof task.project?._id === 'string' ? task.project._id : ''
}

interface TaskFormData {
  title: string
  description: string
  status: SubtaskStatus
  priority: 'low' | 'medium' | 'high' | 'critical'
  type: 'task' | 'bug' | 'feature' | 'improvement' | 'subtask'
  assignedTo: string
  dueDate: string
  estimatedHours: string
  labels: string
  story: string
  epic: string
  isBillable: boolean
  category: string
}

export default function EditTaskModal({ isOpen, onClose, task, onTaskUpdated, onRefreshTasks }: Readonly<EditTaskModalProps>) {
  const { success: notifySuccess, error: notifyError } = useNotify()
  const [loading, setLoading] = useState(false)
  const [users, setUsers] = useState<User[]>([])
  const [loadingUsers, setLoadingUsers] = useState(false)
  const [stories, setStories] = useState<Story[]>([])
  const [epics, setEpics] = useState<Epic[]>([])
  const [loadingStories, setLoadingStories] = useState(false)
  const [loadingEpics, setLoadingEpics] = useState(false)
  const [loadingCategories, setLoadingCategories] = useState(false)
  const [storyQuery, setStoryQuery] = useState('')
  const [epicQuery, setEpicQuery] = useState('')
  const [categoryQuery, setCategoryQuery] = useState('')
  const [categories, setCategories] = useState<TaskCategory[]>([])
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false)
  const [assignedTo, setAssignedTo] = useState<Array<{
    _id: string
    firstName: string
    lastName: string
    email: string
    hourlyRate?: string
    deleted?: boolean
  }>>([])
  const [assigneeHourlyRates, setAssigneeHourlyRates] = useState<Record<string, string>>({})
  const [assigneeQuery, setAssigneeQuery] = useState('')
  const [formData, setFormData] = useState<TaskFormData>({
    title: '',
    description: '',
    status: 'backlog',
    priority: 'medium',
    type: 'task',
    assignedTo: '',
    dueDate: '',
    estimatedHours: '',
    labels: '',
    story: '',
    epic: '',
    isBillable: true,
    category: ''
  })
  const [subtasks, setSubtasks] = useState<SubtaskItem[]>([])
  const [initialFormData, setInitialFormData] = useState<TaskFormData | null>(null)
  const [initialSubtasks, setInitialSubtasks] = useState<SubtaskItem[]>([])
  const [availableStatuses, setAvailableStatuses] = useState<Array<{ value: SubtaskStatus; label: string }>>(SUBTASK_STATUS_OPTIONS)
  const [draftBlockedBy, setDraftBlockedBy] = useState<any[]>([])
  const [initialDependencies, setInitialDependencies] = useState<any[]>([])
  const [draftBlocking, setDraftBlocking] = useState<any[]>([])
  const [initialBlockingTasks, setInitialBlockingTasks] = useState<any[]>([])
  const [dependenciesLoading, setDependenciesLoading] = useState(false)
  const [dependenciesError, setDependenciesError] = useState('')

  const taskProjectId = getTaskProjectId(task)

  useEffect(() => {
    if (isOpen && task) {
      // Populate form with task data
      const initialData: TaskFormData = {
        title: task.title || '',
        description: task.description || '',
        status: (task.status || 'backlog') as SubtaskStatus,
        priority: task.priority || 'medium',
        type: task.type || 'task',
        assignedTo: '', // Not used anymore since we use assignedToIds array
        dueDate: task.dueDate ? new Date(task.dueDate).toISOString().split('T')[0] : '',
        estimatedHours: task.estimatedHours?.toString() || '',
        labels: task.labels?.join(', ') || '',
        story: task.story?._id || task.story || '',
        epic: task.epic?._id || task.epic || '',
        isBillable: typeof task.isBillable === 'boolean' ? task.isBillable : true,
        category: task.category || ''
      }
      setFormData(initialData)
      setInitialFormData(initialData)
      // Set assignedTo array and hourly rates from task.assignedTo (now an array of objects)
      if (task.assignedTo && Array.isArray(task.assignedTo) && task.assignedTo.length > 0) {
        const assignees: Array<{
          _id: string
          firstName: string
          lastName: string
          email: string
          hourlyRate?: string
          deleted?: boolean
        }> = []
        const rates: Record<string, string> = {}

        task.assignedTo.forEach((a: any) => {
          let userId: string | undefined
          let firstName: string = ''
          let lastName: string = ''
          let email: string = ''
          let hourlyRate: any
          let deleted = false

          // New format: { user: ObjectId, firstName, lastName, email, hourlyRate }
          if (typeof a === 'object' && a?.user) {
            userId = typeof a.user === 'object' ? String(a.user._id || a.user) : String(a.user)
            firstName = a.firstName || ''
            lastName = a.lastName || ''
            email = a.email || ''
            hourlyRate = a.hourlyRate
            // A removed member is not in the project's user list, so carry
            // the placeholder's name for the badge below.
            if (a.user.deleted) {
              firstName = a.user.firstName
              lastName = a.user.lastName
              deleted = true
            }
          }
          // Legacy format: direct ObjectId
          else if (typeof a === 'string') {
            userId = a
          }
          // Legacy format: { _id: ObjectId }
          else if (typeof a === 'object' && a?._id) {
            userId = String(a._id)
            hourlyRate = a.hourlyRate
          }

          if (userId) {
            assignees.push({
              _id: userId,
              firstName,
              lastName,
              email,
              hourlyRate: hourlyRate !== undefined ? String(hourlyRate) : undefined,
              deleted
            })
            if (hourlyRate !== undefined) {
              rates[userId] = String(hourlyRate)
            }
          }
        })

        setAssignedTo(assignees)
        setAssigneeHourlyRates(rates)
      } else {
        setAssignedTo([])
        setAssigneeHourlyRates({})
      }

      // Set subtasks if they exist
      const initialSubtasksData: SubtaskItem[] = task.subtasks && Array.isArray(task.subtasks)
        ? task.subtasks.map((subtask: any) => ({
          _id: subtask._id,
          title: subtask.title || '',
          description: subtask.description || '',
          status: (subtask.status || 'todo') as TaskStatus,
          isCompleted: typeof subtask.isCompleted === 'boolean'
            ? subtask.isCompleted
            : subtask.status === 'done',
          assignedTo: subtask.assignedTo?._id || subtask.assignedTo || undefined,
          story: subtask.story?._id || subtask.story || undefined,
          dueDate: subtask.dueDate || undefined,
          type: subtask.type || 'subtask',
          priority: subtask.priority || 'medium',
          estimatedHours: subtask.estimatedHours !== undefined && subtask.estimatedHours !== null ? subtask.estimatedHours : undefined,
          subtasks: Array.isArray(subtask.subtasks)
            ? subtask.subtasks.map((nested: any) => ({
                _id: nested._id,
                title: nested.title || '',
                description: nested.description || '',
                status: (nested.status || 'todo') as TaskStatus,
                isCompleted: typeof nested.isCompleted === 'boolean'
                  ? nested.isCompleted
                  : nested.status === 'done'
              }))
            : []
        }))
        : []
      setSubtasks(initialSubtasksData)
      setInitialSubtasks(initialSubtasksData)

      setDraftBlockedBy([])
      setInitialDependencies([])
      setDraftBlocking([])
      setInitialBlockingTasks([])
      setDependenciesError('')

      const dependenciesAbortController = new AbortController()
      if (task?._id) {
        setDependenciesLoading(true)
        fetch(`/api/tasks/${task._id}/dependencies`, {
          signal: dependenciesAbortController.signal
        })
          .then(async (res) => {
            const json = await res.json().catch(() => null)
            if (!res.ok || !json?.success || !json?.data) {
              throw new Error(json?.error || 'Failed to load dependencies')
            }
            if (dependenciesAbortController.signal.aborted) return
            setDraftBlockedBy(json.data.blockedBy || [])
            setInitialDependencies(json.data.blockedBy || [])
            setDraftBlocking(json.data.blocking || [])
            setInitialBlockingTasks(json.data.blocking || [])
          })
          .catch((err) => {
            if (err?.name === 'AbortError' || dependenciesAbortController.signal.aborted) return
            console.error('Failed to load dependencies in EditTaskModal:', err)
            setDependenciesError('Failed to load dependencies')
          })
          .finally(() => {
            if (!dependenciesAbortController.signal.aborted) {
              setDependenciesLoading(false)
            }
          })
      } else {
        setDependenciesLoading(false)
      }

      // Get project ID - use task.project if available
      const getProjectId = async () => {
        let projectId: string | null = null

        // First, try to get project ID from task object
        if (task.project) {
          projectId = typeof task.project === 'string' ? task.project : task.project._id
        }

        // Fetch all data if we have a project ID
        if (projectId) {
          Promise.all([
            fetchUsers(projectId),
            fetchProjectStatuses(projectId),
            fetchStories(projectId),
            fetchEpics(projectId),
            fetchCategories(projectId)
          ]).catch((error) => {
            console.error('Error fetching task edit data:', error)
          })
        } else {
          setUsers([])
          setStories([])
          setEpics([])
          setCategories([])
        }
      }

      getProjectId()
      return () => {
        dependenciesAbortController.abort()
      }
    }
  }, [isOpen, task])

  const getCategoryTitle = useCallback((categoryKey?: string): string => {
    if (!categoryKey) return ''
    const found = categories.find(c =>
      c.key === categoryKey ||
      c.key.toLowerCase() === categoryKey.toLowerCase() ||
      c.title.toLowerCase() === categoryKey.toLowerCase()
    )
    return found ? found.title : categoryKey
  }, [categories])

  const handleCategoriesUpdated = useCallback((updatedCategories: TaskCategory[], deleteInfo?: { deletedKey: string; targetKey?: string }) => {
    setCategories(updatedCategories)
    const resolveNext = (current: string) => {
      if (deleteInfo && (current === deleteInfo.deletedKey || current.toLowerCase() === deleteInfo.deletedKey.toLowerCase())) {
        return deleteInfo.targetKey || ''
      }
      const match = updatedCategories.find(c =>
        c.key === current ||
        c.key.toLowerCase() === current.toLowerCase() ||
        c.title.toLowerCase() === current.toLowerCase()
      )
      return match ? match.key : ''
    }
    setFormData(prev => ({ ...prev, category: resolveNext(prev.category) }))
    setInitialFormData(prev => (prev ? ({ ...prev, category: resolveNext(prev.category) }) : prev))
    onRefreshTasks?.()
  }, [onRefreshTasks])

  const fetchCategories = useCallback(async (projectIdParam: string | undefined) => {
    if (!projectIdParam) {
      setCategories([])
      setLoadingCategories(false)
      return
    }

    setLoadingCategories(true)
    try {
      const response = await fetch(`/api/projects/${encodeURIComponent(projectIdParam)}/task-categories`)
      const data = await response.json()

      if (!response.ok || !data.success || !Array.isArray(data.data)) {
        setCategories([])
        return
      }

      const sortedCategories = [...data.data].sort((a: TaskCategory, b: TaskCategory) => a.order - b.order)
      setCategories(sortedCategories)
      setFormData(prev => {
        if (!prev.category) return prev
        const match = sortedCategories.find(c =>
          c.key === prev.category ||
          c.key.toLowerCase() === prev.category.toLowerCase() ||
          c.title.toLowerCase() === prev.category.toLowerCase()
        )
        return match ? { ...prev, category: match.key } : prev
      })
    } catch (err) {
      console.error('Failed to fetch task categories:', err)
      setCategories([])
    } finally {
      setLoadingCategories(false)
    }
  }, [])

  const fetchProjectStatuses = async (projectId?: string) => {
    if (!projectId) {
      setAvailableStatuses(SUBTASK_STATUS_OPTIONS)
      return
    }

    try {
      const response = await fetch(`/api/projects/${projectId}`)
      const data = await response.json()

      if (data.success && data.data?.settings?.kanbanStatuses && data.data.settings.kanbanStatuses.length > 0) {
        const statuses = data.data.settings.kanbanStatuses.map((col: any) => ({
          value: col.key as SubtaskStatus,
          label: col.title
        }))
        setAvailableStatuses(statuses)
      } else {
        setAvailableStatuses(SUBTASK_STATUS_OPTIONS)
      }
    } catch (err) {
      console.error('Failed to fetch project statuses:', err)
      setAvailableStatuses(SUBTASK_STATUS_OPTIONS)
    }
  }

  const fetchUsers = async (projectId: string) => {
    if (!projectId) {
      setUsers([])
      return
    }

    setLoadingUsers(true)
    try {
      // Fetch project data with populated team members
      const response = await fetch(`/api/projects/${projectId}`)
      const data = await response.json()

      if (response.ok && data.success && data.data) {
        const members = Array.isArray(data.data.teamMembers) ? data.data.teamMembers : []

        // Transform populated team members data
        const populatedMembers: User[] = members.map((member: any) => ({
          _id: String(member.memberId._id),
          firstName: member.memberId.firstName,
          lastName: member.memberId.lastName,
          email: member.memberId.email || '',
          projectHourlyRate: member.hourlyRate
        }))

        setUsers(populatedMembers)

        // Set billable default from project
        const billableDefault = typeof data.data.isBillableByDefault === 'boolean' ? data.data.isBillableByDefault : true
        setFormData(prev => ({ ...prev, isBillable: billableDefault }))
      } else {
        setUsers([])
      }
    } catch (error) {
      console.error('Failed to fetch users:', error)
      setUsers([])
    } finally {
      setLoadingUsers(false)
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
      const response = await fetch(`/api/epics?project=${encodeURIComponent(projectId)}&all=true`)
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

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    // Validate required fields
    if (assignedTo.length === 0) {
      notifyError({ title: 'Validation Error', message: 'Please assign this task to at least one team member' })
      setLoading(false)
      return
    }

    if (!formData.category) {
      notifyError({ title: 'Validation Error', message: 'Please select a task category' })
      setLoading(false)
      return
    }

    try {
      const preparedSubtasks = subtasks
        .filter(st => st.title && st.title.trim().length > 0)
        .map(subtask => ({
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
            .filter(n => n.title && n.title.trim().length > 0)
            .map(n => ({
              _id: n._id,
              title: n.title.trim(),
              description: n.description?.trim() || undefined,
              status: n.status || 'todo',
              isCompleted: n.status === 'done' ? true : !!n.isCompleted
            }))
        }))

      // Check subtask completion rules before submitting
      const hasIncomplete = preparedSubtasks.some(st => {
        const isStDone = st.isCompleted || st.status === 'done'
        if (!isStDone) return true
        return (st.subtasks || []).some(n => !n.isCompleted && n.status !== 'done')
      })

      let finalStatus = formData.status
      if (finalStatus === 'done' && hasIncomplete) {
        notifyError({
          title: 'Completion Blocked',
          message: 'Cannot mark task as complete: all subtasks and nested subtasks must be completed first.'
        })
        setLoading(false)
        return
      } else if (preparedSubtasks.length > 0 && !hasIncomplete) {
        finalStatus = 'done'
      }

      const response = await fetch(`/api/tasks/${task._id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          ...formData,
          status: finalStatus,
          assignedTo: assignedTo.map(assignee => ({
            user: assignee._id,
            firstName: assignee.firstName,
            lastName: assignee.lastName,
            email: assignee.email,
            hourlyRate: assignee.hourlyRate ? Number.parseFloat(assignee.hourlyRate) : undefined
          })),
          estimatedHours: formData.estimatedHours ? Number.parseFloat(formData.estimatedHours) : undefined,
          dueDate: formData.dueDate || undefined,
          labels: formData.labels ? formData.labels.split(',').map(label => label.trim()) : [],
          story: formData.story || undefined,
          epic: formData.epic || undefined,
          subtasks: preparedSubtasks
        })
      })

      const data = await response.json()

      if (data.success) {
        if (task?._id && !dependenciesLoading && !dependenciesError) {
          await syncTaskDependencies(
            task._id,
            initialDependencies,
            initialBlockingTasks,
            draftBlockedBy,
            draftBlocking
          )
        }

        notifySuccess({ title: 'Task Updated', message: 'Task updated successfully' })
        // Call update callback asynchronously to not block UI
        setTimeout(() => {
          onTaskUpdated()
        }, 0)
        onClose()
      } else {
        const message = data.error || 'Failed to update task'
        notifyError({ title: 'Failed to Update Task', message })
      }
    } catch (error: any) {
      notifyError({ title: 'Failed to Update Task', message: error?.message || 'Failed to update task' })
    } finally {
      setLoading(false)
    }
  }



  const hasChanges = (): boolean => {
    // If initial data hasn't been loaded yet, no changes can be detected
    if (!initialFormData) return false

    // Normalize values for comparison
    const normalizeString = (val: string | undefined | null): string => {
      return (val || '').trim()
    }

    const normalizeNumber = (val: string | undefined | null): string => {
      return (val || '').trim()
    }

    // Check if assignedTo have changed
    const initialAssignedTo = initialFormData?.assignedTo
      ? (task.assignedTo && Array.isArray(task.assignedTo) && task.assignedTo.length > 0
        ? task.assignedTo.map((a: any) => {
          const userId = typeof a === 'object' && a?.user ? (typeof a.user === 'object' ? a.user._id : a.user) : (a._id || a)
          const firstName = (typeof a.user === 'object' && a.user?.firstName) ? a.user.firstName : (a.firstName || '')
          const lastName = (typeof a.user === 'object' && a.user?.lastName) ? a.user.lastName : (a.lastName || '')
          const email = (typeof a.user === 'object' && a.user?.email) ? a.user.email : (a.email || '')
          return {
            _id: userId,
            firstName,
            lastName,
            email,
            hourlyRate: a.hourlyRate !== undefined ? String(a.hourlyRate) : undefined
          }
        })
        : [{
          _id: initialFormData.assignedTo,
          firstName: '',
          lastName: '',
          email: '',
          hourlyRate: undefined
        }])
      : []
    const assignedToChanged = JSON.stringify(assignedTo.sort((a: any, b: any) => a._id.localeCompare(b._id))) !== JSON.stringify(initialAssignedTo.sort((a: any, b: any) => a._id.localeCompare(b._id)))

    // Check if form data has changed
    const formDataChanged =
      normalizeString(formData.title) !== normalizeString(initialFormData.title) ||
      normalizeString(formData.description) !== normalizeString(initialFormData.description) ||
      formData.status !== initialFormData.status ||
      formData.priority !== initialFormData.priority ||
      formData.type !== initialFormData.type ||
      assignedToChanged ||
      normalizeNumber(formData.estimatedHours) !== normalizeNumber(initialFormData.estimatedHours) ||
      (formData.dueDate || '') !== (initialFormData.dueDate || '') ||
      normalizeString(formData.labels) !== normalizeString(initialFormData.labels) ||
      (formData.story || '') !== (initialFormData.story || '') ||
      (formData.epic || '') !== (initialFormData.epic || '') ||
      formData.category !== initialFormData.category

    if (formDataChanged) {
      return true
    }

    // Filter out empty new subtasks (those without _id and empty title) for comparison
    // Only count subtasks that have either an _id (existing) or a non-empty title (new but filled)
    const validCurrentSubtasks = subtasks.filter(st => {
      if (st._id) return true // Existing subtask
      return st.title.trim().length > 0 // New subtask with content
    })

    const validInitialSubtasks = initialSubtasks.filter(st => {
      if (st._id) return true // Existing subtask
      return st.title.trim().length > 0 // New subtask with content
    })

    // Check if subtasks have changed (length difference)
    if (validCurrentSubtasks.length !== validInitialSubtasks.length) {
      return true
    }

    // If no valid subtasks, no changes in subtasks
    if (validCurrentSubtasks.length === 0) {
      return false
    }

    // Compare each subtask by index (order matters)
    for (let i = 0; i < validCurrentSubtasks.length; i++) {
      const current = validCurrentSubtasks[i]
      const initial = validInitialSubtasks[i]

      if (!initial) {
        return true // New subtask added
      }

      // For existing subtasks with _id, verify _id matches
      if (current._id && initial._id && current._id !== initial._id) {
        return true // Different subtask at this position
      }

      // Check if subtask content has changed
      if (
        normalizeString(current.title) !== normalizeString(initial.title) ||
        normalizeString(current.description) !== normalizeString(initial.description) ||
        current.status !== initial.status ||
        current.isCompleted !== initial.isCompleted ||
        (current.assignedTo || '') !== (initial.assignedTo || '') ||
        (current.story || '') !== (initial.story || '') ||
        (current.dueDate ? new Date(current.dueDate).toISOString().split('T')[0] : '') !== (initial.dueDate ? new Date(initial.dueDate).toISOString().split('T')[0] : '') ||
        (current.type || 'subtask') !== (initial.type || 'subtask') ||
        (current.priority || 'medium') !== (initial.priority || 'medium') ||
        (current.estimatedHours !== undefined && current.estimatedHours !== null ? Number(current.estimatedHours) : '') !== (initial.estimatedHours !== undefined && initial.estimatedHours !== null ? Number(initial.estimatedHours) : '') ||
        JSON.stringify(current.subtasks || []) !== JSON.stringify(initial.subtasks || [])
      ) {
        return true
      }
    }

    // Check if dependencies have changed
    const initialDepIds = (initialDependencies || []).map((t: any) => (t?._id || t).toString()).sort()
    const draftDepIds = (draftBlockedBy || []).map((t: any) => (t?._id || t).toString()).sort()
    if (JSON.stringify(initialDepIds) !== JSON.stringify(draftDepIds)) {
      return true
    }

    const initialBlkIds = (initialBlockingTasks || []).map((t: any) => (t?._id || t).toString()).sort()
    const draftBlkIds = (draftBlocking || []).map((t: any) => (t?._id || t).toString()).sort()
    if (JSON.stringify(initialBlkIds) !== JSON.stringify(draftBlkIds)) {
      return true
    }

    return false
  }

  // Compute if there are changes and if button should be enabled
  const hasFormChanges = hasChanges()
  const isButtonDisabled = loading || dependenciesLoading || !formData.title.trim() || !initialFormData || !hasFormChanges || assignedTo.length === 0 || !formData.category

  // Required-field messages so users know why Update is disabled
  const missingTitle = !formData.title.trim()
  const missingAssignee = assignedTo.length === 0 && !loadingUsers
  const missingCategory = !!taskProjectId && !formData.category && !loadingCategories
  const saveBlockReason = missingTitle
    ? 'Enter a title to save'
    : missingAssignee
      ? 'Assign at least one team member to save'
      : missingCategory
        ? 'Select a category to save'
        : null

  if (!isOpen || !task) return null

  return (
    <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center z-50">
      <TooltipProvider>
        <Card className="w-full max-w-4xl max-h-[90vh] flex flex-col m-4 sm:m-6 overflow-hidden">
          <CardHeader className="flex-shrink-0">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle>Edit Task</CardTitle>
                <CardDescription>Update task details and subtasks</CardDescription>
              </div>
              <Button variant="ghost" size="sm" onClick={onClose}>
                <X className="h-4 w-4" />
              </Button>
            </div>
          </CardHeader>
          <CardContent className="flex-1 overflow-y-auto">
            <form onSubmit={handleSubmit} className="space-y-6" id="edit-task-form">
              <div className="grid gap-4 md:grid-cols-2 min-w-0 overflow-hidden">
                <div className="md:col-span-2">
                  <label className="text-sm font-medium text-foreground">Task Title *</label>
                  <Input
                    value={formData.title}
                    onChange={(e) => setFormData({ ...formData, title: e.target.value })}
                    placeholder="Enter task title"
                    className={`mt-1 ${missingTitle ? 'border-red-500 focus-visible:ring-red-500/30' : ''}`}
                    required
                  />
                  {missingTitle && (
                    <p className="mt-1 text-xs text-red-500">Enter a title to save</p>
                  )}
                </div>

                <div className="md:col-span-2">
                  <label className="text-sm font-medium text-foreground">Description</label>
                  <div className="mt-1 overflow-hidden rounded-md min-w-0">
                    <RichTextEditor
                      value={formData.description}
                      onChange={(value) => setFormData(prev => ({ ...prev, description: value }))}
                      placeholder="Enter task description with rich formatting..."
                      disabled={loading}
                      maxLength={10000}
                      showCharCount={true}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    Maximum 10,000 characters.
                  </p>
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Status</label>
                  <Select value={formData.status} onValueChange={(value) => setFormData({ ...formData, status: value as SubtaskStatus })} disabled={!task?.sprint}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {availableStatuses.map((option) => (
                        <SelectItem key={option.value} value={option.value}>
                          {option.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Priority</label>
                  <Select value={formData.priority} onValueChange={(value) => setFormData({ ...formData, priority: value as TaskFormData['priority'] })}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="low">Low</SelectItem>
                      <SelectItem value="medium">Medium</SelectItem>
                      <SelectItem value="high">High</SelectItem>
                      <SelectItem value="critical">Critical</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Type</label>
                  <Select value={formData.type} onValueChange={(value) => setFormData({ ...formData, type: value as TaskFormData['type'] })}>
                    <SelectTrigger className="mt-1">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="task">Task</SelectItem>
                      <SelectItem value="bug">Bug</SelectItem>
                      <SelectItem value="feature">Feature</SelectItem>
                      <SelectItem value="improvement">Improvement</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {taskProjectId && (
                  <div>
                    <div className="mb-1 flex items-center justify-between gap-2">
                      <label className="text-sm font-medium text-foreground">Category *</label>
                      <PermissionGate permission={Permission.PROJECT_UPDATE} projectId={taskProjectId}>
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
                      value={formData.category}
                      onValueChange={(value) => {
                        if (!value) return;
                        setFormData({ ...formData, category: value })
                      }}
                      disabled={!taskProjectId || loadingCategories}
                      onOpenChange={(open) => { if (open) setCategoryQuery('') }}
                    >
                      <SelectTrigger className={`mt-0 w-full ${missingCategory ? 'border-red-500 focus:ring-red-500/30' : ''}`}>
                        <SelectValue placeholder={
                          !taskProjectId
                            ? 'Select a project first'
                            : loadingCategories
                              ? 'Loading categories...'
                              : 'Select a category'
                        }>
                          {formData.category ? getCategoryTitle(formData.category) : undefined}
                        </SelectValue>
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
                              const query = categoryQuery.toLowerCase().trim()
                              const filteredCategories = categories.filter(category =>
                                !query || category.title.toLowerCase().includes(query)
                              )
                              return filteredCategories.length === 0 ? (
                                <div className="px-2 py-1 text-sm text-muted-foreground">No categories found for this project</div>
                              ) : (
                                filteredCategories.map((category) => (
                                  <SelectItem key={category.key} value={category.key}>
                                    <span className="truncate block">{category.title}</span>
                                  </SelectItem>
                                ))
                              )
                            })()}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                    {!loadingCategories && categories.length === 0 && taskProjectId && (
                      <LoadDefaultCategoriesButton projectId={taskProjectId} onLoaded={setCategories} />
                    )}
                    {missingCategory && (
                      <p className="mt-1 text-xs text-red-500">Select a category to save</p>
                    )}
                  </div>
                )}

                {task?.project && (
                  <>
                    <div>
                      <label className="text-sm font-medium text-foreground">User Story</label>
                      <Select
                        value={formData.story}
                        onValueChange={(value) => {
                          const selectedStory = stories.find(s => s._id === value)
                          setFormData({
                            ...formData,
                            story: value,
                            epic: selectedStory?.epic?._id || ''
                          })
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
                                    <TruncateTooltip text={story.title}>
                                      <div className="truncate max-w-full">{story.title}</div>
                                    </TruncateTooltip>
                                  </SelectItem>
                                ))
                              })()}
                            </div>
                          </div>
                        </SelectContent>
                      </Select>
                    </div>

                    <div>
                      <label className="text-sm font-medium text-foreground">Epic</label>
                      <Select
                        value={formData.epic}
                        onValueChange={(value) => setFormData({ ...formData, epic: value })}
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

                                if (!formData.story) {
                                  // No story selected, show all epics
                                  availableEpics = epics
                                } else {
                                  // Story selected, check if it has an epic
                                  const selectedStory = stories.find(s => s._id === formData.story)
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
                                    <TruncateTooltip text={epic.title}>
                                      <div className="truncate max-w-full">{epic.title}</div>
                                    </TruncateTooltip>
                                  </SelectItem>
                                ))
                              })()}
                            </div>
                          </div>
                        </SelectContent>
                      </Select>
                    </div>
                  </>
                )}

                <div className="md:col-span-2">
                  <label className="text-sm font-medium text-foreground">Assigned To *</label>
                  <div className="space-y-2 mt-1">
                    <Select
                      value=""
                      onValueChange={(value) => {
                        if (!assignedTo.some(assignee => assignee._id === value)) {
                          const selectedUser = users.find(u => u._id === value)
                          if (selectedUser) {
                            setAssignedTo(prev => [...prev, {
                              _id: selectedUser._id,
                              firstName: selectedUser.firstName,
                              lastName: selectedUser.lastName,
                              email: selectedUser.email,
                              hourlyRate: assigneeHourlyRates[selectedUser._id] || ''
                            }])
                            setAssigneeQuery('')
                          }
                        }
                      }}
                      onOpenChange={(open) => { if (open) setAssigneeQuery(""); }}
                    >
                      <SelectTrigger className={assignedTo.length === 0 ? 'border-destructive' : ''}>
                        <SelectValue placeholder={loadingUsers ? 'Loading members...' : 'Select team members *'} />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={assigneeQuery}
                            onChange={e => setAssigneeQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder={loadingUsers ? 'Loading members...' : 'Type to search team members'}
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {loadingUsers ? (
                              <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                                <Loader2 className="h-4 w-4 animate-spin" />
                                <span>Loading members...</span>
                              </div>
                            ) : users.length === 0 ? (
                              <div className="px-2 py-1 text-sm text-muted-foreground">No team members found</div>
                            ) : (() => {
                              const q = assigneeQuery.toLowerCase().trim()
                              const filtered = users.filter(u =>
                                !q ||
                                `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
                                u.email.toLowerCase().includes(q)
                              )
                                .sort((a, b) => {
                                  const nameA = `${a.firstName || ''} ${a.lastName || ''}`.trim()
                                  const nameB = `${b.firstName || ''} ${b.lastName || ''}`.trim()
                                  return nameA.localeCompare(nameB, undefined, { sensitivity: 'base', numeric: true })
                                })

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching members</div>
                                )
                              }

                              return filtered.map(user => {
                                const isSelected = assignedTo.some(assignee => assignee._id === user._id)
                                return (
                                  <SelectItem
                                    key={user._id}
                                    value={user._id}
                                    disabled={isSelected}
                                    className={isSelected ? 'opacity-50 cursor-not-allowed' : ''}
                                  >
                                    <div className="flex items-center justify-between w-full">
                                      <span>{user.firstName} {user.lastName} <span className="text-muted-foreground">({user.email})</span></span>
                                      {isSelected && (
                                        <span className="text-xs text-muted-foreground ml-2">Selected</span>
                                      )}
                                    </div>
                                  </SelectItem>
                                )
                              })
                            })()}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                    {!loadingUsers && users.length > 0 && (
                      <div className="flex justify-end">
                        {assignedTo.length < users.length ? (
                          <button
                            type="button"
                            onClick={() => {
                              const allAssignees = users.map(u => ({
                                _id: u._id,
                                firstName: u.firstName,
                                lastName: u.lastName,
                                email: u.email,
                                hourlyRate: assigneeHourlyRates[u._id] || ''
                              }))
                              setAssignedTo(allAssignees)
                            }}
                            className="text-xs text-primary hover:text-primary/80 font-medium"
                          >
                            Select All
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setAssignedTo([])}
                            className="text-xs text-primary hover:text-primary/80 font-medium"
                          >
                            Deselect All
                          </button>
                        )}
                      </div>
                    )}
                    {assignedTo.length > 0 && (
                      <div className="space-y-2">
                        <div className="flex flex-wrap gap-2">
                          {assignedTo.map((assignee: any) => {
                            const u = users.find(x => x._id === assignee._id) ?? (assignee.deleted ? assignee : null);
                            if (!u) return null; // Skip if user not found
                            return (
                              <Badge
                                key={assignee._id}
                                variant="secondary"
                                className="flex items-center gap-1 px-3 py-1 text-xs bg-background border"
                                title={u.email ? `${u.firstName} ${u.lastName} (${u.email})` : `${u.firstName} ${u.lastName}`}
                              >
                                <span className="truncate max-w-[150px]">{u!.firstName} {u!.lastName}</span>
                                <button
                                  type="button"
                                  onClick={() => setAssignedTo(prev => prev.filter(a => a._id !== assignee._id))}
                                  className="ml-1 rounded-full p-0.5 hover:bg-muted focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
                                  aria-label={`Remove ${u!.firstName} ${u!.lastName}`}
                                >
                                  <X className="h-3 w-3" />
                                </button>
                              </Badge>
                            )
                          })}
                        </div>
                        {/* Hourly rate inputs for each assignee */}
                        {/* <div className="space-y-2">
                        <label className="text-xs font-medium text-muted-foreground">Hourly Rates (optional)</label>
                        <div className="grid gap-2">
                          {assignedTo.map((assignee: any) => {
                            const u = users.find(x => x._id === assignee._id);
                            if (!u) return null;
                            const defaultRate = u.projectHourlyRate;
                            return (
                              <div key={assignee._id} className="flex items-center gap-2">
                                <span className="text-sm min-w-0 flex-1 truncate">{u.firstName} {u.lastName}</span>
                                <div className="flex items-center gap-1">
                                  <Input
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={assignee.hourlyRate || ''}
                                    onChange={(e) => {
                                      const newRate = e.target.value;
                                      setAssignedTo(prev => prev.map(a =>
                                        a._id === assignee._id ? { ...a, hourlyRate: newRate } : a
                                      ));
                                    }}
                                    placeholder={defaultRate ? `${defaultRate}` : 'Set rate'}
                                    className="w-20 h-7 text-xs"
                                  />
                                  <span className="text-xs text-muted-foreground">/hr</span>
                                  {defaultRate && (
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setAssignedTo(prev => prev.map(a =>
                                          a._id === assignee._id ? { ...a, hourlyRate: defaultRate.toString() } : a
                                        ));
                                      }}
                                      className="text-xs text-primary hover:text-primary/80"
                                      title="Use project default rate"
                                    >
                                      Use default
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div> */}
                      </div>
                    )}
                    {missingAssignee && (
                      <p className="text-xs text-red-500">Assign at least one team member to save</p>
                    )}
                  </div>
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Estimated Hours</label>
                  <Input
                    type="number"
                    step="0.5"
                    value={formData.estimatedHours}
                    onChange={(e) => setFormData({ ...formData, estimatedHours: e.target.value })}
                    placeholder="e.g., 8"
                    className="mt-1"
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Due Date</label>
                  <Input
                    type="date"
                    value={formData.dueDate}
                    onChange={(e) => setFormData({ ...formData, dueDate: e.target.value })}
                    className="mt-1"
                  />
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-sm font-medium text-foreground">Billable</label>
                    <p className="text-xs text-muted-foreground">Override project default for this task.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.isBillable}
                    onChange={(e) => setFormData(prev => ({ ...prev, isBillable: e.target.checked }))}
                  />
                </div>

                <div>
                  <label className="text-sm font-medium text-foreground">Labels</label>
                  <Input
                    value={formData.labels}
                    onChange={(e) => setFormData({ ...formData, labels: e.target.value })}
                    placeholder="e.g., frontend, urgent, design"
                    className="mt-1"
                  />
                  <p className="text-xs text-muted-foreground mt-1">Separate multiple labels with commas</p>
                </div>
              </div>

              {/* Subtasks Section */}
              <div className="pt-4 border-t border-[var(--apple-separator)]">
                <SubtasksEditor
                  subtasks={subtasks}
                  onChange={setSubtasks}
                  projectMembers={users}
                  stories={stories}
                  onAssigneeAdded={(newUserId) => {
                    const alreadySelected = assignedTo.some(a => a._id === newUserId)
                    if (!alreadySelected) {
                      const member = users.find(u => u._id === newUserId)
                      if (member) {
                        setAssignedTo(prev => [...prev, {
                          _id: member._id,
                          firstName: member.firstName,
                          lastName: member.lastName,
                          email: member.email,
                          hourlyRate: member.projectHourlyRate?.toString()
                        }])
                      }
                    }
                  }}
                  disabled={loading}
                />
              </div>

              {/* Dependencies Section */}
              {task?._id && (
                <div className="pt-4 border-t border-[var(--apple-separator)]">
                  <TaskDependencies
                    taskId={task._id}
                    projectId={task.project as any}
                    taskStatus={formData.status || task.status}
                    initialBlockedBy={draftBlockedBy}
                    initialBlocking={draftBlocking}
                    loading={dependenciesLoading}
                    disabled={dependenciesLoading || Boolean(dependenciesError)}
                    staged={true}
                    onChange={({ blockedBy, blocking }) => {
                      setDraftBlockedBy(blockedBy)
                      setDraftBlocking(blocking)
                    }}
                  />
                  {dependenciesError && (
                    <p className="text-xs text-destructive mt-1.5">{dependenciesError}</p>
                  )}
                </div>
              )}

            </form>
          </CardContent>
          <div className="flex-shrink-0 px-4 sm:px-6 pb-4 sm:pb-6 pt-3 sm:pt-4 border-t">
            <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-end gap-2 sm:gap-0 sm:space-x-2">
              {saveBlockReason && (
                <span className="text-xs text-red-500 sm:mr-auto">{saveBlockReason}</span>
              )}
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                form="edit-task-form"
                disabled={isButtonDisabled}
              >
                {loading ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Updating...
                  </>
                ) : (
                  <>
                    <Save className="h-4 w-4 mr-2" />
                    Update Task
                  </>
                )}
              </Button>
            </div>
          </div>
        </Card>
      </TooltipProvider>
      <TaskCategoryManagerModal
        isOpen={isCategoryManagerOpen}
        onClose={() => setIsCategoryManagerOpen(false)}
        projectId={taskProjectId}
        onCategoriesUpdated={handleCategoriesUpdated}
      />
    </div>
  )
}

interface TruncateTooltipProps {
  text?: string | number | null
  children: React.ReactElement
}

function TruncateTooltip({ text, children }: TruncateTooltipProps) {
  const displayText = text === undefined || text === null ? '' : String(text)
  if (!displayText.trim()) {
    return children
  }

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {children}
      </TooltipTrigger>
      <TooltipContent side="top" align="start">
        <p className="max-w-sm break-words">{displayText}</p>
      </TooltipContent>
    </Tooltip>
  )
}
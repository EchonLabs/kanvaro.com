'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { MainLayout } from '@/components/layout/MainLayout'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { RichTextEditor } from '@/components/ui/RichTextEditor'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useNotify } from '@/lib/notify'
import { useAuthContext } from '@/contexts/AuthContext'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionGate } from '@/lib/permissions/permission-components'
import LoadDefaultCategoriesButton from '@/components/tasks/LoadDefaultCategoriesButton'
import TaskCategoryManagerModal from '@/components/tasks/TaskCategoryManagerModal'
import {
  ArrowLeft,
  Save,
  Loader2,
  Target,
  Plus,
  X,
  Trash2,
  Paperclip,
  Info,
  Settings2
} from 'lucide-react'
import { AttachmentList } from '@/components/ui/AttachmentList'
import { countWords, TASK_TITLE_MAX_WORDS, truncateToMaxWords } from '@/lib/text/word-limit'
import { SubtasksEditor, SubtaskItem } from '@/components/tasks/SubtasksEditor'
import { TaskDependencies, syncTaskDependencies } from '@/components/tasks/TaskDependencies'
import { computeIsFormValid } from './isFormValid'

interface Project {
  _id: string
  name: string
}

interface User {
  _id: string
  firstName: string
  lastName: string
  email: string
  projectHourlyRate?: number
  isActive?: boolean
}

interface Story {
  _id: string
  title: string
  description: string
  status: 'todo' | 'in_progress' | 'review' | 'testing' | 'done' | 'cancelled'
  priority: 'low' | 'medium' | 'high' | 'critical'
  project: {
    _id: string
    name: string
  }
  epic?: {
    _id: string
    title: string
  }
  sprint?: {
    _id: string
    name: string
  }
  assignedTo?: {
    firstName: string
    lastName: string
    email: string
  }
  createdBy: {
    firstName: string
    lastName: string
    email: string
  }
  storyPoints?: number
  dueDate?: string
  estimatedHours?: number
  acceptanceCriteria: string[]
  tags: string[]
  createdAt: string
  updatedAt: string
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
  title: string
  description?: string
  status: SubtaskStatus
  isCompleted: boolean
}

interface CurrentUser {
  id: string
  firstName: string
  lastName: string
  email: string
}

interface AttachmentDraft {
  name: string
  url: string
  size: number
  type: string
  uploadedAt: string
  uploadedByName: string
  uploadedById: string
}

function mapUserResponse(data: any): CurrentUser | null {
  if (!data) return null
  const id = typeof data.id === 'string' ? data.id : (typeof data._id === 'string' ? data._id : '')
  if (!id) return null
  return {
    id,
    firstName: data.firstName || '',
    lastName: data.lastName || '',
    email: data.email || ''
  }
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

export default function CreateTaskPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuthContext()

  const router = useRouter()
  const [loading, setLoading] = useState(false)
  // Use the notification hook
  const { error: notifyError, success: notifySuccess } = useNotify()

  const [projects, setProjects] = useState<Project[]>([])
  const [projectMembers, setProjectMembers] = useState<User[]>([])
  const [loadingProjectMembers, setLoadingProjectMembers] = useState(false)
  const [stories, setStories] = useState<Story[]>([])
  const [epics, setEpics] = useState<Epic[]>([])
  const [loadingEpics, setLoadingEpics] = useState(false)
  const [categories, setCategories] = useState<Array<{ key: string; title: string; order: number }>>([])
  const [loadingCategories, setLoadingCategories] = useState(false)
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false)
  const [storyQuery, setStoryQuery] = useState('')
  const [epicQuery, setEpicQuery] = useState('')
  const [categoryQuery, setCategoryQuery] = useState('')
  const today = new Date().toISOString().split('T')[0]
  const [projectQuery, setProjectQuery] = useState("");
  const [assignedTo, setAssignedTo] = useState<string[]>([])
  const [assigneeQuery, setAssigneeQuery] = useState('');
  const [newLabel, setNewLabel] = useState('')
  const [subtasks, setSubtasks] = useState<SubtaskItem[]>([])
  const [currentUser, setCurrentUser] = useState<CurrentUser | null>(null)
  const [attachments, setAttachments] = useState<AttachmentDraft[]>([])
  const [attachmentError, setAttachmentError] = useState('')
  const [draftBlockedBy, setDraftBlockedBy] = useState<any[]>([])
  const [draftBlocking, setDraftBlocking] = useState<any[]>([])
  const [isUploadingAttachment, setIsUploadingAttachment] = useState(false)
  const attachmentInputRef = useRef<HTMLInputElement>(null)
  // Where to land after a successful create (e.g. the sprint view that sent us here).
  const returnToRef = useRef<string | null>(null)

  // Word limit validation state
  const [titleWordLimitMessage, setTitleWordLimitMessage] = useState('')
  const [titleWordLimitIsError, setTitleWordLimitIsError] = useState(false)

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    displayId: '',
    project: '',
    story: '',
    epic: '',
    parentTask: '',
    assignedTo: '',
    priority: 'medium',
    type: 'task',
    dueDate: '',
    estimatedHours: '',
    labels: [] as string[],
    isBillable: false,
    category: ''
  })

  const fetchProjects = useCallback(async () => {
    try {
      const response = await fetch('/api/projects')
      const data = await response.json()

      if (data.success && Array.isArray(data.data)) {
        setProjects(data.data)
      } else {
        setProjects([])
      }
    } catch (err) {
      console.error('Failed to fetch projects:', err)
      setProjects([])
    }
  }, [])

  const fetchStories = useCallback(async (projectId: string) => {
    if (!projectId) {
      setStories([])
      return
    }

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
    }
  }, [])

  const fetchEpics = useCallback(async (projectId: string) => {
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
  }, [])

  const fetchProjectMembers = useCallback(async (projectId: string) => {
    if (!projectId) {
      setProjectMembers([])
      return
    }

    setLoadingProjectMembers(true)
    setLoadingCategories(true)
    try {
      const response = await fetch(`/api/projects/${projectId}`)
      const data = await response.json()

      if (response.ok && data.success && data.data) {
        const members = Array.isArray(data.data.teamMembers) ? data.data.teamMembers : []

        // Transform populated team members data
        const populatedMembers = members
          .map((member: any) => ({
            _id: member.memberId._id,
            firstName: member.memberId.firstName,
            lastName: member.memberId.lastName,
            email: member.memberId.email,
            projectHourlyRate: member.hourlyRate,
            isActive: member.memberId.isActive !== false
          }))
          .filter((member: any) => member.isActive)

        setProjectMembers(populatedMembers)

        const projectCategories = Array.isArray(data.data.settings?.taskCategories)
          ? [...data.data.settings.taskCategories].sort((a, b) => a.order - b.order)
          : []
        setCategories(projectCategories)

        // Set billable default from project
        const billableDefault = typeof data.data.isBillableByDefault === 'boolean' ? data.data.isBillableByDefault : true
        setFormData(prev => ({ ...prev, isBillable: billableDefault }))
      } else {
        setProjectMembers([])
      }
    } catch (error) {
      console.error('Failed to fetch project members:', error)
      setProjectMembers([])
    } finally {
      setLoadingProjectMembers(false)
      setLoadingCategories(false)
    }
  }, [])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    try {
      // Prevent past due dates
      if (formData.dueDate && formData.dueDate < today) {
        notifyError({ title: 'Invalid Date', message: 'Due date cannot be in the past' })
        setLoading(false)
        return
      }

      // Validate required fields before submitting
      const missingSubtaskTitle = subtasks.some(st => !(st.title && st.title.trim().length > 0)) ||
        subtasks.some(st => (st.subtasks || []).some(n => !(n.title && n.title.trim().length > 0)))

      if (!formData.title.trim() || !formData.project || !formData.dueDate) {
        notifyError({ title: 'Validation Error', message: 'Please fill in all required fields' })
        setLoading(false)
        return
      }

      const titleTrimmed = formData.title.trim()
      if (countWords(titleTrimmed) > TASK_TITLE_MAX_WORDS) {
        notifyError({ title: 'Validation Error', message: `Task title must be ${TASK_TITLE_MAX_WORDS} words or fewer.` })
        setLoading(false)
        return
      }

      if (missingSubtaskTitle) {
        notifyError({ title: 'Validation Error', message: 'Please fill in all required subtask and nested subtask titles' })
        setLoading(false)
        return
      }

      const preparedSubtasks = subtasks
        .filter(st => st.title && st.title.trim().length > 0)
        .map(subtask => ({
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
              title: n.title.trim(),
              description: n.description?.trim() || undefined,
              status: n.status || 'todo',
              isCompleted: n.status === 'done' ? true : !!n.isCompleted
            }))
        }))

      const assignedToPayload = assignedTo.map(userId => {
        const member = projectMembers.find(m => m._id.toString() === userId.toString())
        return {
          user: userId,
          firstName: member?.firstName,
          lastName: member?.lastName,
          email: member?.email
        }
      })

      const response = await fetch('/api/tasks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          title: formData.title.trim(),
          description: formData.description?.trim() || undefined,
          displayId: formData.displayId?.trim() || undefined,
          project: formData.project,
          story: formData.story === 'none' ? undefined : formData.story || undefined,
          epic: formData.epic === 'none' ? undefined : formData.epic || undefined,
          parentTask: formData.parentTask || undefined,
          assignedTo: assignedToPayload,
          priority: formData.priority,
          type: formData.type,
          status: 'backlog',
          dueDate: formData.dueDate,
          estimatedHours: formData.estimatedHours ? parseInt(formData.estimatedHours) : undefined,
          labels: Array.isArray(formData.labels) ? formData.labels : [],
          isBillable: formData.isBillable,
          category: formData.category || undefined,
          subtasks: preparedSubtasks,
          attachments: attachments.map(attachment => ({
            name: attachment.name,
            url: attachment.url,
            size: attachment.size,
            type: attachment.type,
            uploadedAt: attachment.uploadedAt,
            uploadedBy: attachment.uploadedById
          }))
        })
      })

      // Read response body only once - you can't read it twice!
      const data = await response.json().catch(() => ({ error: 'Failed to parse response' }))

      if (!response.ok) {
        notifyError({ title: 'Failed to Create Task', message: data.error || 'Failed to create task' })
        setLoading(false)
        return
      }

      if (data.success) {
        // Sync dependencies if any were staged
        const createdTaskId = data.data?._id
        if (createdTaskId && (draftBlockedBy.length > 0 || draftBlocking.length > 0)) {
          try {
            await syncTaskDependencies(
              createdTaskId,
              [],
              [],
              draftBlockedBy,
              draftBlocking
            )
          } catch (depErr) {
            console.error('Failed to sync dependencies for new task:', depErr)
          }
        }

        notifySuccess({ title: 'Task Created Successfully', message: 'Your task has been created and assigned.' })
        router.push(returnToRef.current ?? '/backlog')
        setAttachments([])
      } else {
        notifyError({ title: 'Failed to Create Task', message: data.error || 'Failed to create task' })
        setLoading(false)
      }
    } catch (err) {
      console.error('Task creation error:', err)
      notifyError({ title: 'Failed to Create Task', message: 'Failed to create task. Please try again.' })
      setLoading(false)
    }
  }

  const handleChange = useCallback((field: string, value: string) => {
    if (field === 'title') {
      handleTitleChange(value)
      return
    }

    setFormData(prev => ({
      ...prev,
      [field]: value
    }))

    if (field === 'project') {
      setAssignedTo([])
      setAssigneeQuery('')
      setProjectMembers([])
      setFormData(prev => ({
        ...prev,
        story: '',
        epic: '',
        category: '',
        isBillable: false // Reset to unchecked when project changes
      }))
      setStories([])
      setEpics([])
      setCategories([])
      if (value) {
        fetchStories(value)
        fetchEpics(value)
        fetchProjectMembers(value)
      }
    }
  }, [fetchStories, fetchEpics, fetchProjectMembers])

  const handleTitleChange = useCallback((nextValue: string) => {
    const attemptedWordCount = countWords(nextValue)
    const truncated = truncateToMaxWords(nextValue, TASK_TITLE_MAX_WORDS)

    if (attemptedWordCount > TASK_TITLE_MAX_WORDS) {
      setTitleWordLimitMessage(`Maximum ${TASK_TITLE_MAX_WORDS} words. Extra words won't be added.`)
      setTitleWordLimitIsError(true)
    } else if (countWords(truncated) >= TASK_TITLE_MAX_WORDS) {
      setTitleWordLimitMessage(`Word limit reached (${TASK_TITLE_MAX_WORDS} words).`)
      setTitleWordLimitIsError(false)
    } else {
      setTitleWordLimitMessage('')
      setTitleWordLimitIsError(false)
    }

    setFormData(prev => ({ ...prev, title: truncated }))
  }, [])

  const addLabel = () => {
    if (newLabel.trim()) {
      setFormData(prev => ({
        ...prev,
        labels: [...prev.labels, newLabel.trim()]
      }))
      setNewLabel('')
    }
  }

  const removeLabel = (index: number) => {
    setFormData(prev => ({
      ...prev,
      labels: prev.labels.filter((_, i) => i !== index)
    }))
  }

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
    setAttachments(prev => [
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

  const handleAttachmentInputChange = useCallback(async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0]
    if (!file) return
    event.target.value = ''

    try {
      setAttachmentError('')
      setIsUploadingAttachment(true)
      await uploadAttachmentFile(file)
    } catch (err) {
      setAttachmentError(err instanceof Error ? err.message : 'Failed to upload attachment')
    } finally {
      setIsUploadingAttachment(false)
    }
  }, [uploadAttachmentFile])

  const handleAttachmentButtonClick = useCallback(() => {
    if (!currentUser) {
      setAttachmentError('User information is still loading. Please try again shortly.')
      return
    }
    attachmentInputRef.current?.click()
  }, [currentUser])

  const handleAttachmentDelete = useCallback((index: number) => {
    setAttachments(prev => prev.filter((_, i) => i !== index))
  }, [])

  // Memoize filtered projects to avoid recalculating on every render
  const filteredProjects = useMemo(() => {
    const q = projectQuery.toLowerCase().trim()
    if (!q) return [...projects].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
    return projects.filter(p => (p.name || '').toLowerCase().includes(q)).sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [projects, projectQuery])

  // Memoize filtered categories to avoid recalculating on every render
  const filteredCategories = useMemo(() => {
    if (!categoryQuery.trim()) return categories
    const q = categoryQuery.toLowerCase()
    return categories.filter(c => c.title.toLowerCase().includes(q))
  }, [categories, categoryQuery])

  const handleCategoriesUpdated = useCallback((updatedCategories: Array<{ key: string; title: string; order: number }>, deleteInfo?: { deletedKey: string; targetKey?: string }) => {
    setCategories(updatedCategories)
    setFormData(prev => {
      if (deleteInfo && (prev.category === deleteInfo.deletedKey || prev.category?.toLowerCase() === deleteInfo.deletedKey?.toLowerCase())) {
        return { ...prev, category: deleteInfo.targetKey || '' }
      }
      return updatedCategories.some(category => category.key === prev.category)
        ? prev
        : { ...prev, category: '' }
    })
  }, [])

  // Memoize filtered project members to avoid recalculating on every render
  const filteredProjectMembers = useMemo(() => {
    const activeMembers = projectMembers.filter(member => member.isActive !== false)
    const q = assigneeQuery.toLowerCase().trim()
    const list = q
      ? activeMembers.filter(u =>
          `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) ||
          u.email.toLowerCase().includes(q)
        )
      : activeMembers
    return list.slice().sort((a, b) => `${a.firstName || ''} ${a.lastName || ''}`.localeCompare(`${b.firstName || ''} ${b.lastName || ''}`))
  }, [projectMembers, assigneeQuery])

  // Word count for title validation
  const titleWordCount = useMemo(() => countWords(formData.title), [formData.title])

  // Required field validation (only fields marked with *)
  const isFormValid = useMemo(() => {
    return computeIsFormValid({
      title: formData.title,
      project: formData.project,
      dueDate: formData.dueDate,
      category: formData.category,
      subtasks
    })
  }, [formData.title, formData.project, formData.dueDate, formData.category, subtasks])

  const attachmentListItems = useMemo(
    () =>
      attachments.map(att => ({
        name: att.name,
        url: att.url,
        size: att.size,
        type: att.type,
        uploadedAt: att.uploadedAt,
        uploadedBy: att.uploadedByName
      })),
    [attachments]
  )

  // Auth initialization - trigger data loading
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      fetchProjects()
      // Read from window rather than useSearchParams, which would need a Suspense boundary.
      const query = new URLSearchParams(window.location.search)
      const returnTo = query.get('returnTo')
      // Same-origin paths only, so the param can't be used as an open redirect.
      returnToRef.current = returnTo && returnTo.startsWith('/') && !returnTo.startsWith('//') ? returnTo : null
      const presetProject = query.get('project')
      if (presetProject) handleChange('project', presetProject)
      // Set currentUser from AuthContext
      if (user) {
        const mapped = mapUserResponse(user)
        if (mapped) setCurrentUser(mapped)
      }
    } else if (!authLoading && !isAuthenticated) {
      router.push('/login')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, isAuthenticated])

  return (
    <MainLayout>
      <div className="space-y-6">
        <div className="flex items-center space-x-4 mb-4">
          <Button variant="ghost" onClick={() => router.back()}>
            <ArrowLeft className="h-4 w-4 mr-2" />
            Back
          </Button>
          <div>
            <div className="flex items-center gap-3">
              <Target className="h-8 w-8 flex-shrink-0" strokeWidth={1.5} style={{ color: 'var(--apple-card-gradient)' }} />
              <div>
                <h1 className="text-[28px] sm:text-[30px] font-bold tracking-tight leading-tight text-[var(--apple-label)]">Create New Task</h1>
                <p className="text-[15px] text-[var(--apple-secondary-label)] mt-0.5">Create a new task for your project</p>
              </div>
            </div>
          </div>
        </div>


        <Card>
          <CardHeader>
            <CardTitle>Task Details</CardTitle>
            <CardDescription>Fill in the details for your new task</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-6">
              <div className="space-y-4">
                <div className="grid gap-6 md:grid-cols-2 items-start">
                  <div>
                    <label className="text-sm font-medium text-foreground">Project *</label>
                    <Select
                      value={formData.project}
                      onValueChange={(value) => handleChange('project', value)}
                      onOpenChange={open => { if (open) setProjectQuery(""); }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Select a project" />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={projectQuery}
                            onChange={e => setProjectQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            onMouseDown={(e) => e.stopPropagation()}
                            placeholder="Type to search projects"
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {filteredProjects.length > 0 ? (
                              filteredProjects.map((project) => (
                                <SelectItem key={project._id} value={project._id} title={project.name}>
                                  <div className="truncate max-w-xs" title={project.name}>
                                    {project.name}
                                  </div>
                                </SelectItem>
                              ))
                            ) : (
                              <div className="px-2 py-1 text-sm text-muted-foreground">No matching projects</div>
                            )}
                          </div>
                        </div>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <label className="text-sm font-medium text-foreground">User Story</label>
                    <Select
                      value={formData.story}
                      onValueChange={(value) => {
                        const selectedStory = stories.find(s => s._id === value)
                        setFormData(prev => ({
                          ...prev,
                          story: value,
                          epic: selectedStory?.epic?._id || ''
                        }))
                      }}
                      onOpenChange={(open) => { if (open) setStoryQuery('') }}
                    >
                      <SelectTrigger className="w-full">
                        <SelectValue placeholder="Select a story" />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={storyQuery}
                            onChange={(e) => setStoryQuery(e.target.value)}
                            onKeyDown={(e) => e.stopPropagation()}
                            placeholder="Type to search stories"
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {(() => {
                              const q = storyQuery.toLowerCase().trim()
                              const filtered = stories.filter(s =>
                                !q || s.title.toLowerCase().includes(q)
                              ).sort((a, b) => (a.title || '').localeCompare(b.title || ''))

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching stories</div>
                                )
                              }

                              return filtered.map((story) => (
                                <SelectItem key={story._id} value={story._id} title={story.title}>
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
                </div>

                <div className="grid gap-6 md:grid-cols-2 items-start">
                  <div>
                    <label className="text-sm font-medium text-foreground">Title *</label>
                    <Input
                      value={formData.title}
                      onChange={(e) => handleTitleChange(e.target.value)}
                      placeholder="Enter task title"
                      required
                    />
                    <div className="mt-1 flex items-center justify-between gap-2">
                      <p className={`text-xs ${titleWordCount >= TASK_TITLE_MAX_WORDS ? 'text-red-600' : 'text-muted-foreground'}`}>
                        {titleWordCount}/{TASK_TITLE_MAX_WORDS} words
                      </p>
                      {titleWordLimitMessage && (
                        <p className={`text-xs ${titleWordLimitIsError ? 'text-red-600' : 'text-muted-foreground'}`}>{titleWordLimitMessage}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label className="text-sm font-medium text-foreground">Epic</label>
                    <Select
                      value={formData.epic}
                      onValueChange={(value) => handleChange('epic', value)}
                      disabled={loadingEpics}
                      onOpenChange={(open) => { if (open) setEpicQuery('') }}
                    >
                      <SelectTrigger className="w-full">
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
                              ).sort((a, b) => (a.title || '').localeCompare(b.title || ''))

                              if (filtered.length === 0) {
                                return (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching epics</div>
                                )
                              }

                              return filtered.map((epic) => (
                                <SelectItem key={epic._id} value={epic._id} title={epic.title}>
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

                  {/* <div>
                    <label className="text-sm font-medium text-foreground">Task ID</label>
                    <Input
                      value={formData.displayId}
                      onChange={(e) => handleChange('displayId', e.target.value)}
                      placeholder="e.g. 3.2"
                    />
                  </div> */}

                {formData.project && (
                  <div className="grid gap-6 md:grid-cols-2 items-start">
                    <div>
                      <label className="text-sm font-medium text-foreground">Assigned To</label>
                      <p className="mt-0.5 flex items-center gap-1 text-[12px] text-[var(--apple-tertiary-label)]">
                        <Info className="h-3 w-3 shrink-0" />
                        Optional. Tasks are assigned during sprint planning.
                      </p>
                      <div className="space-y-2 mt-1">
                        <Select
                          value=""
                          onValueChange={(value) => {
                            if (value === '__unassigned') {
                              setAssignedTo([])
                              return
                            }
                            if (!assignedTo.includes(value)) {
                              setAssignedTo(prev => [...prev, value])
                              setAssigneeQuery('')
                            }
                          }}
                          onOpenChange={(open) => { if (open) setAssigneeQuery(""); }}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder={loadingProjectMembers ? 'Loading members...' : 'Select a team member'} />
                          </SelectTrigger>
                          <SelectContent className="z-[10050] p-0">
                            <div className="p-2">
                              <div className="relative mb-2">
                                <Input
                                  value={assigneeQuery}
                                  onChange={e => setAssigneeQuery(e.target.value)}
                                  onKeyDown={(e) => e.stopPropagation()}
                                  placeholder={loadingProjectMembers ? 'Loading members...' : 'Type to search team members'}
                                  className="pr-8"
                                />
                                {assigneeQuery && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      setAssigneeQuery('')
                                    }}
                                    className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-1 rounded-sm p-0.5"
                                    aria-label="Clear search"
                                  >
                                    <X className="h-4 w-4" />
                                  </button>
                                )}
                              </div>
                              <div className="max-h-56 overflow-y-auto">
                                {loadingProjectMembers ? (
                                  <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                    <span>Loading members...</span>
                                  </div>
                                ) : projectMembers.length === 0 ? (
                                  <>

                                    <div className="px-2 py-1 text-sm text-muted-foreground">No team members found for this project</div>
                                  </>
                                ) : filteredProjectMembers.length > 0 ? (
                                  filteredProjectMembers.map(user => {
                                    const isSelected = assignedTo.includes(user._id);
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
                                    );
                                  })
                                ) : (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">No matching members</div>
                                )}
                              </div>
                            </div>
                          </SelectContent>
                        </Select>
                        {assignedTo.length > 0 && (
                          <div className="flex flex-wrap gap-2">
                            {assignedTo.map(userId => {
                              const user = projectMembers.find(u => u._id.toString() === userId.toString())
                              if (!user) return null
                              return (
                                <span
                                  key={userId}
                                  className="inline-flex items-center gap-1 text-xs bg-muted px-2 py-1 rounded"
                                >
                                  <span>{user.firstName} {user.lastName}</span>
                                  <button
                                    type="button"
                                    aria-label="Remove assignee"
                                    className="text-muted-foreground hover:text-foreground focus:outline-none"
                                    onClick={() => setAssignedTo(prev => prev.filter(id => id !== userId))}
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </div>

                    <div>
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <label className="text-sm font-medium text-foreground">Category *</label>
                        <PermissionGate permission={Permission.PROJECT_UPDATE} projectId={formData.project}>
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => setIsCategoryManagerOpen(true)}
                            disabled={!formData.project}
                            className="h-7 px-2 text-xs"
                          >
                            <Settings2 className="h-3.5 w-3.5" />
                            Manage
                          </Button>
                        </PermissionGate>
                      </div>
                      <Select
                        value={formData.category}
                        onValueChange={(value) => handleChange('category', value)}
                        disabled={loadingCategories || !formData.project}
                        onOpenChange={(open) => { if (open) setCategoryQuery('') }}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder={
                            !formData.project
                              ? 'Select a project first'
                              : loadingCategories
                                ? 'Loading categories...'
                                : 'Select a category'
                          } />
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
                              ) : filteredCategories.length === 0 ? (
                                <div className="px-2 py-1 text-sm text-muted-foreground">No categories found for this project</div>
                              ) : (
                                filteredCategories.map((category) => (
                                  <SelectItem key={category.key} value={category.key} title={category.title}>
                                    <div className="truncate max-w-xs" title={category.title}>
                                      {category.title}
                                    </div>
                                  </SelectItem>
                                ))
                              )}
                            </div>
                          </div>
                        </SelectContent>
                      </Select>
                      {!loadingCategories && categories.length === 0 && formData.project && (
                        <LoadDefaultCategoriesButton projectId={formData.project} onLoaded={setCategories} />
                      )}
                    </div>
                  </div>
                )}

                <div className="grid gap-6 md:grid-cols-2 items-start">
                  <div>
                    <label className="text-sm font-medium text-foreground">Type</label>
                    <Select value={formData.type} onValueChange={(value) => handleChange('type', value)}>
                      <SelectTrigger>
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

                  <div>
                    <label className="text-sm font-medium text-foreground">Due Date *</label>
                    <Input
                      type="date"
                      value={formData.dueDate}
                      min={today}
                      onChange={(e) => handleChange('dueDate', e.target.value)}
                    />
                  </div>
                </div>

                <div className="grid gap-6 md:grid-cols-2 items-start">
                  <div>
                    <label className="text-sm font-medium text-foreground">Priority</label>
                    <Select value={formData.priority} onValueChange={(value) => handleChange('priority', value)}>
                      <SelectTrigger>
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
                    <label className="text-sm font-medium text-foreground">Estimated Hours</label>
                    <Input
                      type="number"
                      value={formData.estimatedHours}
                      onChange={(e) => handleChange('estimatedHours', e.target.value)}
                      placeholder="Enter estimated hours"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-sm font-medium text-foreground">Billable</label>
                    <p className="text-xs text-muted-foreground">Defaults from project; you can override per task.</p>
                  </div>
                  <input
                    type="checkbox"
                    checked={formData.isBillable}
                    onChange={(e) => setFormData(prev => ({ ...prev, isBillable: e.target.checked }))}
                  />
                </div>
              </div>

              <div>
                <label className="text-sm font-medium text-foreground">Description</label>
                <RichTextEditor
                  value={formData.description}
                  onChange={(value) => handleChange('description', value)}
                  placeholder="Enter task description"
                  maxLength={10000}
                  showCharCount={true}
                />
                <p className="text-xs text-muted-foreground mt-1">
                  Maximum 10,000 characters.
                </p>
              </div>

              <div className="space-y-2">
                <label className="text-sm font-medium text-foreground">Attachments</label>
                <div className="flex items-center gap-2 flex-wrap">
                  <input
                    ref={attachmentInputRef}
                    type="file"
                    className="hidden"
                    onChange={handleAttachmentInputChange}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleAttachmentButtonClick}
                    disabled={isUploadingAttachment || !currentUser}
                  >
                    <Paperclip className="h-4 w-4 mr-2" />
                    {isUploadingAttachment ? 'Uploading...' : 'Add Attachment'}
                  </Button>
                  {!currentUser && (
                    <span className="text-xs text-muted-foreground">Loading user info...</span>
                  )}
                </div>
                {attachmentError && (
                  <p className="text-sm text-red-600">{attachmentError}</p>
                )}
                {attachments.length === 0 ? (
                  <p className="text-sm text-muted-foreground">No attachments added yet.</p>
                ) : (
                  <AttachmentList
                    attachments={attachmentListItems}
                    onDelete={handleAttachmentDelete}
                    canDelete={!loading}
                  />
                )}
              </div>

              <div>
                <label className="text-sm font-medium text-foreground">Labels</label>
                <div className="space-y-2">
                  <div className="flex space-x-2">
                    <Input
                      value={newLabel}
                      onChange={(e) => setNewLabel(e.target.value)}
                      placeholder="Enter label"
                      onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addLabel())}
                    />
                    <Button type="button" onClick={addLabel} size="sm" disabled={newLabel.trim() === ''}>
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                  {formData.labels.length > 0 && (
                    <div className="flex flex-wrap gap-2">
                      {formData.labels.map((label, index) => (
                        <div
                          key={index}
                          className="inline-flex items-center gap-1.5 bg-muted px-3 py-1.5 rounded-md text-sm"
                        >
                          <span>{label}</span>
                          <button
                            type="button"
                            aria-label="Remove label"
                            className="text-muted-foreground hover:text-foreground focus:outline-none transition-colors"
                            onClick={() => removeLabel(index)}
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Subtasks Section */}
              <div className="pt-6 mt-6 border-t border-muted">
                <SubtasksEditor
                  subtasks={subtasks}
                  onChange={setSubtasks}
                  projectMembers={projectMembers}
                  stories={stories}
                  onAssigneeAdded={(newUserId) => {
                    if (!assignedTo.includes(newUserId)) {
                      setAssignedTo(prev => [...prev, newUserId])
                    }
                  }}
                  disabled={loading}
                />
              </div>

              {/* Dependencies Section */}
              <div className="pt-6 mt-6 border-t border-muted">
                <TaskDependencies
                  projectId={formData.project}
                  taskStatus="backlog"
                  initialBlockedBy={draftBlockedBy}
                  initialBlocking={draftBlocking}
                  staged={true}
                  onChange={({ blockedBy, blocking }) => {
                    setDraftBlockedBy(blockedBy)
                    setDraftBlocking(blocking)
                  }}
                />
              </div>

              <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 justify-end pt-6 mt-8 border-t border-muted">
                <Button type="button" variant="outline" onClick={() => router.back()} className="w-full sm:w-auto">
                  Cancel
                </Button>
                <Button type="submit" disabled={loading || !isFormValid} className="w-full sm:w-auto">
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Creating...
                    </>
                  ) : (
                    <>
                      <Save className="h-4 w-4 mr-2" />
                      Create Task
                    </>
                  )}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
      <TaskCategoryManagerModal
        isOpen={isCategoryManagerOpen}
        onClose={() => setIsCategoryManagerOpen(false)}
        projectId={formData.project}
        onCategoriesUpdated={handleCategoriesUpdated}
      />
    </MainLayout>
  )
}

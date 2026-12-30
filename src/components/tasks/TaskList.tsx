'use client'

import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Badge } from '@/components/ui/Badge'
import { Input } from '@/components/ui/Input'
import { formatToTitleCase } from '@/lib/utils'
import { useDateTime } from '@/components/providers/DateTimeProvider'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useNotify } from '@/lib/notify'
import { usePermissions } from '@/lib/permissions/permission-context'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionGate } from '@/lib/permissions/permission-components'
import { 
  Search, 
  Filter, 
  MoreHorizontal, 
  Calendar, 
  Clock,
  CheckCircle,
  AlertTriangle,
  Pause,
  XCircle,
  Play,
  Target,
  User,
  Loader2,
  Plus,
  Settings2
} from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/DropdownMenu'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ConfirmationModal } from '@/components/ui/ConfirmationModal'
import EditTaskModal from './EditTaskModal'
import ViewTaskModal from './ViewTaskModal'
import CreateTaskModal from './CreateTaskModal'
import { GravatarAvatar } from '@/components/ui/GravatarAvatar'
import { CategoryBadge } from './TasksShared'
import TaskCategoryManagerModal from './TaskCategoryManagerModal'

interface Task {
  _id: string
  title: string
  description: string
  status: 'todo' | 'in_progress' | 'review' | 'testing' | 'done' | 'cancelled' | 'backlog'
  priority: 'low' | 'medium' | 'high' | 'critical'
  type: 'bug' | 'feature' | 'improvement' | 'task' | 'subtask'
  category?: string 
  project?: { _id: string; name: string } | string
  assignedTo?: Array<{
    user?: {
      _id: string
      firstName: string
      lastName: string
      email: string
    }
    firstName?: string
    lastName?: string
    email?: string
    _id?: string
  }>
  createdBy: {
    firstName: string
    lastName: string
    email: string
  }
  storyPoints?: number
  dueDate?: string
  estimatedHours?: number
  actualHours?: number
  labels: string[]
  createdAt: string
  updatedAt: string
}

interface TaskListProps {
  projectId: string
  onCreateTask: () => void
}

export default function TaskList({ projectId, onCreateTask }: TaskListProps) {
  const router = useRouter()
  const { formatDate } = useDateTime()
  const { success: notifySuccess, error: notifyError } = useNotify()
  const { hasPermission, permissions } = usePermissions()
  const isAdmin = typeof permissions?.userRole === 'string' && ['admin', 'super_admin', 'superadmin'].includes(permissions.userRole.toLowerCase())
  const canEditTask = hasPermission(Permission.TASK_UPDATE, projectId)
  const canDeleteTask = isAdmin
  const canChangeTaskStatus = hasPermission(Permission.TASK_CHANGE_STATUS, projectId)
  const canManageProject = hasPermission(Permission.PROJECT_UPDATE, projectId)
  const [tasks, setTasks] = useState<Task[]>([])
  const [loading, setLoading] = useState(true)
  const [isFetching, setIsFetching] = useState(false)
  const [isInitialLoad, setIsInitialLoad] = useState(true)
  const [searchQuery, setSearchQuery] = useState('')
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [priorityFilter, setPriorityFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [selectedTask, setSelectedTask] = useState<Task | null>(null)
  const [showEditModal, setShowEditModal] = useState(false)
  const [showViewModal, setShowViewModal] = useState(false)
  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [showCreateModal, setShowCreateModal] = useState(false)
  const [isCategoryManagerOpen, setIsCategoryManagerOpen] = useState(false)
  const [deleteLoading, setDeleteLoading] = useState(false)
  const [availableStatuses, setAvailableStatuses] = useState<string[]>(['todo', 'in_progress', 'review', 'testing', 'done', 'cancelled', 'backlog'])
  const [categoryMap, setCategoryMap] = useState<Record<string, string>>({})
  const [categoryFilter, setCategoryFilter] = useState('all')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const debounceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const fetchProjectStatuses = async (projId: string) => {
    if (projId === 'all') {
      // For "all", collect statuses from all projects
      try {
        const response = await fetch('/api/projects?all=true&minimal=true')
        const data = await response.json()
        
        if (data.success && Array.isArray(data.data)) {
          const statusSet = new Set<string>()
          data.data.forEach((project: any) => {
            if (project.settings?.kanbanStatuses) {
              project.settings.kanbanStatuses.forEach((col: any) => statusSet.add(col.key))
            }
          })
          if (statusSet.size > 0) {
            setAvailableStatuses(Array.from(statusSet))
          } else {
            setAvailableStatuses(['todo', 'in_progress', 'review', 'testing', 'done', 'cancelled', 'backlog'])
          }
        }
      } catch (err) {
        console.error('Failed to fetch project statuses:', err)
        setAvailableStatuses(['todo', 'in_progress', 'review', 'testing', 'done', 'cancelled', 'backlog'])
      }
    } else {
      // For specific project, fetch its statuses
      try {
        const response = await fetch(`/api/projects/${projId}`)
        const data = await response.json()
        
        if (data.success && data.data?.settings?.kanbanStatuses && data.data.settings.kanbanStatuses.length > 0) {
          const statuses = data.data.settings.kanbanStatuses.map((col: any) => col.key)
          setAvailableStatuses(statuses)
        } else {
          setAvailableStatuses(['todo', 'in_progress', 'review', 'testing', 'done', 'cancelled', 'backlog'])
        }
      } catch (err) {
        console.error('Failed to fetch project statuses:', err)
        setAvailableStatuses(['todo', 'in_progress', 'review', 'testing', 'done', 'cancelled', 'backlog'])
      }
    }
  }

  // Debounce search query - waits 500ms after user stops typing
  useEffect(() => {
    debounceTimeoutRef.current = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 500)

    return () => {
      if (debounceTimeoutRef.current) {
        clearTimeout(debounceTimeoutRef.current)
      }
    }
  }, [searchQuery])

  // Fetch statuses when project changes
  useEffect(() => {
    fetchProjectStatuses(projectId)
  }, [projectId])

  // Maintain focus on search input when results update
  useEffect(() => {
    if (!loading && !isFetching && searchQuery && document.activeElement !== searchInputRef.current) {
      searchInputRef.current?.focus()
    }
  }, [isFetching, searchQuery, loading])

  const fetchTasks = async () => {
    try {
      // Only show full loading on initial load
      if (isInitialLoad) {
        setLoading(true)
      } else {
        // For subsequent searches/filters, just indicate fetching without full UI reset
        setIsFetching(true)
      }
      
      // Handle "all" case by not passing project parameter
      const params = new URLSearchParams()
      params.set('page', currentPage.toString())
      params.set('limit', pageSize.toString())
      if (projectId !== 'all') params.set('project', projectId)
      if (debouncedSearchQuery) params.set('search', debouncedSearchQuery)
      if (statusFilter !== 'all') params.set('status', statusFilter)
      if (priorityFilter !== 'all') params.set('priority', priorityFilter)
      if (typeFilter !== 'all') params.set('type', typeFilter)
      if (categoryFilter !== 'all') params.set('category', categoryFilter)
      const url = `/api/tasks?${params.toString()}`
      const response = await fetch(url)
      const data = await response.json()

      if (data.success) {
        setTasks(data.data)
      } else {
        notifyError({ title: 'Error', message: data.error || 'Failed to fetch tasks' })
      }
    } catch (err) {
      notifyError({ title: 'Error', message: 'Failed to fetch tasks' })
    } finally {
      if (isInitialLoad) {
        setLoading(false)
        setIsInitialLoad(false)
      } else {
        setIsFetching(false)
      }
    }
  }

  const categoryOptions = useMemo(
    () =>
      Object.entries(categoryMap)
        .map(([key, title]) => ({ key, title }))
        .sort((a, b) => a.title.localeCompare(b.title)),
    [categoryMap]
  )

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'todo': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
      case 'in_progress': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-800'
      case 'review': return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200 hover:bg-yellow-200 dark:hover:bg-yellow-800'
      case 'backlog': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
      case 'testing': return 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 hover:bg-purple-200 dark:hover:bg-purple-800'
      case 'done': return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-200 dark:hover:bg-green-800'
      case 'cancelled': return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-200 dark:hover:bg-red-800'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
    }
  }

  const getStatusIcon = (status: string) => {
    switch (status) {
      case 'todo': return <Target className="h-4 w-4" />
      case 'in_progress': return <Play className="h-4 w-4" />
      case 'review': return <AlertTriangle className="h-4 w-4" />
      case 'backlog': return <Target className="h-4 w-4" />
      case 'testing': return <CheckCircle className="h-4 w-4" />
      case 'done': return <CheckCircle className="h-4 w-4" />
      case 'cancelled': return <XCircle className="h-4 w-4" />
      default: return <Target className="h-4 w-4" />
    }
  }

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'low': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
      case 'medium': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-800'
      case 'high': return 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200 hover:bg-orange-200 dark:hover:bg-orange-800'
      case 'critical': return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-200 dark:hover:bg-red-800'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
    }
  }

  const getTypeColor = (type: string) => {
    switch (type) {
      case 'bug': return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-200 dark:hover:bg-red-800'
      case 'feature': return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-200 dark:hover:bg-green-800'
      case 'improvement': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-800'
      case 'task': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
      case 'subtask': return 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 hover:bg-purple-200 dark:hover:bg-purple-800'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-200 dark:hover:bg-gray-800'
    }
  }

  const getCategoryTitle = useCallback((categoryKey?: string): string | null => {
    if (!categoryKey) return null
    if (categoryMap[categoryKey]) return categoryMap[categoryKey]
    const entry = Object.entries(categoryMap).find(
      ([k, v]) => k.toLowerCase() === categoryKey.toLowerCase() || v.toLowerCase() === categoryKey.toLowerCase()
    )
    if (entry) return entry[1]
    return categoryKey
  }, [categoryMap])

  const loadCategories = useCallback(async () => {
    if (!projectId || projectId === 'all') {
      setCategoryMap({})
      return
    }
    try {
      const res = await fetch(`/api/projects/${encodeURIComponent(projectId)}/task-categories`)
      const data = await res.json()
      if (res.ok && data.success && Array.isArray(data.data)) {
        const map: Record<string, string> = {}
        data.data.forEach((category: any) => { map[category.key] = category.title })
        setCategoryMap(map)
      }
    } catch {
      // fallback to raw category key
    }
  }, [projectId])

  useEffect(() => {
    void loadCategories()
  }, [loadCategories])

  useEffect(() => {
    const handleRefresh = () => {
      void loadCategories()
      void fetchTasks()
    }
    window.addEventListener('project-tasks-updated', handleRefresh)
    return () => {
      window.removeEventListener('project-tasks-updated', handleRefresh)
    }
  }, [loadCategories])

  // Tasks are already paginated and filtered from the server
  const paginatedTasks = tasks

  // Determine if we're on the last page (API returns fewer items than requested)
  const isLastPage = tasks.length < pageSize
  const totalPages = isLastPage && currentPage === 1 ? 1 : currentPage + (isLastPage ? 0 : 1)

  // Refetch when pagination or filters change
  useEffect(() => {
    fetchTasks()
  }, [currentPage, pageSize, debouncedSearchQuery, statusFilter, priorityFilter, typeFilter, categoryFilter])

  // Reset to first page when filters change
  useEffect(() => {
    setCurrentPage(1)
  }, [debouncedSearchQuery, statusFilter, priorityFilter, typeFilter, categoryFilter])

  const handleStatusChange = async (taskId: string, newStatus: string) => {
    // Check permission for status change
    if (!canChangeTaskStatus) {
      notifyError({ title: 'Error', message: 'You do not have permission to change task status' })
      return
    }

    // Prevent Team Members (users without PROJECT_UPDATE) from changing backlog task status
    const task = tasks.find(t => t._id === taskId)
    if (task?.status === 'backlog' && !canManageProject) {
      notifyError({ title: 'Error', message: 'Cannot change the status of a backlog task' })
      return
    }

    // Store previous state for potential revert
    const previousTask = tasks.find(t => t._id === taskId)
    const previousStatus = previousTask?.status

    // Optimistic update - update UI immediately
    setTasks(prevTasks =>
      prevTasks.map(task =>
        task._id === taskId ? { ...task, status: newStatus as any } : task
      )
    )

    try {
      const response = await fetch(`/api/tasks/${taskId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ status: newStatus })
      })

      const contentType = response.headers.get('content-type') || ''

      if (!response.ok) {
        // Check if response is JSON or HTML
        if (contentType.includes('application/json')) {
          try {
            const errorData = await response.json()
            throw new Error(errorData.error || `HTTP error! status: ${response.status}`)
          } catch (parseError) {
            throw new Error(`HTTP error! status: ${response.status}`)
          }
        } else {
          // For non-JSON responses (like HTML 404 pages), don't try to parse
          throw new Error(`HTTP error! status: ${response.status}. The API endpoint may not be available in this environment.`)
        }
      }

      if (!contentType.includes('application/json')) {
        throw new Error('Invalid response format. Expected JSON but received HTML. The API endpoint may not be properly deployed.')
      }

      const data = await response.json()

      if (data.success && data.data) {
        // Update with server response to ensure consistency
        setTasks(prevTasks =>
          prevTasks.map(task =>
            task._id === taskId ? { ...task, ...data.data, status: newStatus as any } : task
          )
        )
        notifySuccess({ title: 'Success', message: 'Task updated successfully' })
      } else if (data.success) {
        // If success but no data, just update status
        setTasks(prevTasks =>
          prevTasks.map(task =>
            task._id === taskId ? { ...task, status: newStatus as any } : task
          )
        )
        notifySuccess({ title: 'Success', message: 'Task updated successfully' })
      } else {
        // Revert on error
        if (previousStatus) {
          setTasks(prevTasks =>
            prevTasks.map(task =>
              task._id === taskId ? { ...task, status: previousStatus } : task
            )
          )
        }
        notifyError({ title: 'Error', message: data.error || 'Failed to update task status' })
      }
    } catch (error) {
      console.error('Failed to update task status:', error)
      // Revert on error
      if (previousStatus) {
        setTasks(prevTasks =>
          prevTasks.map(task =>
            task._id === taskId ? { ...task, status: previousStatus } : task
          )
        )
      }
      const errorMessage = error instanceof Error
        ? error.message
        : 'Failed to update task status. The API endpoint may not be available in this environment.'
      notifyError({ title: 'Error', message: errorMessage })
    }
  }

  const handleEditTask = (task: Task) => {
    setSelectedTask(task)
    setShowEditModal(true)
  }

  const handleViewTask = (task: Task) => {
    setSelectedTask(task)
    setShowViewModal(true)
  }

  const handleDeleteTask = (task: Task) => {
    setSelectedTask(task)
    setShowDeleteModal(true)
  }

  const confirmDeleteTask = async () => {
    if (!selectedTask) return

    setDeleteLoading(true)
    try {
      const response = await fetch(`/api/tasks/${selectedTask._id}`, {
        method: 'DELETE'
      })

      const data = await response.json()

      if (data.success) {
        setTasks(tasks.filter(task => task._id !== selectedTask._id))
        setShowDeleteModal(false)
        setSelectedTask(null)
        notifySuccess({ title: 'Success', message: 'Task deleted successfully' })
      }
    } catch (error) {
      console.error('Failed to delete task:', error)
    } finally {
      setDeleteLoading(false)
    }
  }

  const handleTaskUpdated = () => {
    fetchTasks()
    setShowEditModal(false)
    setSelectedTask(null)
  }

  const handleTaskCreated = () => {
    fetchTasks()
    setShowCreateModal(false)
  }

  const handleCreateTaskClick = () => {
    setShowCreateModal(true)
  }

  if (loading) {
    return (
      <div className="flex items-center justify-center h-64">
        <div className="text-center">
          <Loader2 className="h-8 w-8 animate-spin mx-auto mb-4 text-primary" />
          <p className="text-muted-foreground">Loading tasks...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
        <div className="flex-1 min-w-0">
          <h3 className="text-xl sm:text-2xl font-semibold text-foreground">Project Tasks</h3>
          <p className="text-sm sm:text-base text-muted-foreground mt-1">
            {paginatedTasks.length} task{paginatedTasks.length !== 1 ? 's' : ''} {!isLastPage ? '(showing current page)' : ''}
          </p>
        </div>
        {/* <Button onClick={handleCreateTaskClick} className="w-full sm:w-auto">
          <Plus className="h-4 w-4 mr-2" />
          Add Task
        </Button> */}
      </div>

      <div className="flex flex-col gap-3 sm:gap-5 space-y-4 sm:space-y-5 mb-12">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-gray-400" />
          <Input
            ref={searchInputRef}
            placeholder="Search tasks..."
            aria-label="Search tasks"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 w-full"
          />
        </div>
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4 flex-wrap">
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-40">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Status</SelectItem>
              {availableStatuses.map((status) => (
                <SelectItem key={status} value={status}>
                  {formatToTitleCase(status)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={priorityFilter} onValueChange={setPriorityFilter}>
            <SelectTrigger className="w-full sm:w-40">
              <SelectValue placeholder="Priority" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Priority</SelectItem>
              <SelectItem value="low">Low</SelectItem>
              <SelectItem value="medium">Medium</SelectItem>
              <SelectItem value="high">High</SelectItem>
              <SelectItem value="critical">Critical</SelectItem>
            </SelectContent>
          </Select>
          <Select value={typeFilter} onValueChange={setTypeFilter}>
            <SelectTrigger className="w-full sm:w-40">
              <SelectValue placeholder="Type" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Types</SelectItem>
              <SelectItem value="bug">Bug</SelectItem>
              <SelectItem value="feature">Feature</SelectItem>
              <SelectItem value="improvement">Improvement</SelectItem>
              <SelectItem value="task">Task</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Select
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              disabled={categoryOptions.length === 0}
            >
              <SelectTrigger className="w-full sm:w-40">
                <SelectValue placeholder="Category" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Categories</SelectItem>
                {categoryOptions.map((c) => (
                  <SelectItem key={c.key} value={c.key}>{c.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>

            <PermissionGate permission={Permission.PROJECT_UPDATE} projectId={projectId}>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsCategoryManagerOpen(true)}
                disabled={!projectId || projectId === 'all'}
                className="h-9 px-3 flex-shrink-0"
                aria-label="Manage categories"
                title={projectId === 'all' ? 'Select a project to manage categories' : 'Manage categories'}
              >
                <Settings2 className="h-4 w-4" />
              </Button>
            </PermissionGate>
          </div>
        </div>
      </div>

      <div className="space-y-8 mt-12">
        {paginatedTasks.map((task) => (
          <Card
            key={task._id}
            className="hover:shadow-md transition-shadow cursor-pointer "
            onClick={() => router.push(`/tasks/${task._id}`)}
          >
            <CardContent className="p-4">
              <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                <div className="flex-1 min-w-0 w-full">
                  <div className="flex items-center justify-between mb-2">
                    <TooltipProvider delayDuration={150}>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <h4 className="font-medium text-foreground text-sm sm:text-base truncate flex-1 min-w-0 mr-2">
                            {task.title}
                          </h4>
                        </TooltipTrigger>
                        <TooltipContent side="top" align="start" className="max-w-xs break-words">
                          {task.title}
                        </TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <Badge className={getStatusColor(task.status) + ' flex-shrink-0'}>
                        {getStatusIcon(task.status)}
                        <span className="ml-1">{formatToTitleCase(task.status)}</span>
                      </Badge>
                      <Badge className={getPriorityColor(task.priority) + ' flex-shrink-0'}>
                        {formatToTitleCase(task.priority)}
                      </Badge>
                      <Badge className={getTypeColor(task.type) + ' flex-shrink-0'}>
                        {formatToTitleCase(task.type)}
                      </Badge>
                      {task.category && (
                        <CategoryBadge
                          category={task.category}
                          title={getCategoryTitle(task.category)}
                          className="flex-shrink-0"
                        />
                      )}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 sm:gap-4 text-xs sm:text-sm text-muted-foreground">
                    {task.assignedTo && task.assignedTo.length > 0 ? (
                      <div className="flex items-center -space-x-1.5">
                        {task.assignedTo.slice(0, 3).map((assignee, idx) => {
                          const firstName = assignee?.user?.firstName || assignee?.firstName || '';
                          const lastName = assignee?.user?.lastName || assignee?.lastName || '';
                          const email = assignee?.user?.email || assignee?.email || '';
                          const avatar = (assignee?.user as any)?.avatar || (assignee as any)?.avatar;
                          const displayName = `${firstName} ${lastName}`.trim();

                          return (
                            <div key={assignee?.user?._id || assignee?._id || idx} title={`${displayName} (${email})`}>
                              <GravatarAvatar
                                user={{ avatar, firstName, lastName, email }}
                                size={24}
                                className="border-2 border-background"
                              />
                            </div>
                          );
                        })}
                        {task.assignedTo.length > 3 && (
                          <div className="flex items-center justify-center h-6 w-6 rounded-full bg-muted border-2 border-background text-[10px] font-medium text-muted-foreground">
                            +{task.assignedTo.length - 3}
                          </div>
                        )}
                      </div>
                    ) : null}
                    {task.dueDate && (
                      <div className="flex items-center space-x-1">
                        <Calendar className="h-3 w-3 sm:h-4 sm:w-4" />
                        <span>Due {formatDate(task.dueDate)}</span>
                      </div>
                    )}
                    {task.storyPoints && (
                      <div className="flex items-center space-x-1">
                        <Target className="h-3 w-3 sm:h-4 sm:w-4" />
                        <span>{task.storyPoints} points</span>
                      </div>
                    )}
                    {task.estimatedHours && (
                      <div className="flex items-center space-x-1">
                        <Clock className="h-3 w-3 sm:h-4 sm:w-4" />
                        <span>{task.estimatedHours}h estimated</span>
                      </div>
                    )}
                  </div>
                  {task.labels.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1 mt-2">
                      {task.labels.map((label, index) => (
                        <Badge key={index} variant="outline" className="text-xs flex-shrink-0">
                          {label}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
                <div className="flex items-center space-x-2 flex-shrink-0 w-full sm:w-auto" onClick={(e) => e.stopPropagation()}>
                  <Select
                    value={task.status}
                    onValueChange={(value) => handleStatusChange(task._id, value)}
                    disabled={!canChangeTaskStatus || (task.status === 'backlog' && !canManageProject)}
                  >
                    <SelectTrigger className="w-full sm:w-32" disabled={!canChangeTaskStatus || (task.status === 'backlog' && !canManageProject)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="todo">To Do</SelectItem>
                      <SelectItem value="in_progress">In Progress</SelectItem>
                      <SelectItem value="review">Review</SelectItem>
                      <SelectItem value="backlog">Backlog</SelectItem>
                      <SelectItem value="testing">Testing</SelectItem>
                      <SelectItem value="done">Done</SelectItem>
                      <SelectItem value="cancelled">Cancelled</SelectItem>
                    </SelectContent>
                  </Select>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="sm" className="flex-shrink-0" aria-label={`Actions for ${task.title}`}>
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <PermissionGate permission={Permission.TASK_UPDATE} projectId={projectId}>
                        <DropdownMenuItem onClick={() => handleEditTask(task)}>
                          Edit Task
                        </DropdownMenuItem>
                      </PermissionGate>
                      <DropdownMenuItem onClick={() => handleViewTask(task)}>
                        View Details
                      </DropdownMenuItem>
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          onClick={() => handleDeleteTask(task)}
                          disabled={!canDeleteTask}
                          className="text-destructive focus:text-destructive"
                        >
                          Delete Task
                        </DropdownMenuItem>
                      </>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </CardContent>
          </Card>
        ))}
      </div>

      {paginatedTasks.length === 0 && !loading && (
        <div className="text-center py-8">
          <Target className="h-12 w-12 mx-auto mb-4 text-muted-foreground" />
          <p className="text-muted-foreground">No tasks found</p>
          {hasPermission(Permission.TASK_CREATE, projectId) && (
            <Button onClick={handleCreateTaskClick} className="mt-4">
              <Plus className="h-4 w-4 mr-2" />
              Create First Task
            </Button>
          )}
        </div>
      )}

      {paginatedTasks.length > 0 && (
        <div className="mt-4 flex flex-col sm:flex-row items-center justify-between gap-4 pt-4 border-t">
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <span>Items per page:</span>
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(parseInt(e.target.value))
                setCurrentPage(1)
              }}
              className="px-2 py-1 border rounded text-sm bg-background"
            >
              <option value="5">5</option>
              <option value="10">10</option>
              <option value="20">20</option>
              <option value="50">50</option>
            </select>
            <span>
              Showing {(currentPage - 1) * pageSize + 1} to {Math.min(currentPage * pageSize, (currentPage - 1) * pageSize + paginatedTasks.length)} of ~{!isLastPage ? 'many' : (currentPage - 1) * pageSize + paginatedTasks.length}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button
              onClick={() => setCurrentPage(currentPage - 1)}
              disabled={currentPage === 1}
              variant="outline"
              size="sm"
            >
              Previous
            </Button>
            <span className="text-sm text-muted-foreground px-2">
              Page {currentPage} of {totalPages || 1}
            </span>
            <Button
              onClick={() => setCurrentPage(currentPage + 1)}
              disabled={currentPage >= totalPages}
              variant="outline"
              size="sm"
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Modals */}
      <CreateTaskModal
        isOpen={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        projectId={projectId}
        onTaskCreated={handleTaskCreated}
        onRefreshTasks={() => {
          loadCategories()
          fetchTasks()
        }}
      />

      <TaskCategoryManagerModal
        isOpen={isCategoryManagerOpen}
        onClose={() => setIsCategoryManagerOpen(false)}
        projectId={projectId === 'all' ? '' : projectId}
        onCategoriesUpdated={async () => {
          await loadCategories()
          fetchTasks()
        }}
      />

      {selectedTask && (
        <>
          <EditTaskModal
            isOpen={showEditModal}
            onClose={() => {
              setShowEditModal(false)
              setSelectedTask(null)
            }}
            task={selectedTask}
            onTaskUpdated={handleTaskUpdated}
            onRefreshTasks={() => {
              loadCategories()
              fetchTasks()
            }}
          />

          <ViewTaskModal
            isOpen={showViewModal}
            onClose={() => {
              setShowViewModal(false)
              setSelectedTask(null)
            }}
            task={selectedTask}
            canEdit={canEditTask}
            canDelete={canDeleteTask}
            onEdit={() => {
              setShowViewModal(false)
              setShowEditModal(true)
            }}
            onDelete={() => {
              setShowViewModal(false)
              setShowDeleteModal(true)
            }}
          />

          <ConfirmationModal
            isOpen={showDeleteModal}
            onClose={() => {
              setShowDeleteModal(false)
              setSelectedTask(null)
            }}
            onConfirm={confirmDeleteTask}
            title="Delete Task"
            description={`Are you sure you want to delete "${selectedTask.title}"? This action cannot be undone.`}
            confirmText="Delete"
            cancelText="Cancel"
            variant="destructive"
            isLoading={deleteLoading}
          />
        </>
      )}
    </div>
  )
}

'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useRouter, useSearchParams } from 'next/navigation'
import { MainLayout } from '@/components/layout/MainLayout'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Badge } from '@/components/ui/Badge'
import { formatToTitleCase } from '@/lib/utils'
import { useDateTime } from '@/components/providers/DateTimeProvider'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/DropdownMenu'
import { Checkbox } from '@/components/ui/Checkbox'
import { Label } from '@/components/ui/label'
import { ResponsiveDialog } from '@/components/ui/ResponsiveDialog'
import { ConfirmationModal } from '@/components/ui/ConfirmationModal'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { Calendar as DateRangeCalendar } from '@/components/ui/calendar'
import { cn } from '@/lib/utils'
import { useAuthContext } from '@/contexts/AuthContext'
import {
  Eye,
  Edit,
  Trash2,
  Plus,
  Search,
  MoreHorizontal,
  Calendar,
  Clock,
  CheckCircle,
  AlertTriangle,
  XCircle,
  Loader2,
  Target,
  BarChart3,
  List,
  Kanban,
  ArrowUp,
  ArrowDown,
  Star,
  RotateCcw,
  Layers,
  BookOpen,
  ListTodo,
  X,
  CheckSquare,
  Square
} from 'lucide-react'
import {
  StatusBadge, PriorityBadge, TypeBadge, CategoryBadge,
  PageHeader, TasksEmptyState,
  PaginationBar, MetaChip, InlineLoader, FullPageLoader,
  cardShell, TASK_STATUS_CONFIG
} from '@/components/tasks/TasksShared'
import { format } from 'date-fns'
import { DateRange } from 'react-day-picker'
import { useNotify } from '@/lib/notify'
import { usePermissions } from '@/lib/permissions/permission-hooks'
import { Permission } from '@/lib/permissions/permission-definitions'
import { PermissionGate } from '@/lib/permissions/permission-components'
import { validateAndCorrectDateRange, validateAndCorrectDateRangeStrings } from '@/lib/dateRangeValidation'
import { extractUserId } from '@/lib/auth/user-utils'
import { isLiveSprint } from '@/lib/standup/sprint-states'

interface UserSummary {
  _id: string
  firstName: string
  lastName: string
  email: string
  hourlyRate?: number
}

interface ProjectSummary {
  _id: string
  name: string
}

interface EpicSummary {
  _id: string
  title: string
}

interface BacklogItem {
  _id: string
  title: string
  displayId: string
  description: string
  type: 'epic' | 'story' | 'task'
  taskType?: string
  category?: string
  priority: string
  status: string
  project?: ProjectSummary | null
  assignedTo?: UserSummary[]
  createdBy: UserSummary
  storyPoints?: number
  dueDate?: string
  estimatedHours?: number
  labels: string[]
  sprint?: {
    _id: string
    name: string
    status?: string
  }
  epic?: {
    _id: string
    name?: string
    title?: string
  } | string
  createdAt: string
  updatedAt: string
}

interface SprintOption {
  _id: string
  name: string
  status: 'planning' | 'active' | 'completed' | 'cancelled' | string
  startDate?: string
  endDate?: string
  project?: {
    _id: string
    name: string
  } | null
}

const ALLOWED_BACKLOG_STATUSES: string[] = ['backlog', 'todo', 'inprogress', 'review', 'testing', 'done', 'cancelled']

const TASK_STATUS_VALUES = ['backlog', 'todo', 'in_progress', 'review', 'testing', 'done', 'cancelled'] as const
const EPIC_STORY_STATUSES: string[] = ['backlog', 'todo', 'inprogress', 'review', 'testing', 'done', 'cancelled']

function truncateText(value: string, maxLength = 20): string {
  if (!value) {
    return ''
  }

  if (value.length <= maxLength || maxLength < 3) {
    return value
  }

  return `${value.slice(0, maxLength - 1)}…`
}

// Module-level store: survives client-side navigation, resets on full page reload
const _backlogFilters = {
  searchQuery: '',
  typeFilter: 'all',
  categoryFilter: 'all',
  priorityFilter: 'all',
  statusFilter: 'all',
  sortBy: 'created',
  sortOrder: 'desc' as 'asc' | 'desc',
  projectFilterValue: 'all',
  assignedToFilter: 'all',
  assignedByFilter: 'all',
  createdByFilter: 'all',
  dateRangeFilter: undefined as DateRange | undefined,
  createdDateRange: { from: undefined, to: undefined } as { from: Date | undefined; to: Date | undefined },
}

export default function BacklogPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuthContext()

  const router = useRouter()
  const searchParams = useSearchParams()
  const [backlogItems, setBacklogItems] = useState<BacklogItem[]>([])
  const [loading, setLoading] = useState(true)
  const [searching, setSearching] = useState(false)
  const [isInitialLoad, setIsInitialLoad] = useState(true)
  const { success: notifySuccess, error: notifyError } = useNotify()
  const { formatDate } = useDateTime()
  const { hasPermission } = usePermissions()
  const canManageSprints = hasPermission(Permission.SPRINT_MANAGE)
  const canCreateTask = hasPermission(Permission.TASK_CREATE)
  // Permission functions for backlog items
  const canEditTask = useCallback((task: BacklogItem) => {
    return hasPermission(Permission.TASK_EDIT_ALL) || hasPermission(Permission.TASK_EDIT_ASSIGNED_PROJECTS) || task.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const canDeleteTask = useCallback((task: BacklogItem) => {
    return hasPermission(Permission.TASK_DELETE_ALL) || task.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const canEditStory = useCallback((story: BacklogItem) => {
    return hasPermission(Permission.STORY_UPDATE, story.project?._id) || story.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const canDeleteStory = useCallback((story: BacklogItem) => {
    return hasPermission(Permission.STORY_DELETE, story.project?._id) || story.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const canEditEpic = useCallback((epic: BacklogItem) => {
    return hasPermission(Permission.EPIC_EDIT) || epic.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const canDeleteEpic = useCallback((epic: BacklogItem) => {
    return hasPermission(Permission.EPIC_DELETE) || epic.createdBy?._id === user?.id
  }, [hasPermission, user?.id])

  const [deleteError, setDeleteError] = useState('')
  const [showDeleteConfirmModal, setShowDeleteConfirmModal] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [selectedForDelete, setSelectedForDelete] = useState<{ id: string; type: BacklogItem['type']; title: string } | null>(null)
  const [searchQuery, setSearchQuery] = useState(_backlogFilters.searchQuery)
  const [debouncedSearchQuery, setDebouncedSearchQuery] = useState(_backlogFilters.searchQuery)
  const searchInputRef = useRef<HTMLInputElement>(null)

  // Helper function to focus filter search inputs
  const focusSearchInput = (el: HTMLInputElement | null) => {
    if (!el || el.disabled) return

    const doFocus = () => {
      el.focus({ preventScroll: true })
      try {
        el.select?.()
      } catch {
        // ignore
      }
    }

    if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
      window.requestAnimationFrame(doFocus)
    } else {
      setTimeout(doFocus, 0)
    }
  }

  // Filter search input refs
  const projectFilterInputRef = useRef<HTMLInputElement | null>(null)
  const assignedToFilterInputRef = useRef<HTMLInputElement | null>(null)
  const assignedByFilterInputRef = useRef<HTMLInputElement | null>(null)
  const createdByFilterInputRef = useRef<HTMLInputElement | null>(null)

  const [typeFilter, setTypeFilter] = useState(_backlogFilters.typeFilter)
  const [categoryFilter, setCategoryFilter] = useState(_backlogFilters.categoryFilter)
  const [categoryFilterQuery, setCategoryFilterQuery] = useState('')
  const [projectCategories, setProjectCategories] = useState<Record<string, Array<{ key: string; title: string; order: number }>>>({})
  const [priorityFilter, setPriorityFilter] = useState(_backlogFilters.priorityFilter)
  const [statusFilter, setStatusFilter] = useState(_backlogFilters.statusFilter)
  const [sortBy, setSortBy] = useState(_backlogFilters.sortBy)
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>(_backlogFilters.sortOrder)
  const [selectMode, setSelectMode] = useState(false)
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([])
  const [selectedStoryIds, setSelectedStoryIds] = useState<string[]>([])
  const [taskIdsForSprint, setTaskIdsForSprint] = useState<string[]>([])
  const [storyIdsForSprint, setStoryIdsForSprint] = useState<string[]>([])
  const [tasksFromStories, setTasksFromStories] = useState<BacklogItem[]>([])
  const [loadingTasksFromStories, setLoadingTasksFromStories] = useState(false)
  const [showSprintModal, setShowSprintModal] = useState(false)
  const [sprints, setSprints] = useState<SprintOption[]>([])
  const [selectedSprintId, setSelectedSprintId] = useState('')
  const [sprintQuery, setSprintQuery] = useState('')
  const [sprintsLoading, setSprintsLoading] = useState(false)
  const [sprintsError, setSprintsError] = useState('')
  const [assigningSprint, setAssigningSprint] = useState(false)
  const [removingSprint, setRemovingSprint] = useState(false)
  const [sprintModalMode, setSprintModalMode] = useState<'assign' | 'manage'>('assign')
  const [currentSprintInfo, setCurrentSprintInfo] = useState<{ _id: string; name: string } | null>(null)
  const [sprintModalProjectId, setSprintModalProjectId] = useState<string | null>(null)
  const [statusChangeModalOpen, setStatusChangeModalOpen] = useState(false)
  const [statusChangeTaskId, setStatusChangeTaskId] = useState<string | null>(null)
  const [statusChangeValue, setStatusChangeValue] = useState<BacklogItem['status']>('backlog')
  const [statusChanging, setStatusChanging] = useState(false)
  const [statusChangeError, setStatusChangeError] = useState('')
  const [projectOptions, setProjectOptions] = useState<ProjectSummary[]>([])
  const [assignedToOptions, setAssignedToOptions] = useState<UserSummary[]>([])
  const [assignedByOptions, setAssignedByOptions] = useState<UserSummary[]>([])
  const [createdByOptions, setCreatedByOptions] = useState<UserSummary[]>([])
  const [epicMap, setEpicMap] = useState<Map<string, { _id: string; title: string }>>(new Map())
  const [projectFilterValue, setProjectFilterValue] = useState(_backlogFilters.projectFilterValue)
  const [assignedToFilter, setAssignedToFilter] = useState(_backlogFilters.assignedToFilter)
  const [assignedByFilter, setAssignedByFilter] = useState(_backlogFilters.assignedByFilter)
  const [createdByFilter, setCreatedByFilter] = useState(_backlogFilters.createdByFilter)
  const [createdByFilterQuery, setCreatedByFilterQuery] = useState('')
  const [createdDateRange, setCreatedDateRange] = useState<{ from: Date | undefined; to: Date | undefined }>(_backlogFilters.createdDateRange)
  const [dateRangeFilter, setDateRangeFilter] = useState<DateRange | undefined>(_backlogFilters.dateRangeFilter)
  const [projectFilterQuery, setProjectFilterQuery] = useState('')
  const [currentPage, setCurrentPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [totalCount, setTotalCount] = useState(0)
  const [assignedToFilterQuery, setAssignedToFilterQuery] = useState('')
  const [assignedByFilterQuery, setAssignedByFilterQuery] = useState('')
  const [selectedProjectDetails, setSelectedProjectDetails] = useState<any>(null)

  // Dynamic status options based on selected project and type filter
  const availableStatusOptions = useMemo(() => {
    // Priority 1: If a project is selected and has custom kanban statuses, use them
    if (selectedProjectDetails?.settings?.kanbanStatuses && selectedProjectDetails.settings.kanbanStatuses.length > 0) {
      return selectedProjectDetails.settings.kanbanStatuses
        .sort((a: any, b: any) => (a.order || 0) - (b.order || 0))
        .map((status: any) => status.key)
    }

    // Priority 2: Use default statuses based on type filter
    if (typeFilter === 'task') {
      return TASK_STATUS_VALUES
    } else {
      return EPIC_STORY_STATUSES
    }
  }, [typeFilter, selectedProjectDetails])

  const categoryOptions = useMemo(() => {
      if (projectFilterValue !== 'all') {
          const list = projectCategories[projectFilterValue]
          if (!Array.isArray(list)) return [] as Array<{ key: string; title: string }>
          return [...list]
              .sort((a, b) => (a.order || 0) - (b.order || 0))
              .map(c => ({ key: c.key, title: c.title }))
      }
      const merged = new Map<string, string>()
      Object.values(projectCategories).forEach(list => {
          list.forEach(c => {
              if (!merged.has(c.key)) merged.set(c.key, c.title)
          })
      })
      return Array.from(merged.entries())
          .map(([key, title]) => ({ key, title }))
          .sort((a, b) => a.title.localeCompare(b.title))
  }, [projectFilterValue, projectCategories])

  const filteredCategoryOptions = useMemo(() => {
      const q = categoryFilterQuery.trim().toLowerCase()
      if (!q) return categoryOptions
      return categoryOptions.filter(c => c.title.toLowerCase().includes(q))
  }, [categoryOptions, categoryFilterQuery])

  // Check if any filters are active
  const hasActiveFilters = searchQuery !== '' ||
    typeFilter !== 'all' ||
    categoryFilter !== 'all' ||
    priorityFilter !== 'all' ||
    statusFilter !== 'all' ||
    projectFilterValue !== 'all' ||
    assignedToFilter !== 'all' ||
    assignedByFilter !== 'all' ||
    createdByFilter !== 'all' ||
    dateRangeFilter !== undefined ||
    createdDateRange.from !== undefined ||
    createdDateRange.to !== undefined

  // Reset all filters
  const resetFilters = () => {
    setSearchQuery('')
    setDebouncedSearchQuery('')
    setTypeFilter('all')
    setCategoryFilter('all')
    setCategoryFilterQuery('')
    setPriorityFilter('all')
    setStatusFilter('all')
    setProjectFilterValue('all')
    setAssignedToFilter('all')
    setAssignedByFilter('all')
    setCreatedByFilter('all')
    setDateRangeFilter(undefined)
    setCreatedDateRange({ from: undefined, to: undefined })
    setProjectFilterQuery('')
    setAssignedToFilterQuery('')
    setAssignedByFilterQuery('')
    setCreatedByFilterQuery('')
  }


  // Sync filter state back to module-level store so it survives navigation
  useEffect(() => {
    _backlogFilters.searchQuery = searchQuery
    _backlogFilters.typeFilter = typeFilter
    _backlogFilters.categoryFilter = categoryFilter
    _backlogFilters.priorityFilter = priorityFilter
    _backlogFilters.statusFilter = statusFilter
    _backlogFilters.sortBy = sortBy
    _backlogFilters.sortOrder = sortOrder
    _backlogFilters.projectFilterValue = projectFilterValue
    _backlogFilters.assignedToFilter = assignedToFilter
    _backlogFilters.assignedByFilter = assignedByFilter
    _backlogFilters.createdByFilter = createdByFilter
    _backlogFilters.dateRangeFilter = dateRangeFilter
    _backlogFilters.createdDateRange = createdDateRange
  }, [searchQuery, typeFilter, priorityFilter, statusFilter, sortBy, sortOrder, projectFilterValue, assignedToFilter, assignedByFilter, createdByFilter, dateRangeFilter, createdDateRange])

  // Auth initialization - trigger data loading
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      setLoading(false)
      fetchBacklogItems()
    } else if (!authLoading && !isAuthenticated) {
      router.push('/login')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, isAuthenticated])

  // Reset status filter if current value is not valid for the new context
  useEffect(() => {
    if (statusFilter !== 'all' && !availableStatusOptions.includes(statusFilter as any)) {
      setStatusFilter('all')
    }
  }, [availableStatusOptions, statusFilter])

  useEffect(() => {
      if (categoryFilter === 'all') return
      if (!categoryOptions.some(c => c.key === categoryFilter)) {
          setCategoryFilter('all')
          setCategoryFilterQuery('')
      }
  }, [projectFilterValue, categoryOptions, categoryFilter])

  // Fetch project details when project filter changes
  useEffect(() => {
    const fetchProjectDetails = async () => {
      if (projectFilterValue === 'all' || !projectFilterValue) {
        setSelectedProjectDetails(null)
        return
      }

      try {
        const response = await fetch(`/api/projects/${projectFilterValue}`)
        if (response.ok) {
          const data = await response.json()
          if (data.success) {
            setSelectedProjectDetails(data.data)
          }
        }
      } catch (error) {
        console.error('Failed to fetch project details:', error)
        setSelectedProjectDetails(null)
      }
    }

    fetchProjectDetails()
  }, [projectFilterValue])

  // Debounce search query to avoid excessive API calls
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearchQuery(searchQuery)
    }, 300) // 300ms delay

    return () => clearTimeout(timer)
  }, [searchQuery])

  // Fetch when pagination or filters change (after initial load)
  useEffect(() => {
    if (!loading) {
      if (currentPage === 1) {
        fetchBacklogItems()
      } else {
        setCurrentPage(1)
      }
    }
  }, [debouncedSearchQuery, typeFilter, categoryFilter, priorityFilter, statusFilter, projectFilterValue, assignedToFilter, assignedByFilter, createdByFilter, dateRangeFilter, createdDateRange, sortBy, sortOrder])

  // Fetch when pagination changes
  useEffect(() => {
    if (!loading) {
      fetchBacklogItems()
    }
  }, [currentPage, pageSize])

  useEffect(() => {
    const successParam = searchParams?.get('success')
    if (successParam === 'story-created') {
      notifySuccess({ title: 'Success', message: 'User story created successfully.' })
    }
  }, [searchParams, notifySuccess])

  const fetchBacklogItems = async () => {
    try {
      // Only show full loading state on initial load
      if (isInitialLoad) {
        setLoading(true)
      } else {
        setSearching(true)
      }
      const params = new URLSearchParams()
      params.set('page', currentPage.toString())
      params.set('limit', pageSize.toString())

      // Add filters to API call - use debounced search query
      if (debouncedSearchQuery) params.set('search', debouncedSearchQuery)
      if (typeFilter !== 'all') params.set('type', typeFilter)
      if (categoryFilter !== 'all') params.set('category', categoryFilter)
      if (priorityFilter !== 'all') params.set('priority', priorityFilter)
      if (statusFilter !== 'all') params.set('status', statusFilter)
      if (projectFilterValue !== 'all') params.set('project', projectFilterValue)
      if (assignedToFilter !== 'all') params.set('assignedTo', assignedToFilter)
      if (assignedByFilter !== 'all') params.set('assignedBy', assignedByFilter)
      if (createdByFilter !== 'all') params.set('createdBy', createdByFilter)
      if (dateRangeFilter?.from) params.set('dueDateFrom', dateRangeFilter.from.toISOString())
      if (dateRangeFilter?.to) params.set('dueDateTo', dateRangeFilter.to.toISOString())
      if (createdDateRange.from) params.set('createdAtFrom', createdDateRange.from.toISOString())
      if (createdDateRange.to) params.set('createdAtTo', createdDateRange.to.toISOString())
      params.set('sortBy', sortBy)
      params.set('sortOrder', sortOrder)

      const response = await fetch(`/api/backlog?${params.toString()}`)
      const data = await response.json()

      if (data.success) {
        const rawItems = Array.isArray(data.data) ? data.data : []
        const normalized = rawItems.map((item: any) => ({
          ...item,
          labels: Array.isArray(item.labels) ? item.labels : []
        })) as BacklogItem[]
        setBacklogItems(normalized)
        setTotalCount(data.pagination?.total || normalized.length)

        const projectMap = new Map<string, ProjectSummary>()
        const assignedToMap = new Map<string, UserSummary>()
        const createdByMap = new Map<string, UserSummary>()
        const epicMap = new Map<string, EpicSummary>()

        // Collect unique epic IDs to fetch
        const epicIdsToFetch = new Set<string>()

        normalized.forEach((item) => {
          if (item.project?._id) {
            projectMap.set(item.project._id, {
              _id: item.project._id,
              name: item.project.name
            })
          }
          if (item.assignedTo && Array.isArray(item.assignedTo)) {
            item.assignedTo.forEach((user) => {
              if (user._id) {
                assignedToMap.set(user._id, {
                  _id: user._id,
                  firstName: user.firstName,
                  lastName: user.lastName,
                  email: user.email
                })
              }
            })
          }
          if (item.createdBy?._id) {
            createdByMap.set(item.createdBy._id, {
              _id: item.createdBy._id,
              firstName: item.createdBy.firstName,
              lastName: item.createdBy.lastName,
              email: item.createdBy.email
            })
          }
          // Collect epic IDs
          if (item.epic && typeof item.epic === 'string') {
            epicIdsToFetch.add(item.epic)
          }
        })

        // Fetch epic data if there are epics to fetch
        if (epicIdsToFetch.size > 0) {
          try {
            const epicIds = Array.from(epicIdsToFetch)
            const response = await fetch(`/api/epics?ids=${epicIds.join(',')}`)
            if (response.ok) {
              const epicData = await response.json()
              // Handle both array response (for general queries) and object response (for ID queries)
              if (Array.isArray(epicData)) {
                epicData.forEach((epic: any) => {
                  if (epic._id && epic.title) {
                    epicMap.set(epic._id, {
                      _id: epic._id,
                      title: epic.title
                    })
                  }
                })
              } else if (typeof epicData === 'object' && epicData !== null) {
                // Handle object response when fetching by IDs
                Object.values(epicData).forEach((epic: any) => {
                  if (epic._id && epic.title) {
                    epicMap.set(epic._id, {
                      _id: epic._id,
                      title: epic.title
                    })
                  }
                })
              }
            }
          } catch (error) {
            console.warn('Failed to fetch epic data:', error)
          }
        }

        // Fetch unique project team members for assignedTo filter
        const teamMembersMap = new Map<string, UserSummary>()
        try {
          const projectsResponse = await fetch('/api/projects?limit=1000')
          if (projectsResponse.ok) {
            const projectsData = await projectsResponse.json()
            if (projectsData.success && Array.isArray(projectsData.data)) {
              // Extract all projects from the API response (not just from filtered backlog items)
              const allProjectsMap = new Map<string, ProjectSummary>()
              projectsData.data.forEach((project: any) => {
                if (project._id && project.name) {
                  allProjectsMap.set(project._id, {
                    _id: project._id,
                    name: project.name
                  })
                }
                if (Array.isArray(project.teamMembers)) {
                  project.teamMembers.forEach((member: any) => {
                    const memberId = member.memberId?._id || member.memberId
                    const firstName = member.memberId?.firstName || member.firstName
                    const lastName = member.memberId?.lastName || member.lastName
                    const email = member.memberId?.email || member.email

                    if (memberId && firstName && lastName) {
                      teamMembersMap.set(memberId, {
                        _id: memberId,
                        firstName,
                        lastName,
                        email: email || ''
                      })
                    }
                  })
                }
              })
              // Use all projects from the API instead of just those in the current backlog results
              setProjectOptions(Array.from(allProjectsMap.values()).sort((a, b) => a.name.localeCompare(b.name)))
              const catMap: Record<string, Array<{ key: string; title: string; order: number }>> = {}
              projectsData.data.forEach((p: any) => {
                const cats = p.settings?.taskCategories
                if (Array.isArray(cats)) {
                  catMap[p._id] = cats
                }
              })
              setProjectCategories(catMap)
            }
          }
        } catch (error) {
          console.warn('Failed to fetch project team members:', error)
        }

        setAssignedToOptions(Array.from(teamMembersMap.values()).sort((a, b) =>
          `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)
        ))
        setAssignedByOptions(Array.from(createdByMap.values()).sort((a, b) =>
          `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)
        ))
        setCreatedByOptions(Array.from(createdByMap.values()).sort((a, b) =>
          `${a.firstName} ${a.lastName}`.localeCompare(`${b.firstName} ${b.lastName}`)
        ))
        setEpicMap(epicMap)
      } else {
        notifyError({ title: 'Error', message: data.error || 'Failed to fetch backlog items' })
      }
    } catch (err) {
      notifyError({ title: 'Error', message: 'Failed to fetch backlog items' })
    } finally {
      if (isInitialLoad) {
        setLoading(false)
        setIsInitialLoad(false)
      } else {
        setSearching(false)
      }
    }
  }

  const handleSelectModeToggle = () => {
    setSelectMode((prev) => {
      if (prev) {
        setSelectedTaskIds([])
      }
      return !prev
    })
  }

  // Project shared by whatever is currently selected in Select Mode (null if nothing selected yet)
  const getSelectedProjectId = useCallback(() => {
    const selectedItem = backlogItems.find(
      (item) =>
        (item.type === 'task' && selectedTaskIds.includes(item._id)) ||
        (item.type === 'story' && selectedStoryIds.includes(item._id))
    )
    return selectedItem?.project?._id ?? null
  }, [backlogItems, selectedTaskIds, selectedStoryIds])

  const setTaskSelected = (taskId: string, shouldSelect: boolean) => {
    // Prevent selecting tasks that are already in a sprint
    if (shouldSelect) {
      const task = backlogItems.find(item => item.type === 'task' && item._id === taskId)
      if (task && task.sprint) {
        return // Don't allow selection if task is already in a sprint
      }
      const selectedProjectId = getSelectedProjectId()
      if (selectedProjectId && task?.project?._id !== selectedProjectId) {
        notifyError({ title: 'Different Project', message: 'Select items from one project only.' })
        return
      }
    }
    setSelectedTaskIds((prev) => {
      if (shouldSelect) {
        if (prev.includes(taskId)) {
          return prev
        }
        return [...prev, taskId]
      }
      return prev.filter((id) => id !== taskId)
    })
  }

  const setStorySelected = (storyId: string, shouldSelect: boolean) => {
    // Prevent selecting stories that are already in a sprint
    if (shouldSelect) {
      const story = backlogItems.find(item => item.type === 'story' && item._id === storyId)
      if (story && story.sprint) {
        return // Don't allow selection if story is already in a sprint
      }
      const selectedProjectId = getSelectedProjectId()
      if (selectedProjectId && story?.project?._id !== selectedProjectId) {
        notifyError({ title: 'Different Project', message: 'Select items from one project only.' })
        return
      }
    }
    setSelectedStoryIds((prev) => {
      if (shouldSelect) {
        if (prev.includes(storyId)) {
          return prev
        }
        return [...prev, storyId]
      }
      return prev.filter((id) => id !== storyId)
    })
  }

  const clearSelection = () => {
    setSelectedTaskIds([])
    setSelectedStoryIds([])
  }

  const clearSprintSelection = () => {
    setSelectedSprintId('')
    setSprintQuery('')
    setSprintsError('')
  }

  const clearDateFilters = () => {
    setDateRangeFilter(undefined)
  }

  const handleCreatedDateChange = (type: 'from' | 'to', date: Date | undefined) => {
    setCreatedDateRange((prev) => {
      const updated = {
        ...prev,
        [type]: date
      }
      // Validate and auto-correct the date range for created date
      if (updated.from && updated.to) {
        const corrected = validateAndCorrectDateRange(updated.from, updated.to)
        return { from: corrected.from, to: corrected.to }
      }
      return updated
    })
  }

  const handleDueDateRangeChange = useCallback((range: DateRange | undefined) => {
    if (!range) {
      setDateRangeFilter(undefined)
      return
    }
    
    // Validate and auto-correct the date range
    const correctedRange = validateAndCorrectDateRange(range.from, range.to)
    setDateRangeFilter(correctedRange as DateRange | undefined)
  }, [])

  const resetSprintModalState = () => {
    clearSprintSelection()
    setTaskIdsForSprint([])
    setStoryIdsForSprint([])
    setTasksFromStories([])
    setSprintModalMode('assign')
    setCurrentSprintInfo(null)
    setSprintModalProjectId(null) // To ensure project context is reset when modal is closed
  }

  const handleCloseSprintModal = () => {
    if (assigningSprint || removingSprint) return
    setShowSprintModal(false)
    resetSprintModalState()
  }

  const fetchTasksForStories = async (storyIds: string[]) => {
    if (storyIds.length === 0) {
      setTasksFromStories([])
      return
    }

    setLoadingTasksFromStories(true)
    try {
      // Get story titles for display
      const storyMap = new Map<string, string>()

      for (const storyId of storyIds) {
        try {
          const storyResponse = await fetch(`/api/stories/${storyId}`)
          const storyData = await storyResponse.json()
          const storyTitle = storyData.success && storyData.data ? storyData.data.title : 'Unknown Story'
          storyMap.set(storyId, storyTitle)
        } catch (err) {
          console.error(`Failed to fetch story ${storyId}:`, err)
          storyMap.set(storyId, 'Unknown Story')
        }
      }

      // Filter tasks from backlogItems where task.story matches the selected story IDs
      // The story field in tasks can be either:
      // - A string (ID) - when not populated
      // - An object with _id property - when populated
      // - An object with _id as ObjectId - when populated from MongoDB
      const tasksFromStoriesList: BacklogItem[] = []

      backlogItems.forEach((item) => {
        if (item.type !== 'task') return

        // Check if this task belongs to any of the selected stories
        let taskStoryId: string | null = null

        // Access story field from the item (it may not be in the TypeScript interface but exists in runtime)
        const taskStory = (item as any).story

        // Handle different formats of story field
        if (taskStory) {
          if (typeof taskStory === 'string') {
            // Story is a string ID
            taskStoryId = taskStory
          } else if (typeof taskStory === 'object') {
            // Story is populated - could be { _id: string } or { _id: ObjectId }
            if (taskStory._id) {
              taskStoryId = typeof taskStory._id === 'string'
                ? taskStory._id
                : taskStory._id.toString()
            } else if (taskStory.toString) {
              // Might be a Mongoose ObjectId directly
              taskStoryId = taskStory.toString()
            }
          }
        }

        // Check if task's story ID matches any selected story ID
        // Normalize both IDs to strings for comparison
        if (taskStoryId) {
          const normalizedTaskStoryId = taskStoryId.toString()
          const matchesStory = storyIds.some(storyId => {
            const normalizedStoryId = storyId.toString()
            return normalizedTaskStoryId === normalizedStoryId
          })

          if (matchesStory) {
            // Find which story this task belongs to
            const matchedStoryId = storyIds.find(storyId =>
              storyId.toString() === normalizedTaskStoryId
            )
            const storyTitle = matchedStoryId ? storyMap.get(matchedStoryId) || 'Unknown Story' : 'Unknown Story'

            tasksFromStoriesList.push({
              ...item,
              // Store story info for display
              _sourceStoryId: normalizedTaskStoryId,
              _sourceStoryTitle: storyTitle
            } as any)
          }
        }
      })

      // Remove duplicates based on _id
      const uniqueTasks = Array.from(
        new Map(tasksFromStoriesList.map(task => [task._id, task])).values()
      )

      setTasksFromStories(uniqueTasks)
    } catch (error) {
      console.error('Failed to fetch tasks for stories:', error)
      setTasksFromStories([])
    } finally {
      setLoadingTasksFromStories(false)
    }
  }

  const handleOpenSprintModal = async (
    taskIds: string[],
    storyIds: string[] = [],
    options?: {
      mode?: 'assign' | 'manage'
      existingSprint?: { _id: string; name: string }
    }
  ) => {
    const mode = options?.mode ?? 'assign'
    const isManageMode = mode === 'manage'

    const sourceTaskIds = isManageMode
      ? taskIds
      : taskIds.filter((taskId) => {
        const task = backlogItems.find((item) => item.type === 'task' && item._id === taskId)
        return task && !task.sprint
      })

    const sourceStoryIds = isManageMode
      ? storyIds
      : storyIds.filter((storyId) => {
        const story = backlogItems.find((item) => item.type === 'story' && item._id === storyId)
        return story && !story.sprint
      })

    const uniqueTaskIds = Array.from(new Set(sourceTaskIds.filter(Boolean)))
    const uniqueStoryIds = Array.from(new Set(sourceStoryIds.filter(Boolean)))

    if (!isManageMode && uniqueTaskIds.length === 0 && uniqueStoryIds.length === 0) {
      if (taskIds.length > 0 || storyIds.length > 0) {
        setSprintsError('Selected items are already in a sprint and cannot be added to another sprint.')
      }
      return
    }

    if (isManageMode && uniqueTaskIds.length === 0 && uniqueStoryIds.length === 0) {
      setSprintsError('Unable to manage sprint because the selected items are not currently in a sprint.')
      return
    }

    // Extract project ID from the selected items
    let projectId: string | null = null
    if (uniqueTaskIds.length > 0) {
      const task = backlogItems.find((item) => item.type === 'task' && item._id === uniqueTaskIds[0])
      projectId = task?.project?._id ?? null
    } else if (uniqueStoryIds.length > 0) {
      const story = backlogItems.find((item) => item.type === 'story' && item._id === uniqueStoryIds[0])
      projectId = story?.project?._id ?? null
    }

    setTaskIdsForSprint(uniqueTaskIds)
    setStoryIdsForSprint(uniqueStoryIds)
    setSprintModalProjectId(projectId)  // Store the project ID
    clearSprintSelection()
    setSprintModalMode(mode)
    setCurrentSprintInfo(options?.existingSprint ?? null)
    if (isManageMode && options?.existingSprint?._id) {
      setSelectedSprintId(options.existingSprint._id)
    }

    // Fetch tasks for selected stories
    if (uniqueStoryIds.length > 0) {
      await fetchTasksForStories(uniqueStoryIds)
    } else {
      setTasksFromStories([])
    }

    setShowSprintModal(true)
  }

  const fetchAvailableSprints = useCallback(async (projectId?: string | null) => {
    setSprintsLoading(true)
    setSprintsError('')
    try {
      // If we have a project ID from the selected items, 
      // fetch sprints for that project to narrow down options. 
      // Otherwise, fetch all sprints.
      const url = projectId
        ? `/api/sprints?limit=200&project=${encodeURIComponent(projectId)}`
        : '/api/sprints?limit=200'

      const response = await fetch(url)
      const data = await response.json()

      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to load sprints')
      }

      const sprintList: SprintOption[] = Array.isArray(data.data)
        ? data.data
        : Array.isArray(data.sprints)
          ? data.sprints
          : []

      const filtered = sprintList.filter(
        (sprint) => sprint && isLiveSprint(sprint.status)
      )

      setSprints(filtered)
    } catch (fetchError) {
      console.error('Failed to load sprints:', fetchError)
      setSprintsError('Failed to load sprints. Please try again.')
      setSprints([])
    } finally {
      setSprintsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (showSprintModal) {
      fetchAvailableSprints(sprintModalProjectId)
    }
  }, [showSprintModal, sprintModalProjectId, fetchAvailableSprints])

  useEffect(() => {
    // Remove tasks and stories that are already in a sprint from selection
    setSelectedTaskIds((prev) => {
      const validIds = prev.filter((id) => {
        const item = backlogItems.find((item) => item._id === id && item.type === 'task')
        return item && !item.sprint // Only keep tasks that are not in a sprint
      })
      return validIds.length === prev.length ? prev : validIds
    })
    setSelectedStoryIds((prev) => {
      const validIds = prev.filter((id) => {
        const item = backlogItems.find((item) => item._id === id && item.type === 'story')
        return item && !item.sprint // Only keep stories that are not in a sprint
      })
      return validIds.length === prev.length ? prev : validIds
    })
  }, [backlogItems])

  useEffect(() => {
    if (projectFilterValue !== 'all' && !projectOptions.some((project) => project._id === projectFilterValue)) {
      setProjectFilterValue('all')
    }
    if (assignedToFilter !== 'all' && !assignedToOptions.some((member) => member._id === assignedToFilter)) {
      setAssignedToFilter('all')
    }
    if (assignedByFilter !== 'all' && !assignedByOptions.some((member) => member._id === assignedByFilter)) {
      setAssignedByFilter('all')
    }
  }, [projectOptions, assignedToOptions, assignedByOptions, projectFilterValue, assignedToFilter, assignedByFilter])

  const selectedTaskCount = selectedTaskIds.length
  const selectedStoryCount = selectedStoryIds.length

  // Get all tasks that will be added to sprint:
  // 1. Directly selected tasks (from backlogItems)
  // 2. Tasks from selected stories
  const allTasksForSprint = useMemo(() => {
    // Get directly selected tasks from backlogItems
    const directTasks = backlogItems
      .filter((item) => item.type === 'task' && taskIdsForSprint.includes(item._id))
      .map(task => ({
        ...task,
        _isDirectlySelected: true,
        _sourceStoryId: undefined,
        _sourceStoryTitle: undefined
      }))

    // Mark tasks from stories
    const tasksFromStoriesMarked = tasksFromStories.map(task => ({
      ...task,
      _isDirectlySelected: false
    }))

    // Combine all tasks
    const allTasks = [...directTasks, ...tasksFromStoriesMarked]

    // Remove duplicates based on _id, prioritizing directly selected tasks
    const taskMap = new Map<string, typeof directTasks[0] | typeof tasksFromStoriesMarked[0]>()

    // First add tasks from stories
    tasksFromStoriesMarked.forEach(task => {
      if (!taskMap.has(task._id)) {
        taskMap.set(task._id, task)
      }
    })

    // Then add directly selected tasks (they will overwrite if duplicate, which is correct)
    directTasks.forEach(task => {
      taskMap.set(task._id, task)
    })

    return Array.from(taskMap.values())
  }, [backlogItems, taskIdsForSprint, tasksFromStories])

  // Get selected stories for display
  const storiesForSprint = useMemo(
    () =>
      backlogItems.filter(
        (item) => item.type === 'story' && storyIdsForSprint.includes(item._id)
      ),
    [backlogItems, storyIdsForSprint]
  )

  const filteredSprints = useMemo(() => {
    const query = sprintQuery.trim().toLowerCase()
  
    // Determine which projects to filter by
    let projectIdsToFilter: string[] = []
    
    // Priority 1: Use the stored project from sprint modal context (for "More Actions" selections)
    if (sprintModalProjectId) {
      projectIdsToFilter = [sprintModalProjectId]
    } else {
      // Priority 2: Get projects from multi-select mode selections
      const selectedItems = backlogItems.filter(item =>
        (item.type === 'task' && selectedTaskIds.includes(item._id)) ||
        (item.type === 'story' && selectedStoryIds.includes(item._id))
      )
      projectIdsToFilter = selectedItems.map(item => item.project?._id).filter((id): id is string => Boolean(id))
    }
  
    // Filter sprints by selected items' projects
    let filtered = projectIdsToFilter.length > 0
      ? sprints.filter(sprint => projectIdsToFilter.includes(sprint.project?._id ?? ''))
      : sprints
  
    // Apply search filter
    if (query) {
      filtered = filtered.filter((sprint) => {
        const nameMatch = sprint.name.toLowerCase().includes(query)
        const projectMatch = sprint.project?.name?.toLowerCase().includes(query)
        return nameMatch || projectMatch
      })
    }
  
    return filtered.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [sprints, sprintQuery, selectedTaskIds, selectedStoryIds, sprintModalProjectId, backlogItems])

  const filteredProjectOptions = useMemo(() => {
    const query = projectFilterQuery.trim().toLowerCase()
    const list = !query ? projectOptions : projectOptions.filter((project) => project.name.toLowerCase().includes(query))
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [projectOptions, projectFilterQuery])

  const filteredAssignedToOptions = useMemo(() => {
    const query = assignedToFilterQuery.trim().toLowerCase()
    const list = !query
      ? assignedToOptions
      : assignedToOptions.filter((member) =>
          `${member.firstName} ${member.lastName}`.toLowerCase().includes(query) ||
          member.email.toLowerCase().includes(query)
        )
    return [...list].sort((a, b) => {
      const nameA = `${a.firstName || ''} ${a.lastName || ''}`.trim()
      const nameB = `${b.firstName || ''} ${b.lastName || ''}`.trim()
      return nameA.localeCompare(nameB, undefined, { sensitivity: 'base', numeric: true })
    })
  }, [assignedToOptions, assignedToFilterQuery])

  const filteredAssignedByOptions = useMemo(() => {
    const query = assignedByFilterQuery.trim().toLowerCase()
    if (!query) return assignedByOptions
    return assignedByOptions.filter((member) =>
      `${member.firstName} ${member.lastName}`.toLowerCase().includes(query) ||
      member.email.toLowerCase().includes(query)
    )
  }, [assignedByOptions, assignedByFilterQuery])

  const filteredCreatedByOptions = useMemo(() => {
    const query = createdByFilterQuery.trim().toLowerCase()
    if (!query) return createdByOptions
    return createdByOptions.filter((member) =>
      `${member.firstName} ${member.lastName}`.toLowerCase().includes(query) ||
      member.email.toLowerCase().includes(query)
    )
  }, [createdByOptions, createdByFilterQuery])

  const sprintModalTitle =
    sprintModalMode === 'manage'
      ? allTasksForSprint.length > 1
        ? `Manage Sprint for ${allTasksForSprint.length} Tasks`
        : 'Manage Sprint Assignment'
      : (() => {
        const hasStories = storiesForSprint.length > 0
        const hasTasks = taskIdsForSprint.length > 0
        const totalItems = storiesForSprint.length + taskIdsForSprint.length

        if (hasStories && hasTasks) {
          return `Add ${storiesForSprint.length} Story${storiesForSprint.length !== 1 ? 'ies' : ''} and ${taskIdsForSprint.length} Task${taskIdsForSprint.length !== 1 ? 's' : ''} to Sprint`
        } else if (hasStories) {
          return storiesForSprint.length > 1
            ? `Add ${storiesForSprint.length} Stories to Sprint`
            : 'Add Story to Sprint'
        } else {
          return taskIdsForSprint.length > 1
            ? `Add ${taskIdsForSprint.length} Tasks to Sprint`
            : 'Add Task to Sprint'
        }
      })()

  const sprintModalDescription =
    sprintModalMode === 'manage'
      ? 'Change the sprint or remove it from this task.'
      : storiesForSprint.length > 0
        ? `Select a sprint to add the selected ${storiesForSprint.length > 0 ? `${storiesForSprint.length} story${storiesForSprint.length !== 1 ? 'ies' : ''} and all their related tasks` : ''}${taskIdsForSprint.length > 0 ? `${storiesForSprint.length > 0 ? ', plus' : ''} ${taskIdsForSprint.length} task${taskIdsForSprint.length !== 1 ? 's' : ''}` : ''} to. Only planning and active sprints are available.`
        : 'Select a sprint to move the selected task(s) into. Only planning and active sprints are available.'

  const handleSprintAssignment = async () => {
    if (!selectedSprintId) {
      setSprintsError('Please select a sprint.')
      return
    }

    if (
      sprintModalMode === 'manage' &&
      currentSprintInfo &&
      selectedSprintId === currentSprintInfo._id
    ) {
      setSprintsError('Task is already assigned to this sprint. Choose a different sprint.')
      return
    }

    const sprint = sprints.find((item) => item._id === selectedSprintId)
    if (!sprint) {
      setSprintsError('Selected sprint is no longer available.')
      return
    }

    // Defense in depth: ensure every item being assigned belongs to the sprint's project
    const involvedProjectIds = new Set<string>()
    taskIdsForSprint.forEach((taskId) => {
      const task = backlogItems.find((item) => item.type === 'task' && item._id === taskId)
      if (task?.project?._id) involvedProjectIds.add(task.project._id)
    })
    storyIdsForSprint.forEach((storyId) => {
      const story = backlogItems.find((item) => item.type === 'story' && item._id === storyId)
      if (story?.project?._id) involvedProjectIds.add(story.project._id)
    })
    tasksFromStories.forEach((task) => {
      if (task.project?._id) involvedProjectIds.add(task.project._id)
    })
    if (involvedProjectIds.size > 1 || (sprint.project?._id && involvedProjectIds.size === 1 && !involvedProjectIds.has(sprint.project._id))) {
      setSprintsError('Selected items must all belong to the sprint\'s project.')
      return
    }

    setAssigningSprint(true)
    setSprintsError('')

    try {
      // Get all task IDs to add (directly selected + from stories)
      const allTaskIdsToAdd = [
        ...taskIdsForSprint,
        ...tasksFromStories.map(task => task._id)
      ]
      const uniqueTaskIds = Array.from(new Set(allTaskIdsToAdd))

      // First, add stories to sprint
      const storyResults = await Promise.all(
        storyIdsForSprint.map(async (storyId) => {
          const response = await fetch(`/api/stories/${storyId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              sprint: selectedSprintId,
              status: 'in_progress'  // Set story to in_progress when added to sprint
            })
          })

          let body: any = null
          try {
            body = await response.json()
          } catch {
            // Ignore JSON parse errors
          }

          return {
            storyId,
            ok: response.ok && body?.success,
            body
          }
        })
      )

      const failedStories = storyResults.filter((result) => !result.ok)
      if (failedStories.length > 0) {
        console.error('Failed to assign some stories to sprint:', failedStories)
        setSprintsError('Failed to add one or more stories to the sprint. Please try again.')
        return
      }

      // Then, add all tasks to sprint
      const taskResults = await Promise.all(
        uniqueTaskIds.map(async (taskId) => {
          const response = await fetch(`/api/tasks/${taskId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              sprint: selectedSprintId,
              status: 'todo'
            })
          })

          let body: any = null
          try {
            body = await response.json()
          } catch {
            // Ignore JSON parse errors (non-JSON response)
          }

          return {
            taskId,
            ok: response.ok && body?.success,
            body
          }
        })
      )

      const failedTasks = taskResults.filter((result) => !result.ok)
      if (failedTasks.length > 0) {
        console.error('Failed to assign some tasks to sprint:', failedTasks)
        setSprintsError('Failed to add one or more tasks to the sprint. Please try again.')
        return
      }

      // Update backlog items state: remove tasks that are now assigned to sprint
      setBacklogItems((prev) =>
        prev
          .filter((item) => !(item.type === 'task' && uniqueTaskIds.includes(item._id)))
          .map((item) => {
            // Update stories
            if (item.type === 'story' && storyIdsForSprint.includes(item._id)) {
              return {
                ...item,
                sprint: {
                  _id: sprint._id,
                  name: sprint.name,
                  status: sprint.status
                },
                status: 'in_progress'  // Match API update
              }
            }
            return item
          })
      )

      // Refresh backlog items from server to keep counts and pagination accurate
      fetchBacklogItems()

      // Build success message
      const parts: string[] = []
      if (storiesForSprint.length > 0) {
        parts.push(`${storiesForSprint.length} story${storiesForSprint.length !== 1 ? 'ies' : ''}`)
      }
      if (uniqueTaskIds.length > 0) {
        parts.push(`${uniqueTaskIds.length} task${uniqueTaskIds.length !== 1 ? 's' : ''}`)
      }
      const message = `${parts.join(' and ')} assigned to ${sprint.name} successfully.`

      notifySuccess({ title: 'Success', message: message })

      setShowSprintModal(false)
      resetSprintModalState()
      setSelectedTaskIds([])
      setSelectedStoryIds([])
      setSelectMode(false)
    } catch (error) {
      console.error('Failed to assign items to sprint:', error)
      setSprintsError('Failed to add items to sprint. Please try again.')
    } finally {
      setAssigningSprint(false)
    }
  }

  const handleRemoveFromSprint = async () => {
    if (!currentSprintInfo) {
      return
    }

    setRemovingSprint(true)
    setSprintsError('')

    try {
      // Remove stories from sprint
      const storyResults = await Promise.all(
        storyIdsForSprint.map(async (storyId) => {
          const response = await fetch(`/api/stories/${storyId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              sprint: null
            })
          })

          let body: any = null
          try {
            body = await response.json()
          } catch {
            // Ignore JSON parse errors
          }

          return {
            storyId,
            ok: response.ok && body?.success,
            body
          }
        })
      )

      const failedStories = storyResults.filter((result) => !result.ok)
      if (failedStories.length > 0) {
        console.error('Failed to remove sprint from some stories:', failedStories)
        setSprintsError('Failed to remove sprint from one or more stories. Please try again.')
        return
      }

      // Remove tasks from sprint
      const taskResults = await Promise.all(
        taskIdsForSprint.map(async (taskId) => {
          const response = await fetch(`/api/tasks/${taskId}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              sprint: null,
              status: 'backlog'
            })
          })

          let body: any = null
          try {
            body = await response.json()
          } catch {
            // Ignore JSON parse errors
          }

          return {
            taskId,
            ok: response.ok && body?.success,
            body
          }
        })
      )

      const failedTasks = taskResults.filter((result) => !result.ok)
      if (failedTasks.length > 0) {
        console.error('Failed to remove sprint from some tasks:', failedTasks)
        setSprintsError('Failed to remove sprint from one or more tasks. Please try again.')
        return
      }

      // Update backlog items state
      setBacklogItems((prev) =>
        prev.map((item) => {
          // Remove sprint from stories
          if (item.type === 'story' && storyIdsForSprint.includes(item._id)) {
            return {
              ...item,
              sprint: undefined
            }
          }
          // Remove sprint from tasks
          if (item.type === 'task' && taskIdsForSprint.includes(item._id)) {
            return {
              ...item,
              sprint: undefined,
              status: 'backlog',
              backlogStatus: 'backlog'
            }
          }
          return item
        })
      )

      // Build success message
      const parts: string[] = []
      if (storyIdsForSprint.length > 0) {
        parts.push(`${storyIdsForSprint.length} story${storyIdsForSprint.length !== 1 ? 'ies' : ''}`)
      }
      if (taskIdsForSprint.length > 0) {
        parts.push(`${taskIdsForSprint.length} task${taskIdsForSprint.length !== 1 ? 's' : ''}`)
      }
      const message = `${parts.join(' and ')} removed from sprint successfully.`

      notifySuccess({ title: 'Success', message: message })

      // Refresh backlog items from server to keep counts and list accurate
      fetchBacklogItems()

      setShowSprintModal(false)
      resetSprintModalState()
      setSelectedTaskIds([])
      setSelectedStoryIds([])
      setSelectMode(false)
    } catch (error) {
      console.error('Failed to remove items from sprint:', error)
      setSprintsError('Failed to remove sprint from the items. Please try again.')
    } finally {
      setRemovingSprint(false)
    }
  }

  const handleDeleteClick = (item: BacklogItem) => {
    setSelectedForDelete({ id: item._id, type: item.type, title: item.title })
    setShowDeleteConfirmModal(true)
  }

  const handleDeleteItem = async () => {
    if (!selectedForDelete) return
    setDeleting(true)
    setDeleteError('')
    try {
      let endpoint = ''
      if (selectedForDelete.type === 'task') endpoint = `/api/tasks/${selectedForDelete.id}`
      else if (selectedForDelete.type === 'story') endpoint = `/api/stories/${selectedForDelete.id}`
      else if (selectedForDelete.type === 'epic') endpoint = `/api/epics/${selectedForDelete.id}`

      const res = await fetch(endpoint, { method: 'DELETE' })
      const data = await res.json()
      if (res.ok && data.success) {
        setBacklogItems(prev => prev.filter(x => x._id !== selectedForDelete.id))
        notifySuccess({ title: 'Success', message: `${selectedForDelete.type.charAt(0).toUpperCase() + selectedForDelete.type.slice(1)} deleted successfully.` })
        setShowDeleteConfirmModal(false)
        setSelectedForDelete(null)
      } else {
        setDeleteError(data.error || 'Failed to delete item')
        setShowDeleteConfirmModal(false)
      }
    } catch (e) {
      setDeleteError('Failed to delete item')
      setShowDeleteConfirmModal(false)
    } finally {
      setDeleting(false)
    }
  }

  const openStatusChangeModal = (item: BacklogItem) => {
    if (item.type !== 'task') return
    setStatusChangeTaskId(item._id)
    setStatusChangeValue(item.status || 'backlog')
    setStatusChangeError('')
    setStatusChangeModalOpen(true)
  }

  const closeStatusChangeModal = () => {
    if (statusChanging) return
    setStatusChangeModalOpen(false)
    setStatusChangeTaskId(null)
    setStatusChangeError('')
  }

  const handleStatusChange = async () => {
    if (!statusChangeTaskId) return

    setStatusChanging(true)
    setStatusChangeError('')

    try {
      const response = await fetch(`/api/tasks/${statusChangeTaskId}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          status: statusChangeValue
        })
      })

      const data = await response.json().catch(() => ({}))

      if (!response.ok || !data.success) {
        throw new Error(data.error || 'Failed to update task status.')
      }

      setBacklogItems((prev) =>
        prev.map((item) =>
          item._id === statusChangeTaskId
            ? {
              ...item,
              status: statusChangeValue,
              sprint: statusChangeValue === 'sprint' ? item.sprint : statusChangeValue === 'backlog' ? undefined : item.sprint
            }
            : item
        )
      )

      notifySuccess({ title: 'Success', message: 'Task status updated successfully.' })
      closeStatusChangeModal()
    } catch (error) {
      console.error('Failed to change task status:', error)
      setStatusChangeError(error instanceof Error ? error.message : 'Failed to update task status.')
    } finally {
      setStatusChanging(false)
    }
  }

  const getTypeColor = (type: string) => {
    switch (type) {
      case 'epic': return 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 hover:bg-purple-100 dark:hover:bg-purple-900'
      case 'story': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900'
      case 'task': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
    }
  }

  const getPriorityColor = (priority: string) => {
    switch (priority) {
      case 'low': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
      case 'medium': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900'
      case 'high': return 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200 hover:bg-orange-100 dark:hover:bg-orange-900'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
    }
  }

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'backlog': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
      case 'todo': return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
      case 'sprint': return 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900'
      case 'in_progress': return 'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-200 hover:bg-yellow-100 dark:hover:bg-yellow-900'
      case 'review': return 'bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 hover:bg-purple-100 dark:hover:bg-purple-900'
      case 'testing': return 'bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200 hover:bg-orange-100 dark:hover:bg-orange-900'
      case 'completed': return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-100 dark:hover:bg-green-900'
      case 'done': return 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-100 dark:hover:bg-green-900'
      case 'cancelled': return 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200 hover:bg-red-100 dark:hover:bg-red-900'
      default: return 'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-900'
    }
  }

  // When assigning work to a sprint, temporarily narrow items to the sprint's project
  // Tasks assigned to sprints should not be displayed in the backlog module
  const displayedItems = useMemo(() => {
    let items = backlogItems.filter((item) => !(item.type === 'task' && item.sprint))
    if (selectedSprintId) {
      const selectedSprint = sprints.find((s) => s._id === selectedSprintId)
      if (selectedSprint?.project?._id) {
        items = items.filter((item) => item.project?._id === selectedSprint.project?._id)
      }
    }
    return items
  }, [backlogItems, selectedSprintId, sprints])

  const selectAll = () => {
    const newTaskIds: string[] = [...selectedTaskIds]
    const newStoryIds: string[] = [...selectedStoryIds]

    // Lock to a single project: whatever is already selected, or the first
    // selectable item on the page if nothing is selected yet.
    let lockedProjectId = getSelectedProjectId()
    let skippedOtherProject = false

    // displayedItems is already the current page only (from API pagination)
    displayedItems.forEach((item) => {
      if ((item.type === 'task' || item.type === 'story') && !item.sprint) {
        if (!lockedProjectId) {
          lockedProjectId = item.project?._id ?? null
        }
        if (lockedProjectId && item.project?._id !== lockedProjectId) {
          skippedOtherProject = true
          return
        }
        if (item.type === 'task' && !newTaskIds.includes(item._id)) {
          newTaskIds.push(item._id)
        } else if (item.type === 'story' && !newStoryIds.includes(item._id)) {
          newStoryIds.push(item._id)
        }
      }
    })

    setSelectedTaskIds(newTaskIds)
    setSelectedStoryIds(newStoryIds)

    if (skippedOtherProject) {
      notifyError({ title: 'Different Project', message: 'Other-project items were skipped.' })
    }
  }

  const deselectAll = () => {
    setSelectedTaskIds([])
    setSelectedStoryIds([])
  }

  // Check if all selectable items on the current page are selected
  const allSelectableItemsSelected = useMemo(() => {
    // displayedItems is already the current page only (from API pagination)
    const selectableItems = displayedItems.filter(
      (item) => (item.type === 'task' || item.type === 'story') && !item.sprint
    )
    if (selectableItems.length === 0) return false

    const selectableTasks = selectableItems.filter((item) => item.type === 'task')
    const selectableStories = selectableItems.filter((item) => item.type === 'story')

    const allTasksSelected = selectableTasks.every((task) => selectedTaskIds.includes(task._id))
    const allStoriesSelected = selectableStories.every((story) => selectedStoryIds.includes(story._id))

    return allTasksSelected && allStoriesSelected
  }, [displayedItems, selectedTaskIds, selectedStoryIds])

  const totalPages = Math.max(1, Math.ceil((totalCount || 0) / pageSize) || 1)
  const pageStartIndex = totalCount === 0 ? 0 : ((currentPage - 1) * pageSize) + 1
  const pageEndIndex = totalCount === 0 ? 0 : Math.min(currentPage * pageSize, totalCount)

  if (loading) {
    return (
      <MainLayout>
        <FullPageLoader label="Loading backlog..." />
      </MainLayout>
    )
  }

  return (
    <MainLayout>
      <div className="space-y-6 overflow-x-hidden animate-in fade-in-0 duration-300">

        {/* Page Header */}
        <PageHeader
          title="Product Backlog"
          subtitle="Manage your product backlog and sprint planning"
          icon={List}
          actions={
            <div className="flex flex-wrap items-center gap-2 w-full sm:contents">
              <PermissionGate permission={Permission.EPIC_CREATE}>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => router.push('/epics/create-epic')}
                  className="rounded-full h-9 border-[var(--apple-separator)] text-[13px] flex-1 sm:flex-none"
                >
                  <Plus className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                  New Epic
                </Button>
              </PermissionGate>
              <PermissionGate permission={Permission.STORY_CREATE}>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => router.push('/stories/create-story')}
                  className="rounded-full h-9 border-[var(--apple-separator)] text-[13px] flex-1 sm:flex-none"
                >
                  <Plus className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                  New Story
                </Button>
              </PermissionGate>
              {canCreateTask && (
                <Button
                  size="sm"
                  onClick={() => router.push('/tasks/create-new-task')}
                  className="rounded-full h-9 bg-[var(--apple-system-blue-solid)] text-white hover:opacity-90 text-[13px] w-full sm:w-auto"
                >
                  <Plus className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                  New Task
                </Button>
              )}
            </div>
          }
        />


        {/* ── Filter Toolbar ───────────────────────────────────────────────── */}
        <div className="rounded-[var(--apple-radius-lg)] bg-[var(--apple-quaternary-fill)] border border-[var(--apple-separator)] p-3 sm:p-4 space-y-2 sm:space-y-3">

        {/* Row 1: Search (50%) + Status (25%) + Priority (25%) — Desktop */}
        <div className="hidden sm:flex items-center gap-2">
            <div className="relative w-1/2">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--apple-tertiary-label)]" strokeWidth={1.5} />
                <input
                    ref={searchInputRef}
                    placeholder="Search backlog..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-9 h-10 rounded-full border border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[15px] placeholder:text-[var(--apple-tertiary-label)] focus:outline-none focus:border-[var(--apple-system-blue)] focus:ring-2 focus:ring-[var(--apple-system-blue)]/20 apple-transition text-[var(--apple-label)]"
                />
                {searchQuery && (
                    <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--apple-tertiary-label)] hover:text-[var(--apple-label)] apple-transition"
                        aria-label="Clear search"
                    >
                        <X className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                )}
            </div>

            <Select value={statusFilter} onValueChange={setStatusFilter}>
                <SelectTrigger className="w-1/4 h-10 rounded-full border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                    <SelectValue placeholder="Status" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">All Status</SelectItem>
                    {availableStatusOptions.map((status: string) => (
                      <SelectItem key={status} value={status}>
                        {formatToTitleCase(status.replace('_', ' '))}
                      </SelectItem>
                    ))}
                </SelectContent>
            </Select>

            <Select value={priorityFilter} onValueChange={setPriorityFilter}>
                <SelectTrigger className="w-1/4 h-10 rounded-full border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                    <SelectValue placeholder="Priority" />
                </SelectTrigger>
                <SelectContent>
                    <SelectItem value="all">All Priority</SelectItem>
                    <SelectItem value="low">Low</SelectItem>
                    <SelectItem value="medium">Medium</SelectItem>
                    <SelectItem value="high">High</SelectItem>
                </SelectContent>
            </Select>
        </div>

        {/* Row 1: Mobile layout (stack) */}
        <div className="flex sm:hidden flex-col gap-2">
            <div className="relative w-full">
                <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[var(--apple-tertiary-label)]" strokeWidth={1.5} />
                <input
                    placeholder="Search backlog..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-10 pr-9 h-10 rounded-full border border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[15px] placeholder:text-[var(--apple-tertiary-label)] focus:outline-none focus:border-[var(--apple-system-blue)] focus:ring-2 focus:ring-[var(--apple-system-blue)]/20 apple-transition text-[var(--apple-label)]"
                />
                {searchQuery && (
                    <button
                        type="button"
                        onClick={() => setSearchQuery('')}
                        className="absolute right-3 top-1/2 -translate-y-1/2 text-[var(--apple-tertiary-label)] hover:text-[var(--apple-label)] apple-transition"
                        aria-label="Clear search"
                    >
                        <X className="h-4 w-4" strokeWidth={1.5} />
                    </button>
                )}
            </div>
            <div className="flex gap-2">
                <Select value={statusFilter} onValueChange={setStatusFilter}>
                    <SelectTrigger className="w-1/2 h-10 rounded-full border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder="Status" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All Status</SelectItem>
                        {availableStatusOptions.map((status: string) => (
                          <SelectItem key={status} value={status}>
                            {formatToTitleCase(status.replace('_', ' '))}
                          </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
                <Select value={priorityFilter} onValueChange={setPriorityFilter}>
                    <SelectTrigger className="w-1/2 h-10 rounded-full border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder="Priority" />
                    </SelectTrigger>
                    <SelectContent>
                        <SelectItem value="all">All Priority</SelectItem>
                        <SelectItem value="low">Low</SelectItem>
                        <SelectItem value="medium">Medium</SelectItem>
                        <SelectItem value="high">High</SelectItem>
                    </SelectContent>
                </Select>
            </div>
        </div>

        {/* Row 2: Secondary Filters (Grid 20% each on Desktop, 2 cols on mobile) */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {/* 1. Projects */}
            <Select value={projectFilterValue} onValueChange={setProjectFilterValue} onOpenChange={(open) => {
              if (open) focusSearchInput(projectFilterInputRef.current)
            }}>
              <SelectTrigger className="h-9 rounded-full border-[var(--apple-separator)] bg-background text-[13px]">
                <SelectValue placeholder="All Projects" />
              </SelectTrigger>
              <SelectContent className="z-[10050] p-0">
                <div className="p-2">
                  <Input
                    ref={projectFilterInputRef}
                    value={projectFilterQuery}
                    onChange={(e) => {
                      e.stopPropagation()
                      setProjectFilterQuery(e.target.value)
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    placeholder="Search projects"
                    className="mb-2 h-8 text-[13px]"
                  />
                  <div className="max-h-56 overflow-y-auto">
                    <SelectItem value="all">All Projects</SelectItem>
                    {filteredProjectOptions.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-[var(--apple-tertiary-label)]">No matching projects</div>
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

            {/* 2. Types */}
            <Select value={typeFilter} onValueChange={setTypeFilter}>
                <SelectTrigger className="h-9 rounded-full border-[var(--apple-separator)] bg-background text-[13px]">
                  <SelectValue placeholder="All Types" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All Types</SelectItem>
                  <SelectItem value="epic">Epics</SelectItem>
                  <SelectItem value="story">Stories</SelectItem>
                  <SelectItem value="task">Tasks</SelectItem>
                </SelectContent>
            </Select>

            {/* Category */}
            <Select
              value={categoryFilter}
              onValueChange={setCategoryFilter}
              onOpenChange={(open) => { if (open) setCategoryFilterQuery('') }}
            >
              <SelectTrigger className="h-9 rounded-full border-[var(--apple-separator)] bg-background text-[13px]">
                <SelectValue placeholder="All Categories" />
              </SelectTrigger>
              <SelectContent className="z-[10050] p-0">
                <div className="p-2">
                  <Input
                    value={categoryFilterQuery}
                    onChange={(e) => setCategoryFilterQuery(e.target.value)}
                    onKeyDown={(e) => e.stopPropagation()}
                    placeholder="Search categories"
                    className="mb-2 h-8 text-[13px]"
                  />
                  <div className="max-h-56 overflow-y-auto">
                    <SelectItem value="all">All Categories</SelectItem>
                    {filteredCategoryOptions.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-[var(--apple-tertiary-label)]">No categories</div>
                    ) : (
                      filteredCategoryOptions.map((c) => (
                        <SelectItem key={c.key} value={c.key}>{c.title}</SelectItem>
                      ))
                    )}
                  </div>
                </div>
              </SelectContent>
            </Select>

            {/* 3. Assignees */}
            <Select value={assignedToFilter} onValueChange={(value) => { setAssignedToFilter(value); setAssignedToFilterQuery('') }} onOpenChange={(open) => {
              if (open) focusSearchInput(assignedToFilterInputRef.current)
            }}>
              <SelectTrigger className="h-9 rounded-full border-[var(--apple-separator)] bg-background text-[13px]">
                <SelectValue placeholder="All Assignees" />
              </SelectTrigger>
              <SelectContent className="z-[10050] p-0">
                <div className="p-2">
                  <Input
                    ref={assignedToFilterInputRef}
                    value={assignedToFilterQuery}
                    onChange={(e) => {
                      e.stopPropagation()
                      setAssignedToFilterQuery(e.target.value)
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    placeholder="Search assignees"
                    className="mb-2 h-8 text-[13px]"
                  />
                  <div className="max-h-56 overflow-y-auto">
                    <SelectItem value="all">All Assignees</SelectItem>
                    {filteredAssignedToOptions.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-[var(--apple-tertiary-label)]">No matching members</div>
                    ) : (
                      filteredAssignedToOptions.map((member) => (
                        <SelectItem key={member._id} value={member._id}>
                          {member.firstName} {member.lastName}
                        </SelectItem>
                      ))
                    )}
                  </div>
                </div>
              </SelectContent>
            </Select>

            {/* 4. Creators */}
            <Select value={createdByFilter} onValueChange={setCreatedByFilter} onOpenChange={(open) => {
              if (open) focusSearchInput(createdByFilterInputRef.current)
            }}>
              <SelectTrigger className="h-9 rounded-full border-[var(--apple-separator)] bg-background text-[13px]">
                <SelectValue placeholder="All Creators" />
              </SelectTrigger>
              <SelectContent className="z-[10050] p-0">
                <div className="p-2">
                  <Input
                    ref={createdByFilterInputRef}
                    value={createdByFilterQuery}
                    onChange={(e) => {
                      e.stopPropagation()
                      setCreatedByFilterQuery(e.target.value)
                    }}
                    onKeyDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                    placeholder="Search creators"
                    className="mb-2 h-8 text-[13px]"
                  />
                  <div className="max-h-56 overflow-y-auto">
                    <SelectItem value="all">All Creators</SelectItem>
                    {filteredCreatedByOptions.length === 0 ? (
                      <div className="px-2 py-1 text-xs text-[var(--apple-tertiary-label)]">No matching members</div>
                    ) : (
                      filteredCreatedByOptions.map((member) => (
                        <SelectItem key={member._id} value={member._id}>
                          {member.firstName} {member.lastName}
                        </SelectItem>
                      ))
                    )}
                  </div>
                </div>
              </SelectContent>
            </Select>

            {/* 5. Date Range (Combined in a flex container to fit within 1 grid column) */}
            <div className="flex items-center gap-1">
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className={cn(
                        "h-9 flex-1 px-2 rounded-full border-[var(--apple-separator)] bg-background text-[13px] justify-start",
                        !createdDateRange.from && "text-[var(--apple-tertiary-label)]"
                      )}
                    >
                      <Calendar className="mr-1.5 h-3.5 w-3.5 flex-shrink-0" strokeWidth={1.5} />
                      <span className="truncate">{createdDateRange.from ? format(createdDateRange.from, "MMM d") : "From"}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0 z-[10050]" align="end">
                    <DateRangeCalendar
                      mode="single"
                      selected={createdDateRange.from}
                      onSelect={(date) => handleCreatedDateChange('from', date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className={cn(
                        "h-9 flex-1 px-2 rounded-full border-[var(--apple-separator)] bg-background text-[13px] justify-start",
                        !createdDateRange.to && "text-[var(--apple-tertiary-label)]"
                      )}
                    >
                      <span className="truncate">{createdDateRange.to ? format(createdDateRange.to, "MMM d") : "To"}</span>
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0 z-[10050]" align="end">
                    <DateRangeCalendar
                      mode="single"
                      selected={createdDateRange.to}
                      onSelect={(date) => handleCreatedDateChange('to', date)}
                      initialFocus
                    />
                  </PopoverContent>
                </Popover>
            </div>
        </div>

        {/* Row 2.5: Additional Sorting options that didn't fit in 5 cols (Optional, keeping it flex wrap) */}
        <div className="flex flex-wrap items-center justify-end gap-2">
            <span className="text-[12px] text-[var(--apple-secondary-label)]">Sort by:</span>
            <Select value={sortBy} onValueChange={setSortBy}>
              <SelectTrigger className="h-8 w-32 rounded-full border-[var(--apple-separator)] bg-transparent text-[12px]">
                <SelectValue placeholder="Sort by" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="priority">Priority</SelectItem>
                <SelectItem value="title">Title</SelectItem>
                <SelectItem value="created">Created</SelectItem>
                <SelectItem value="dueDate">Due Date</SelectItem>
              </SelectContent>
            </Select>
            <TooltipProvider>
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setSortOrder(sortOrder === 'asc' ? 'desc' : 'asc')}
                    className="h-8 w-8 p-0 rounded-full border-[var(--apple-separator)] bg-transparent"
                    aria-label={sortOrder === 'asc' ? 'Sort descending' : 'Sort ascending'}
                  >
                    {sortOrder === 'asc' ? <ArrowUp className="h-3.5 w-3.5" strokeWidth={1.5} /> : <ArrowDown className="h-3.5 w-3.5" strokeWidth={1.5} />}
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  <p>{sortOrder === 'asc' ? 'Sort descending' : 'Sort ascending'}</p>
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
        </div>

        {/* Row 3: Active Filters & Clear */}
        {hasActiveFilters && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[var(--apple-separator)]">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[12px] font-medium text-[var(--apple-secondary-label)] uppercase tracking-wider mr-1">
                        Active Filters:
                    </span>
                    {searchQuery && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Search: {searchQuery}
                            <button onClick={() => setSearchQuery('')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {typeFilter !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Type: {formatToTitleCase(typeFilter)}
                            <button onClick={() => setTypeFilter('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {categoryFilter !== 'all' && (
                      <Badge variant="secondary" className="...">
                        Category: {categoryOptions.find(c => c.key === categoryFilter)?.title ?? categoryFilter}
                        <button onClick={() => { setCategoryFilter('all'); setCategoryFilterQuery('') }} className="hover:opacity-70 ml-1">
                          <X className="h-3 w-3" strokeWidth={1.5} />
                        </button>
                      </Badge>
                    )}
                    {statusFilter !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Status: {formatToTitleCase(statusFilter.replace('_', ' '))}
                            <button onClick={() => setStatusFilter('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {priorityFilter !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Priority: {formatToTitleCase(priorityFilter)}
                            <button onClick={() => setPriorityFilter('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {projectFilterValue !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Project: {projectOptions.find(p => p._id === projectFilterValue)?.name || 'Selected'}
                            <button onClick={() => setProjectFilterValue('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {assignedToFilter !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Assignee: {assignedToOptions.find(p => p._id === assignedToFilter)?.firstName || 'Selected'}
                            <button onClick={() => setAssignedToFilter('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {createdByFilter !== 'all' && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Creator: {createdByOptions.find(p => p._id === createdByFilter)?.firstName || 'Selected'}
                            <button onClick={() => setCreatedByFilter('all')} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                    {(createdDateRange.from || createdDateRange.to) && (
                        <Badge variant="secondary" className="bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border-0 text-[12px] font-medium px-2.5 py-0.5 rounded-full flex items-center gap-1">
                            Date: {createdDateRange.from ? format(createdDateRange.from, "MMM d") : ""} - {createdDateRange.to ? format(createdDateRange.to, "MMM d") : ""}
                            <button onClick={() => setCreatedDateRange({from: undefined, to: undefined})} className="hover:opacity-70 ml-1"><X className="h-3 w-3" strokeWidth={1.5} /></button>
                        </Badge>
                    )}
                </div>
                <Button
                    variant="ghost"
                    onClick={resetFilters}
                    className="h-8 px-3 text-[13px] text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-tertiary-fill)] rounded-full"
                >
                    Clear All
                </Button>
            </div>
        )}

        </div>

        {/* Select / Bulk Actions Row */}
        <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <Button
              variant={selectMode ? 'secondary' : 'outline'}
              size="sm"
              onClick={handleSelectModeToggle}
              disabled={!canManageSprints}
              title={!canManageSprints ? 'You do not have permission to manage sprints' : undefined}
              className={cn(
                'rounded-full h-9 text-[13px] border-[var(--apple-separator)] px-3.5 transition-colors',
                selectMode && 'bg-[var(--apple-secondary-fill)] text-[var(--apple-label)]'
              )}
            >
              {selectMode ? (
                <X className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
              ) : (
                <List className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
              )}
              {selectMode ? 'Cancel Selection' : 'Select Mode'}
            </Button>
            {selectMode && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={allSelectableItemsSelected ? deselectAll : selectAll}
                  className="rounded-full h-9 text-[13px] border-[var(--apple-separator)] bg-card text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)] px-3.5 transition-colors"
                >
                  {allSelectableItemsSelected ? (
                    <Square className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                  ) : (
                    <CheckSquare className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                  )}
                  {allSelectableItemsSelected ? 'Deselect All' : 'Select All'}
                </Button>
                {(selectedTaskCount > 0 || selectedStoryCount > 0) && (
                  <Button
                    size="sm"
                    onClick={() => handleOpenSprintModal(selectedTaskIds, selectedStoryIds)}
                    disabled={(selectedTaskCount === 0 && selectedStoryCount === 0) || assigningSprint}
                    className="rounded-full h-9 bg-[var(--apple-system-blue-solid)] text-white hover:opacity-90 text-[13px] px-3.5 transition-colors"
                  >
                    {assigningSprint ? (
                      <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                    ) : (
                      <Kanban className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                    )}
                    {assigningSprint ? 'Processing…' : 'Add to Sprint'}
                  </Button>
                )}
              </>
            )}
          </div>
          {selectMode && (
            <div className="sm:ml-auto flex items-center">
              {(() => {
                const parts: string[] = []
                if (selectedStoryCount > 0) {
                  parts.push(`${selectedStoryCount} story${selectedStoryCount !== 1 ? 'ies' : ''}`)
                }
                if (selectedTaskCount > 0) {
                  parts.push(`${selectedTaskCount} task${selectedTaskCount !== 1 ? 's' : ''}`)
                }
                const hasSelection = parts.length > 0
                return (
                  <span className={cn(
                    'text-[12px] font-medium px-2.5 py-1 rounded-full transition-colors',
                    hasSelection
                      ? 'bg-[var(--apple-system-blue)]/10 text-[var(--apple-system-blue)] border border-[var(--apple-system-blue)]/20'
                      : 'text-[var(--apple-secondary-label)]'
                  )}>
                    {hasSelection ? parts.join(' and ') + ' selected' : 'No items selected'}
                  </span>
                )
              })()}
            </div>
          )}
        </div>
        {selectMode && (
          <p className="text-[12px] text-[var(--apple-secondary-label)] mt-0.5">
            Select stories or tasks to add to a sprint. When a story is selected, all its related tasks will be automatically included.{' '}
            <span className="text-[var(--apple-system-orange)]">Items already in a sprint cannot be selected.</span>
          </p>
        )}

        {/* Backlog Items */}
        <div className="space-y-2">
          {searching && displayedItems.length === 0 ? (
            <InlineLoader label="Updating..." />
          ) : displayedItems.length === 0 ? (
            <TasksEmptyState
              icon={<ListTodo className="h-8 w-8" />}
              title="Backlog is empty"
              description={hasActiveFilters ? "No items match your current filters. Try adjusting or resetting them." : "Your backlog is clean. Create a new epic, story, or task to get started."}
              action={
                hasActiveFilters ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={resetFilters}
                    className="rounded-full border-[var(--apple-separator)] text-[13px]"
                  >
                    <RotateCcw className="h-3.5 w-3.5 mr-1.5" strokeWidth={1.5} />
                    Reset Filters
                  </Button>
                ) : undefined
              }
            />
          ) : (
          displayedItems.map((item) => {

            const isTask = item.type === 'task'
            const isStory = item.type === 'story'
            const isEpic = item.type === 'epic'
            const isTaskSelected = isTask && selectedTaskIds.includes(item._id)
            const isStorySelected = isStory && selectedStoryIds.includes(item._id)
            const isSelected = isTaskSelected || isStorySelected
            const isInSprint = !!(item.sprint && item.sprint._id)
            const showCheckbox = selectMode && (isTask || isStory)
            const canSelect = !isInSprint

            // Type icon
            const typeIconNode = isEpic
              ? <Layers className="h-5 w-5 flex-shrink-0 mt-0.5 text-violet-500 dark:text-violet-400" strokeWidth={1.5} />
              : isStory
                ? <BookOpen className="h-5 w-5 flex-shrink-0 mt-0.5 text-[var(--apple-system-blue)]" strokeWidth={1.5} />
                : <ListTodo className="h-5 w-5 flex-shrink-0 mt-0.5 text-[var(--apple-chart-to)]" strokeWidth={1.5} />

            // Epic label for stories
            const epicLabel = (() => {
              if (!item.epic) return null
              if (typeof item.epic === 'string') {
                const epicData = epicMap.get(item.epic)
                return epicData ? epicData.title : null
              }
              const epicObj = item.epic as { _id: string; name?: string; title?: string }
              return epicObj.title || epicObj.name || null
            })()

            return (
              <div
                key={item._id}
                className={cn(
                  'card-fade-in group flex items-start gap-4 p-4 rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-card mb-2',
                  'apple-transition hover:shadow-[0_4px_16px_rgba(0,0,0,0.08)] dark:hover:shadow-[0_4px_16px_rgba(0,0,0,0.32)] hover:-translate-y-px',
                  selectMode ? 'cursor-default' : 'cursor-pointer',
                  showCheckbox && isSelected && 'border-[var(--apple-system-blue)]/60 bg-[var(--apple-system-blue)]/5',
                  showCheckbox && !canSelect && 'opacity-60',
                  item.sprint && !isSelected && 'opacity-80'
                )}
                onClick={(e) => {
                  const target = e.target as HTMLElement
                  if (
                    target.closest('button') ||
                    target.closest('[role="checkbox"]') ||
                    target.closest('[role="menuitem"]') ||
                    target.closest('.dropdown-menu')
                  ) {
                    return
                  }
                  if (isTask) {
                    router.push(`/tasks/${item._id}`)
                  } else if (isStory) {
                    router.push(`/stories/${item._id}`)
                  } else if (isEpic) {
                    router.push(`/epics/${item._id}`)
                  }
                }}
              >
                {/* Checkbox */}
                {showCheckbox && (
                  <Checkbox
                    checked={isSelected}
                    disabled={!canSelect}
                    onCheckedChange={(checked) => {
                      if (!canSelect) return
                      if (isTask) {
                        setTaskSelected(item._id, Boolean(checked))
                      } else if (isStory) {
                        setStorySelected(item._id, Boolean(checked))
                      }
                    }}
                    onClick={(e) => e.stopPropagation()}
                    aria-label={canSelect ? `Select ${item.title}` : `${item.title} is already in a sprint`}
                    className="mt-1 flex-shrink-0"
                    title={!canSelect ? `This ${item.type} is already in a sprint and cannot be selected` : undefined}
                  />
                )}

                {/* Type icon */}
                {typeIconNode}

                {/* Content */}
                <div className="flex-1 min-w-0">
                  {/* Row 1: Title + displayId + sprint badge */}
                  <div className="flex items-center gap-2 mb-1.5 flex-wrap">
                    <span className="text-[15px] font-semibold text-[var(--apple-label)] truncate leading-snug">
                      {item.title}
                    </span>
                    {item.displayId && (
                      <span
                        className="text-[11px] font-apple-mono text-[var(--apple-tertiary-label)] bg-[var(--apple-quaternary-fill)] rounded px-1.5 py-0.5 flex-shrink-0"
                        title={`ID: ${item.displayId}`}
                      >
                        #{item.displayId}
                      </span>
                    )}
                    {item.sprint && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium px-2 py-0.5 rounded-full bg-emerald-50 dark:bg-emerald-950/30 text-emerald-600 dark:text-emerald-400 border border-emerald-200 dark:border-emerald-800 flex-shrink-0">
                        In Sprint: {truncateText(item.sprint.name, 22)}
                      </span>
                    )}
                  </div>

                  {/* Row 2: Type + Status + Priority badges */}
                  <div className="flex items-center gap-1.5 flex-wrap mb-2">
                    <TypeBadge type={isTask ? (item.taskType || 'task') : item.type} size="sm" />
                    <StatusBadge status={item.status} size="sm" />
                    <PriorityBadge priority={item.priority} size="sm" />
                    {isTask && item.category && (
                      <CategoryBadge
                        category={item.category}
                        title={
                          categoryOptions.find(c => c.key === item.category)?.title ?? item.category
                        }
                        size="sm"
                      />
                    )}
                  </div>

                  {/* Row 3: MetaChips */}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {item.project?.name ? (
                      <MetaChip icon={<Target className="h-3 w-3" strokeWidth={1.5} />} label={item.project.name} title={item.project.name} />
                    ) : (
                      <MetaChip icon={<Target className="h-3 w-3" strokeWidth={1.5} />} label="No project" className="italic" />
                    )}
                    {epicLabel && isStory && (
                      <MetaChip icon={<Layers className="h-3 w-3" strokeWidth={1.5} />} label={epicLabel} title={epicLabel} />
                    )}
                    {item.dueDate && (
                      <MetaChip icon={<Calendar className="h-3 w-3" strokeWidth={1.5} />} label={`Due ${formatDate(item.dueDate)}`} />
                    )}
                    {item.storyPoints ? (
                      <MetaChip icon={<BarChart3 className="h-3 w-3" strokeWidth={1.5} />} label={`${item.storyPoints} pts`} />
                    ) : null}
                    {item.estimatedHours ? (
                      <MetaChip icon={<Clock className="h-3 w-3" strokeWidth={1.5} />} label={`${item.estimatedHours}h`} />
                    ) : null}
                  </div>
                </div>

                {/* Right: Actions dropdown */}
                <div className="flex-shrink-0 sm:opacity-0 sm:group-hover:opacity-100 apple-transition">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-8 w-8 p-0 rounded-[var(--apple-radius-sm)] hover:bg-[var(--apple-quaternary-fill)]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <MoreHorizontal className="h-4 w-4" strokeWidth={1.5} />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className="min-w-[172px] py-2 rounded-[var(--apple-radius-md)] shadow-lg border border-[var(--apple-separator)] bg-background z-[10000]"
                    >
                      {/* View */}
                      {item.type === 'task' && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/tasks/${item._id}`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Eye className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>View Task</span>
                        </DropdownMenuItem>
                      )}
                      {item.type === 'story' && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/stories/${item._id}`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Eye className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>View Story</span>
                        </DropdownMenuItem>
                      )}
                      {item.type === 'epic' && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/epics/${item._id}`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Eye className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>View Epic</span>
                        </DropdownMenuItem>
                      )}

                      {/* Edit */}
                      {item.type === 'task' && canEditTask(item) && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/tasks/${item._id}/edit`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Edit className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Edit Task</span>
                        </DropdownMenuItem>
                      )}
                      {item.type === 'story' && canEditStory(item) && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/stories/${item._id}/edit`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Edit className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Edit Story</span>
                        </DropdownMenuItem>
                      )}
                      {item.type === 'epic' && canEditEpic(item) && (
                        <DropdownMenuItem
                          onClick={() => router.push(`/epics/${item._id}/edit`)}
                          className="flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer"
                        >
                          <Edit className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Edit Epic</span>
                        </DropdownMenuItem>
                      )}

                      {(item.type === 'task' || item.type === 'story') && !item.sprint && (
                        <DropdownMenuItem
                          onClick={() => {
                            if (item.type === 'task') {
                              handleOpenSprintModal([item._id], [], { mode: 'assign' })
                            } else if (item.type === 'story') {
                              handleOpenSprintModal([], [item._id], { mode: 'assign' })
                            }
                          }}
                          disabled={!canManageSprints}
                          className={cn(
                            'flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer',
                            !canManageSprints && 'opacity-50 cursor-not-allowed'
                          )}
                          title={!canManageSprints ? 'You do not have permission to manage sprints' : undefined}
                        >
                          <Kanban className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Add to Sprint</span>
                        </DropdownMenuItem>
                      )}
                      {(item.type === 'task' || item.type === 'story') && item.sprint && (
                        <DropdownMenuItem
                          onClick={() => {
                            if (item.type === 'task') {
                              handleOpenSprintModal([item._id], [], {
                                mode: 'manage',
                                existingSprint: { _id: item.sprint!._id, name: item.sprint!.name }
                              })
                            } else if (item.type === 'story') {
                              handleOpenSprintModal([], [item._id], {
                                mode: 'manage',
                                existingSprint: { _id: item.sprint!._id, name: item.sprint!.name }
                              })
                            }
                          }}
                          disabled={!canManageSprints}
                          className={cn(
                            'flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer',
                            !canManageSprints && 'opacity-50 cursor-not-allowed'
                          )}
                          title={!canManageSprints ? 'You do not have permission to manage sprints' : undefined}
                        >
                          <Kanban className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Manage Sprint</span>
                        </DropdownMenuItem>
                      )}

                      {item.type === 'task' && (
                        <DropdownMenuItem
                          onClick={() => {
                            if (!item.sprint) return
                            openStatusChangeModal(item)
                          }}
                          disabled={!item.sprint}
                          className={cn(
                            'flex items-center space-x-2 px-4 py-2 focus:bg-accent cursor-pointer',
                            !item.sprint && 'opacity-50 cursor-not-allowed'
                          )}
                          title={!item.sprint ? 'Assign the task to a sprint to change its status' : undefined}
                        >
                          <CheckCircle className="h-4 w-4 mr-2" strokeWidth={1.5} />
                          <span>Change Status</span>
                        </DropdownMenuItem>
                      )}

                      {/* Delete - only for Admin */}
                      {false && ((item.type === 'task' && canDeleteTask(item)) ||
                        (item.type === 'story' && canDeleteStory(item)) ||
                        (item.type === 'epic' && canDeleteEpic(item))) && (
                          <DropdownMenuItem
                            onClick={() => handleDeleteClick(item)}
                            className="flex items-center space-x-2 px-4 py-2 text-destructive focus:bg-destructive/10 focus:text-destructive cursor-pointer"
                          >
                            <Trash2 className="h-4 w-4 mr-2" strokeWidth={1.5} />
                            <span>
                              Delete {item.type.charAt(0).toUpperCase() + item.type.slice(1)}
                            </span>
                          </DropdownMenuItem>
                        )}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            )
          })
          )}
        </div>

        <ConfirmationModal
          isOpen={showDeleteConfirmModal}
          onClose={() => { setShowDeleteConfirmModal(false); setSelectedForDelete(null); }}
          onConfirm={handleDeleteItem}
          title={`Delete ${selectedForDelete?.type ? selectedForDelete.type.charAt(0).toUpperCase() + selectedForDelete.type.slice(1) : 'Item'}`}
          description={`Are you sure you want to delete "${selectedForDelete?.title}"? This action cannot be undone.`}
          confirmText={deleting ? 'Deleting...' : 'Delete'}
          cancelText="Cancel"
          variant="destructive"
        />

        <ResponsiveDialog
          open={showSprintModal}
          onOpenChange={(open) => {
            if (open) {
              setShowSprintModal(true)
              return
            }
            handleCloseSprintModal()
          }}
          title={sprintModalTitle}
          description={sprintModalDescription}
          footer={
            <div className="flex flex-col sm:flex-row sm:justify-end gap-2 w-full">
              {sprintModalMode === 'manage' && (
                <Button
                  variant="destructive"
                  onClick={handleRemoveFromSprint}
                  disabled={assigningSprint || removingSprint}
                >
                  {removingSprint ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Removing...
                    </>
                  ) : (
                    'Remove from Sprint'
                  )}
                </Button>
              )}
              <div className="flex flex-col sm:flex-row gap-2">
                <Button
                  variant="outline"
                  onClick={handleCloseSprintModal}
                  disabled={assigningSprint || removingSprint}
                >
                  Cancel
                </Button>
                <Button
                  onClick={handleSprintAssignment}
                  disabled={
                    assigningSprint ||
                    removingSprint ||
                    (taskIdsForSprint.length === 0 && storyIdsForSprint.length === 0) ||
                    !selectedSprintId ||
                    loadingTasksFromStories
                  }
                >
                  {assigningSprint ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      {sprintModalMode === 'manage' ? 'Updating...' : 'Adding...'}
                    </>
                  ) : (
                    <>
                      <Kanban className="h-4 w-4 mr-2" strokeWidth={1.5} />
                      {sprintModalMode === 'manage' ? 'Update Sprint' : 'Add to Sprint'}
                    </>
                  )}
                </Button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            {sprintsError && (
              <Alert variant="destructive">
                <AlertDescription>{sprintsError}</AlertDescription>
              </Alert>
            )}

            {currentSprintInfo && (
              <div className="rounded-md border border-border bg-muted/50 p-3 text-sm text-muted-foreground">
                <span className="font-medium text-foreground">{formatToTitleCase('Current Sprint')}:</span>{' '}
                <Badge variant="outline" className="ml-1 hover:bg-transparent dark:hover:bg-transparent" title={formatToTitleCase(currentSprintInfo.name)}>
                  {truncateText(formatToTitleCase(currentSprintInfo.name), 24)}
                </Badge>
              </div>
            )}

            <div>
              <Label className="text-sm font-medium text-foreground">
                Sprint <span className="text-destructive">*</span>
              </Label>
              <Select
                value={selectedSprintId}
                onValueChange={(value) => setSelectedSprintId(value)}
                disabled={sprintsLoading || sprints.length === 0}
              >
                <SelectTrigger className="mt-1 w-full text-left items-start min-h-[4.75rem] py-3">
                  <SelectValue
                    placeholder={
                      sprintsLoading
                        ? 'Loading sprints...'
                        : sprintModalMode === 'manage'
                          ? 'Select new sprint'
                          : 'Select sprint'
                    }
                  />
                </SelectTrigger>
                <SelectContent className="z-[10050] p-0 max-w-[26rem]">
                  <div className="p-2 space-y-2">
                    <Input
                      value={sprintQuery}
                      onChange={(e) => setSprintQuery(e.target.value)}
                      placeholder="Search sprints"
                      className="h-9"
                    />
                    <div className="max-h-56 overflow-y-auto">
                      {sprintsLoading ? (
                        <div className="flex items-center space-x-2 text-sm text-muted-foreground p-2">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>Loading sprints...</span>
                        </div>
                      ) : filteredSprints.length === 0 ? (
                        <div className="px-2 py-1 text-sm text-muted-foreground">
                          {sprints.length === 0
                            ? 'No planning or active sprints available.'
                            : 'No sprints match your search.'}
                        </div>
                      ) : (
                        filteredSprints.map((sprint) => (
                          <SelectItem key={sprint._id} value={sprint._id} className="leading-normal">
                            <div className="flex flex-col space-y-1 max-w-full">
                              <span className="font-medium break-words" title={sprint.name}>
                                {truncateText(sprint.name, 48)}
                              </span>
                              {sprint.project?.name && (
                                <span className="text-xs text-muted-foreground break-words" title={sprint.project.name}>
                                  Project: {truncateText(sprint.project.name, 48)}
                                </span>
                              )}
                              {(sprint.startDate || sprint.endDate) && (
                                <div className="text-xs text-muted-foreground flex flex-wrap gap-x-1">
                                  <span>
                                    {sprint.startDate
                                      ? formatDate(sprint.startDate)
                                      : 'TBD'}
                                  </span>
                                  <span>-</span>
                                  <span>
                                    {sprint.endDate
                                      ? formatDate(sprint.endDate)
                                      : 'TBD'}
                                  </span>
                                </div>
                              )}
                            </div>
                          </SelectItem>
                        ))
                      )}
                    </div>
                  </div>
                </SelectContent>
              </Select>
            </div>

            {loadingTasksFromStories && (
              <div className="flex items-center space-x-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                <span>Loading tasks from selected stories...</span>
              </div>
            )}

            {storiesForSprint.length > 0 && (
              <div>
                <Label className="text-sm font-medium text-foreground">
                  Selected Stories ({storiesForSprint.length})
                </Label>
                <p className="mt-1 mb-2 text-xs text-muted-foreground">
                  All tasks related to these stories will be added to the sprint.
                </p>
                <ul className="mt-2 space-y-2 max-h-32 overflow-y-auto">
                  {storiesForSprint.map((story) => (
                    <li
                      key={story._id}
                      className="flex items-center justify-between gap-2 text-sm p-2 rounded-md bg-blue-50 dark:bg-blue-950/20 border border-blue-200 dark:border-blue-800"
                    >
                      <div className="flex items-center gap-2 flex-1 min-w-0">
                        <Badge className="bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900 flex-shrink-0">
                          {formatToTitleCase('Story')}
                        </Badge>
                        <span className="truncate font-medium">{story.title}</span>
                      </div>
                      <Badge variant="outline" className="flex-shrink-0 hover:bg-transparent dark:hover:bg-transparent">
                        {formatToTitleCase(story.priority)}
                      </Badge>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div>
              <Label className="text-sm font-medium text-foreground">
                Tasks to Add ({allTasksForSprint.length})
                {storiesForSprint.length > 0 && (
                  <span className="text-xs text-muted-foreground ml-2">
                    ({taskIdsForSprint.length} directly selected + {tasksFromStories.length} from stories)
                  </span>
                )}
              </Label>
              {allTasksForSprint.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground">
                  {storiesForSprint.length > 0
                    ? 'No tasks found for the selected stories.'
                    : 'Choose one or more tasks or stories from the backlog to add them to a sprint.'}
                </p>
              ) : (
                <ul className="mt-2 space-y-2 max-h-48 overflow-y-auto">
                  {allTasksForSprint.map((task) => {
                    const isFromStory = !!(task as any)._sourceStoryId
                    const isDirectlySelected = (task as any)._isDirectlySelected === true
                    const sourceStoryTitle = (task as any)._sourceStoryTitle

                    return (
                      <li
                        key={task._id}
                        className={`flex flex-col gap-2 text-sm p-2 rounded-md ${isFromStory
                          ? 'bg-muted/50 border border-border'
                          : 'bg-background border border-border/50'
                          }`}
                      >
                        <div className="flex items-center justify-between gap-2 flex-1 min-w-0">
                          <div className="flex items-center gap-2 flex-1 min-w-0">
                            {isFromStory && sourceStoryTitle && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-900">
                                {formatToTitleCase('From')}: {truncateText(formatToTitleCase(sourceStoryTitle), 20)}
                              </Badge>
                            )}
                            {isDirectlySelected && !isFromStory && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200 hover:bg-green-100 dark:hover:bg-green-900">
                                {formatToTitleCase('Directly Selected')}
                              </Badge>
                            )}
                            {isDirectlySelected && isFromStory && (
                              <Badge variant="outline" className="text-xs flex-shrink-0 bg-purple-100 text-purple-800 dark:bg-purple-900 dark:text-purple-200 hover:bg-purple-100 dark:hover:bg-purple-900">
                                {formatToTitleCase('Direct + Story')}
                              </Badge>
                            )}
                            <span className="truncate font-medium">{task.title}</span>
                          </div>
                          <Badge variant="outline" className="flex-shrink-0 hover:bg-transparent dark:hover:bg-transparent">
                            {formatToTitleCase(task.priority)}
                          </Badge>
                        </div>
                        {isFromStory && sourceStoryTitle && (
                          <div className="text-xs text-muted-foreground pl-0.5">
                            {formatToTitleCase('Story')}: <span className="font-medium">{formatToTitleCase(sourceStoryTitle)}</span>
                          </div>
                        )}
                      </li>
                    )
                  })}
                </ul>
              )}
            </div>
          </div>
        </ResponsiveDialog>

        <ResponsiveDialog
          open={statusChangeModalOpen}
          onOpenChange={(open) => {
            if (open) {
              setStatusChangeModalOpen(true)
              return
            }
            closeStatusChangeModal()
          }}
          title="Change Task Status"
          description="Select a new status for this task."
          footer={
            <div className="flex flex-col sm:flex-row sm:justify-end gap-2 w-full">
              <Button
                variant="outline"
                onClick={closeStatusChangeModal}
                disabled={statusChanging}
                className="w-full sm:w-auto"
              >
                Cancel
              </Button>
              <Button
                onClick={handleStatusChange}
                disabled={statusChanging || !statusChangeTaskId}
                className="w-full sm:w-auto"
              >
                {statusChanging ? (
                  <>
                    <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                    Updating...
                  </>
                ) : (
                  <>
                    <CheckCircle className="h-4 w-4 mr-2" strokeWidth={1.5} />
                    Update Status
                  </>
                )}
              </Button>
            </div>
          }
        >
          <div className="space-y-4">
            {statusChangeError && (
              <Alert variant="destructive">
                <AlertDescription>{statusChangeError}</AlertDescription>
              </Alert>
            )}
            <div className="space-y-2">
              <Label className="text-sm font-medium text-foreground">Status</Label>
              <Select
                value={statusChangeValue}
                onValueChange={(value) => setStatusChangeValue(value as BacklogItem['status'])}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select status" />
                </SelectTrigger>
                <SelectContent className="z-[10050]">
                  {ALLOWED_BACKLOG_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {formatToTitleCase(status)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-xs text-muted-foreground">
                This update takes effect immediately and can be changed again later.
              </p>
            </div>
          </div>
        </ResponsiveDialog>

        {/* Pagination */}
        {totalCount > 0 && (
          <PaginationBar
            currentPage={currentPage}
            totalPages={totalPages}
            totalCount={totalCount}
            pageSize={pageSize}
            onPageChange={setCurrentPage}
            onPageSizeChange={(size) => {
              setPageSize(size)
              setCurrentPage(1)
            }}
            loading={loading || searching}
          />
        )}
      </div>
    </MainLayout>
  )
}
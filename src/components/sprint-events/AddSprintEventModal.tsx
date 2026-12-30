'use client'

import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useDebounce } from '@/hooks/useDebounce'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogBody } from '@/components/ui/Dialog'
import { Calendar } from '@/components/ui/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/Popover'
import { FileUploader } from '@/components/ui/FileUploader'
import { AttachmentList } from '@/components/ui/AttachmentList'
import { CalendarIcon, X, Link as LinkIcon, AlertCircle, Loader2, Repeat } from 'lucide-react'
import { format } from 'date-fns'
import { Checkbox } from '@/components/ui/Checkbox'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { useNotify } from '@/lib/notify'

interface Sprint {
  _id: string
  name: string
  status: string
  project: string
  startDate?: string
  endDate?: string
}

interface User {
  _id: string
  firstName: string
  lastName: string
  email: string
  isActive?: boolean
}

interface Project {
  _id: string
  name: string
}

interface Attachment {
  name: string
  url: string
  size: number
  type: string
  uploadedBy: string
  uploadedAt: string
}

interface AddSprintEventModalProps {
  projectId?: string
  onClose: () => void
  onSuccess: () => void
}

const MIN_DURATION_MINUTES = 15
const MAX_DURATION_MINUTES = 480 // 8 hours

export function AddSprintEventModal({ projectId, onClose, onSuccess }: AddSprintEventModalProps) {
  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [sprints, setSprints] = useState<Sprint[]>([])
  const [users, setUsers] = useState<User[]>([])
  const [selectedDate, setSelectedDate] = useState<Date>()
  const [attachments, setAttachments] = useState<Attachment[]>([])
  const [linkUrl, setLinkUrl] = useState('')
  const { success: notifySuccess, error: notifyError } = useNotify()

  // Search queries for dropdowns
  const [projectQuery, setProjectQuery] = useState('')
  const [sprintQuery, setSprintQuery] = useState('')
  const [eventTypeQuery, setEventTypeQuery] = useState('')
  const [statusQuery, setStatusQuery] = useState('')
  const [attendeeQuery, setAttendeeQuery] = useState('')

  // Debounced search queries (300ms delay)
  const debouncedProjectQuery = useDebounce(projectQuery, 300)
  const debouncedSprintQuery = useDebounce(sprintQuery, 300)
  const debouncedEventTypeQuery = useDebounce(eventTypeQuery, 300)
  const debouncedAttendeeQuery = useDebounce(attendeeQuery, 300)

  // Request cancellation
  const abortControllerRef = useRef<AbortController | null>(null)

  // Simple cache for API responses (5 minute TTL)
  const cacheRef = useRef<{
    projects?: { data: Project[]; timestamp: number }
    sprints?: { data: Sprint[]; projectId: string; timestamp: number }
    users?: { data: User[]; timestamp: number }
  }>({})
  const CACHE_DURATION = 5 * 60 * 1000 // 5 minutes

  // Separate error messages for start and end time
  const [startTimeError, setStartTimeError] = useState('')
  const [endTimeError, setEndTimeError] = useState('')
  const [dateError, setDateError] = useState('')
  const [selectedSprint, setSelectedSprint] = useState<Sprint | null>(null)

  const [formData, setFormData] = useState({
    projectId: projectId || '',
    sprintId: '',
    eventType: '',
    title: '',
    description: '',
    startTime: '',
    endTime: '',
    status: 'scheduled',
    duration: 60,
    attendees: [] as string[],
    location: '',
    meetingLink: '',
    // Recurrence settings
    recurrence: {
      type: 'none' as 'none' | 'daily' | 'weekly' | 'monthly',
      interval: 1,
      endDate: undefined as Date | undefined,
      daysOfWeek: [] as number[],
      dayOfMonth: undefined as number | undefined,
      occurrences: undefined as number | undefined
    },
    notificationSettings: {
      enabled: true,
      reminderTime: 'none' as 'none' | '10mins' | '30mins' | '1hour' | '24hours',
      emailReminder1Day: true,
      notificationReminder1Hour: true,
      notificationReminder15Min: true
    }
  })

  // Event types for filtering
  const eventTypes = [
    { value: 'planning', label: 'Planning' },
    { value: 'review', label: 'Review' },
    { value: 'retrospective', label: 'Retrospective' },
    { value: 'daily_standup', label: 'Daily Standup' },
    { value: 'demo', label: 'Demo' },
    { value: 'other', label: 'Other' }
  ]

  // Status options for filtering
  const statusOptions = [
    { value: 'scheduled', label: 'Scheduled' },
    { value: 'in_progress', label: 'In Progress' },
    { value: 'completed', label: 'Completed' },
    { value: 'cancelled', label: 'Cancelled' }
  ]

  // Define fetch functions BEFORE useEffect that uses them
  const fetchProjects = useCallback(async (signal?: AbortSignal) => {
    // Check cache first
    const cached = cacheRef.current.projects
    if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
      setProjects(cached.data)
      return
    }

    try {
      const response = await fetch('/api/projects', { signal })
      if (signal?.aborted) return

      if (response.ok) {
        const data = await response.json()
        const projectsData = data.data || data.projects || []
        setProjects(projectsData)
        // Update cache
        cacheRef.current.projects = { data: projectsData, timestamp: Date.now() }
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      console.error('Error fetching projects:', error)
    }
  }, [])

  const fetchSprints = useCallback(async (projId: string, signal?: AbortSignal) => {
    if (!projId) {
      setSprints([])
      return
    }

    // Check cache first
    const cached = cacheRef.current.sprints
    if (cached && cached.projectId === projId && Date.now() - cached.timestamp < CACHE_DURATION) {
      setSprints(cached.data)
      return
    }

    try {
      const response = await fetch(`/api/sprints?project=${projId}&all=true`, { signal })
      if (signal?.aborted) return

      if (response.ok) {
        const data = await response.json()
        const allSprints = data.data || data.sprints || []
        // Only show planning and active sprints
        const filteredSprints = allSprints.filter((sprint: Sprint) =>
          sprint.status === 'planning' || sprint.status === 'active'
        )
        setSprints(filteredSprints)
        // Update cache
        cacheRef.current.sprints = { data: filteredSprints, projectId: projId, timestamp: Date.now() }
      } else {
        setSprints([])
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      console.error('Error fetching sprints:', error)
      setSprints([])
    }
  }, [])

  const fetchUsers = useCallback(async (signal?: AbortSignal) => {
    const cached = cacheRef.current.users
    if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
      setUsers(cached.data)
      return
    }

    try {
      const response = await fetch('/api/members?status=active&limit=10000&page=1', { signal })
      if (signal?.aborted) return

      if (response.ok) {
        const data = await response.json()
        const members =
          data?.data?.members ??
          data?.data ??
          data?.members ??
          (Array.isArray(data) ? data : [])

        const normalizedMembers = Array.isArray(members)
          ? members
              .filter((member: any) => member && member._id)
              .map((member: any) => ({
                _id: member._id,
                firstName: member.firstName || '',
                lastName: member.lastName || '',
                email: member.email || '',
                isActive: member.isActive !== false
              }))
          : []

        const activeMembers = normalizedMembers.filter(member => member.isActive !== false)

        setUsers(activeMembers)
        cacheRef.current.users = { data: activeMembers, timestamp: Date.now() }
      } else {
        setUsers([])
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') return
      console.error('Error fetching organization members:', error)
      setUsers([])
    }
  }, [])

  // Optimized parallel data fetching with caching
  useEffect(() => {
    // Cancel any pending requests
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
    }

    abortControllerRef.current = new AbortController()
    const signal = abortControllerRef.current.signal

    // Fetch all data in parallel
    const fetchAllData = async () => {
      const promises: Promise<void>[] = []

      promises.push(fetchUsers(signal))

      if (projectId) {
        promises.push(fetchSprints(projectId, signal))
      } else {
        promises.push(fetchProjects(signal))
      }

      await Promise.all(promises)
    }

    fetchAllData()

    return () => {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }
    }
  }, [projectId, fetchUsers, fetchSprints, fetchProjects])

  useEffect(() => {
    if (formData.projectId && !projectId) {
      // Reset sprint selection when project changes
      setFormData(prev => ({
        ...prev,
        sprintId: ''
      }))

      // Cancel previous request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort()
      }

      abortControllerRef.current = new AbortController()
      fetchSprints(formData.projectId, abortControllerRef.current.signal)
    }
  }, [formData.projectId, projectId, fetchSprints])

  // Single source of truth for which dates are selectable, shared by the
  // Calendar's `disabled` matcher and the validation error message. Computing
  // this in one place keeps them from drifting out of sync (which previously
  // caused impossible states: a range with zero selectable days, or an
  // auto-picked date that validation immediately rejected).
  //
  // For an ongoing/upcoming sprint we still block past dates (safety rail
  // against fat-fingering a past date by mistake). But if the sprint's own
  // window has already fully elapsed - an old/overdue sprint that just
  // hasn't been marked completed - intersecting with "today or later" would
  // leave no selectable day at all. In that case we drop the past-date
  // restriction and fall back to the sprint's raw window so users can still
  // backfill an event that already happened.
  const getAllowedDateRange = useCallback((): { min: Date | null; max: Date | null } => {
    const today = new Date()
    today.setHours(0, 0, 0, 0)

    if (!selectedSprint || !selectedSprint.startDate || !selectedSprint.endDate) {
      // No sprint chosen yet - just keep the default "no past dates" rail.
      return { min: today, max: null }
    }

    const sprintStart = new Date(selectedSprint.startDate)
    sprintStart.setHours(0, 0, 0, 0)

    const sprintEnd = new Date(selectedSprint.endDate)
    sprintEnd.setHours(0, 0, 0, 0)

    if (formData.eventType === 'review') {
      // Sprint Review must be after the sprint ends; there is no upper bound.
      // Always allow it right after sprint end - even if that's in the past -
      // so a review for a long-finished sprint can still be logged.
      const dayAfterSprintEnd = new Date(selectedSprint.endDate)
      dayAfterSprintEnd.setDate(dayAfterSprintEnd.getDate() + 1)
      dayAfterSprintEnd.setHours(0, 0, 0, 0)
      return { min: dayAfterSprintEnd, max: null }
    }

    // Other event types must fall within the sprint's own date range.
    const min = sprintEnd < today ? sprintStart : (sprintStart > today ? sprintStart : today)
    return { min, max: sprintEnd }
  }, [selectedSprint, formData.eventType])

  // Pure date validation function - no side effects / state updates.
  // Must never be called during render (that causes "too many re-renders"
  // React error #301); only from effects or event handlers.
  const getDateValidationError = useCallback((date: Date): string => {
    const { min, max } = getAllowedDateRange()
    if (!min && !max) {
      return '' // No sprint constraints loaded yet
    }

    const selected = new Date(date)
    selected.setHours(0, 0, 0, 0)

    if (min && selected < min) {
      return formData.eventType === 'review'
        ? `Sprint Review must be scheduled on or after ${format(min, 'MMM dd, yyyy')}`
        : `Date must be on or after ${format(min, 'MMM dd, yyyy')}`
    }

    if (max && selected > max) {
      return `Date must be on or before sprint end date (${format(max, 'MMM dd, yyyy')})`
    }

    return ''
  }, [getAllowedDateRange, formData.eventType])

  // Keep dateError in sync with the selected date via an effect, instead of
  // setting state as a side effect of a "validate" call inside render.
  useEffect(() => {
    if (!selectedDate) {
      setDateError('')
      return
    }
    setDateError(getDateValidationError(selectedDate))
  }, [selectedDate, getDateValidationError])

  const handleDateSelect = (date: Date | undefined) => {
    setSelectedDate(date)
  }

  // Validate end time is after start time and prevent past times
  useEffect(() => {
    // Clear previous errors
    setStartTimeError('')
    setEndTimeError('')

    // Both start and end provided
    if (formData.startTime && formData.endTime) {
      const [startHours, startMinutes] = formData.startTime.split(':').map(Number)
      const [endHours, endMinutes] = formData.endTime.split(':').map(Number)
      const start = startHours * 60 + startMinutes
      const end = endHours * 60 + endMinutes

      // Validate start time is not in the past when date is today
      if (selectedDate) {
        const now = new Date()
        const today = new Date()
        today.setHours(0, 0, 0, 0)
        const selectedDateOnly = new Date(selectedDate)
        selectedDateOnly.setHours(0, 0, 0, 0)

        if (selectedDateOnly.getTime() === today.getTime()) {
          const selectedDateTime = new Date(selectedDate)
          selectedDateTime.setHours(startHours, startMinutes, 0, 0)
          if (selectedDateTime < now) {
            setStartTimeError('Start time cannot be in the past')
            return
          }
        }
      }

      // Validate end > start
      if (end <= start) {
        setEndTimeError('End time must be greater than start time')
      }
    } else if (formData.startTime && selectedDate) {
      // Only start time provided: validate against "now" when date is today
      const [startHours, startMinutes] = formData.startTime.split(':').map(Number)
      const now = new Date()
      const today = new Date()
      today.setHours(0, 0, 0, 0)
      const selectedDateOnly = new Date(selectedDate)
      selectedDateOnly.setHours(0, 0, 0, 0)

      if (selectedDateOnly.getTime() === today.getTime()) {
        const selectedDateTime = new Date(selectedDate)
        selectedDateTime.setHours(startHours, startMinutes, 0, 0)
        if (selectedDateTime < now) {
          setStartTimeError('Start time cannot be in the past')
          return
        }
      }
    }
  }, [formData.startTime, formData.endTime, selectedDate])

  const handleFileUpload = async (file: File) => {
    try {
      const formData = new FormData()
      // The attachments API expects the file in the "attachment" field
      formData.append('attachment', file)

      const response = await fetch('/api/uploads/attachments', {
        method: 'POST',
        body: formData
      })

      if (!response.ok) {
        console.error('Failed to upload attachment:', response.status)
        return
      }

      const result = await response.json()
      const data = result.data || result

      if (!data?.url) {
        console.error('Invalid attachment upload response:', result)
        return
      }

      setAttachments(prev => [
        ...prev,
        {
          name: data.name || file.name,
          url: data.url,
          size: data.size ?? file.size,
          type: data.type || file.type || 'application/octet-stream',
          // Use uploadedByName from API when available, otherwise fall back to a generic label
          uploadedBy: data.uploadedByName || 'Attachment',
          uploadedAt: data.uploadedAt || new Date().toISOString()
        }
      ])
    } catch (error) {
      console.error('Error uploading file:', error)
    }
  }

  const removeAttachment = (index: number) => {
    setAttachments(prev => prev.filter((_, i) => i !== index))
  }

  const handleAttachmentDownload = async (attachment: Attachment) => {
    // For links, open in new tab instead of downloading
    if (attachment.type === 'link') {
      window.open(attachment.url, '_blank', 'noopener,noreferrer')
      return
    }

    try {
      // Fetch the file as a blob to force download
      const response = await fetch(attachment.url)
      if (!response.ok) {
        throw new Error('Failed to fetch file')
      }

      const blob = await response.blob()
      const blobUrl = window.URL.createObjectURL(blob)

      // Create a temporary link element to trigger download
      const link = document.createElement('a')
      link.href = blobUrl
      link.download = attachment.name
      link.style.display = 'none'

      // Append to body, click, then remove
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)

      // Clean up the blob URL after a short delay
      setTimeout(() => {
        window.URL.revokeObjectURL(blobUrl)
      }, 100)
    } catch (error) {
      console.error('Error downloading file:', error)
      // Fallback: try direct download link
      const link = document.createElement('a')
      link.href = attachment.url
      link.download = attachment.name
      link.target = '_blank'
      link.rel = 'noopener noreferrer'
      document.body.appendChild(link)
      link.click()
      document.body.removeChild(link)
    }
  }

  const addLink = () => {
    if (linkUrl.trim()) {
      setAttachments(prev => [...prev, {
        name: linkUrl,
        url: linkUrl,
        size: 0,
        type: 'link',
        uploadedBy: 'Link',
        uploadedAt: new Date().toISOString()
      }])
      setLinkUrl('')
    }
  }

  const calculateDuration = () => {
    if (formData.startTime && formData.endTime && !startTimeError && !endTimeError) {
      const [startHours, startMinutes] = formData.startTime.split(':').map(Number)
      const [endHours, endMinutes] = formData.endTime.split(':').map(Number)
      const start = startHours * 60 + startMinutes
      const end = endHours * 60 + endMinutes
      const duration = end - start
      setFormData(prev => ({ ...prev, duration: duration > 0 ? duration : MIN_DURATION_MINUTES }))
    } else {
      setFormData(prev => ({ ...prev, duration: MIN_DURATION_MINUTES }))
    }
  }

  // Convert minutes to hours and minutes format for display
  const formatDuration = (minutes: number) => {
    if (minutes <= 0) {
      return '0 minutes'
    }
    const hours = Math.floor(minutes / 60)
    const mins = minutes % 60
    if (hours > 0 && mins > 0) {
      return `${hours} hour${hours > 1 ? 's' : ''} ${mins} minute${mins > 1 ? 's' : ''}`
    } else if (hours > 0) {
      return `${hours} hour${hours > 1 ? 's' : ''}`
    } else {
      return `${mins} minute${mins > 1 ? 's' : ''}`
    }
  }

  // Get the calculated duration display value
  const getDurationDisplay = () => {
    if (formData.startTime && formData.endTime && !startTimeError && !endTimeError && formData.duration >= MIN_DURATION_MINUTES) {
      return formatDuration(formData.duration)
    }
    return 'Enter start and end time to calculate'
  }

  useEffect(() => {
    calculateDuration()
  }, [formData.startTime, formData.endTime, startTimeError, endTimeError])

  // Note: dates are never auto-assigned for any event type, including
  // Sprint Review. Auto-picking used to force the date field to a fixed
  // value the user couldn't change, and for sprints that had already ended
  // it silently picked a past date that validation then rejected. The
  // calendar's `disabled` matcher (driven by getAllowedDateRange) now
  // enforces the same constraint interactively instead, and defaultMonth
  // opens the calendar on the right month as a convenience.

  // Reset the selected date whenever the constraints that govern it change,
  // since a date valid under the old sprint/event type may not be valid
  // under the new one.
  useEffect(() => {
    setSelectedDate(undefined)
  }, [formData.sprintId, formData.eventType])

  // Update selectedSprint when sprintId changes
  useEffect(() => {
    if (formData.sprintId && sprints.length > 0) {
      const sprint = sprints.find(s => s._id === formData.sprintId)
      setSelectedSprint(sprint || null)
    } else {
      setSelectedSprint(null)
    }
  }, [formData.sprintId, sprints])

  // Check if form is valid
  const isFormValid = () => {
    const projId = projectId || formData.projectId
    const hasRequiredFields =
      projId &&
      formData.sprintId &&
      formData.eventType &&
      formData.title &&
      selectedDate

    // If start time is provided, end time must also be provided and valid
    // If both times are provided, they must be valid (no timeError) and duration must be > 0
    const hasValidTime =
      (!formData.startTime && !formData.endTime) || // Both empty is OK (optional)
      (formData.startTime && formData.endTime && !startTimeError && !endTimeError &&
        formData.duration >= MIN_DURATION_MINUTES && formData.duration <= MAX_DURATION_MINUTES)

    // Check date validation - date must be valid if selected
    const hasValidDate = !!selectedDate && !dateError

    return !!(hasRequiredFields && hasValidTime && hasValidDate)
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()

    if (!isFormValid()) {
      return
    }

    const projId = projectId || formData.projectId
    if (!formData.sprintId || !formData.eventType || !formData.title || !selectedDate || !projId) {
      return
    }

    try {
      setLoading(true)
      const response = await fetch('/api/sprint-events', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sprintId: formData.sprintId,
          projectId: projId,
          eventType: formData.eventType,
          title: formData.title,
          description: formData.description || undefined,
          scheduledDate: selectedDate.toISOString(),
          startTime: formData.startTime || undefined,
          endTime: formData.endTime || undefined,
          duration: formData.duration,
          status: formData.status,
          attendees: formData.attendees,
          location: formData.location || undefined,
          meetingLink: formData.meetingLink || undefined,
          attachments: attachments.length > 0 ? attachments : undefined,
          // Recurrence settings
          recurrence: formData.recurrence.type !== 'none' ? {
            type: formData.recurrence.type,
            interval: formData.recurrence.interval,
            endDate: formData.recurrence.endDate?.toISOString(),
            daysOfWeek: formData.recurrence.type === 'weekly' ? formData.recurrence.daysOfWeek : undefined,
            dayOfMonth: formData.recurrence.type === 'monthly' ? formData.recurrence.dayOfMonth : undefined,
            occurrences: formData.recurrence.occurrences
          } : undefined,
          notificationSettings: formData.notificationSettings.enabled ? {
            enabled: true,
            reminderTime: formData.notificationSettings.reminderTime,
            emailReminder1Day: formData.notificationSettings.emailReminder1Day,
            notificationReminder1Hour: formData.notificationSettings.notificationReminder1Hour,
            notificationReminder15Min: formData.notificationSettings.notificationReminder15Min
          } : undefined
        })
      })

      if (response.ok) {
        notifySuccess({
          title: 'Sprint Event Created',
          message: 'Sprint Event created successfully'
        })
        setLoading(false)
        onSuccess()
        onClose()
      } else {
        const errorData = await response.json()
        const errorMessage = errorData.error || 'Failed to create event'
        console.error('Error creating sprint event:', errorData)
        notifyError({
          title: 'Failed to Create Sprint Event',
          message: errorMessage
        })
        setLoading(false)
      }
    } catch (err) {
      console.error('Error creating sprint event:', err)
      notifyError({
        title: 'Failed to Create Sprint Event',
        message: 'Failed to create event. Please try again.'
      })
      setLoading(false)
    }
  }


  const handleInputChange = useCallback((field: string, value: string | number | any) => {
    if (field.includes('.')) {
      const [parent, child] = field.split('.')
      setFormData(prev => {
        const parentValue = prev[parent as keyof typeof prev] as any
        return {
          ...prev,
          [parent]: {
            ...(parentValue || {}),
            [child]: value
          }
        }
      })
    } else {
      setFormData(prev => ({
        ...prev,
        [field]: value
      }))
    }

    // Reset sprint and attendees when project changes
    if (field === 'projectId' && value) {
      setFormData(prev => ({
        ...prev,
        sprintId: '',
        attendees: []
      }))
      setSprints([])
      // Don't reset users - they're shared across projects
    }
  }, [])

  const handleAttendeeToggle = useCallback((userId: string) => {
    setFormData(prev => ({
      ...prev,
      attendees: prev.attendees.includes(userId)
        ? prev.attendees.filter(id => id !== userId)
        : [...prev.attendees, userId]
    }))
  }, [])

  // Optimized filter functions with memoization and debouncing
  const filteredProjects = useMemo(() => {
    const query = debouncedProjectQuery.trim().toLowerCase()
    const list = query ? projects.filter(p => p.name?.toLowerCase().includes(query)) : projects
    return list.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [projects, debouncedProjectQuery])

  const filteredSprints = useMemo(() => {
    const query = debouncedSprintQuery.trim().toLowerCase()
    const list = query ? sprints.filter(s => s.name?.toLowerCase().includes(query)) : sprints
    return list.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
  }, [sprints, debouncedSprintQuery])

  const filteredEventTypes = useMemo(() => {
    if (!debouncedEventTypeQuery.trim()) return eventTypes
    const query = debouncedEventTypeQuery.toLowerCase()
    return eventTypes.filter(et => et.label.toLowerCase().includes(query))
  }, [debouncedEventTypeQuery])

  const filteredStatusOptions = useMemo(() => {
    if (!statusQuery.trim()) return statusOptions
    const query = statusQuery.toLowerCase()
    return statusOptions.filter(so => so.label.toLowerCase().includes(query))
  }, [statusQuery])

  const activeUsers = useMemo(() => {
    if (!Array.isArray(users)) return []
    return users.filter(user => user.isActive !== false)
  }, [users])

  const filteredUsers = useMemo(() => {
    const query = debouncedAttendeeQuery.trim().toLowerCase()
    const list = query
      ? activeUsers.filter((u: User) => {
          const fullName = `${u.firstName || ''} ${u.lastName || ''}`.toLowerCase()
          return fullName.includes(query) || (u.email ? u.email.toLowerCase().includes(query) : false)
        })
      : activeUsers
    return list.slice().sort((a, b) => `${a.firstName || ''} ${a.lastName || ''}`.localeCompare(`${b.firstName || ''} ${b.lastName || ''}`))
  }, [activeUsers, debouncedAttendeeQuery])

  return (
    <Dialog open={true} onOpenChange={onClose}>
      <DialogContent className="sm:max-w-[700px] flex flex-col max-h-[90vh] overflow-hidden rounded-[var(--apple-radius-xl)] border-[var(--apple-separator)] shadow-2xl bg-[var(--apple-secondary-system-background)]">
        <DialogHeader className="border-b border-[var(--apple-separator)] px-6 py-4 bg-[var(--apple-bg-primary)]">
          <DialogTitle className="text-[17px] font-semibold text-[var(--apple-label)] tracking-tight">Create Sprint Event</DialogTitle>
          <DialogDescription className="text-[13px] text-[var(--apple-secondary-label)] mt-0.5">
            Schedule a new agile event or ceremony
          </DialogDescription>
        </DialogHeader>

        <DialogBody className="flex-1 overflow-y-auto px-4 sm:px-6">
          <form onSubmit={handleSubmit} className="space-y-6" id="create-sprint-event-form">
            {/* (1) Basic Details */}
            <div className="space-y-4">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Basic Details</h3>
              {!projectId && (
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="projectId">Project *</Label>
                  <Select
                    value={formData.projectId}
                    onValueChange={(value) => handleInputChange('projectId', value)}
                    onOpenChange={(open) => { if (open) setProjectQuery('') }}
                  >
                    <SelectTrigger className="h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                      <SelectValue placeholder="Select project" />
                    </SelectTrigger>
                    <SelectContent className="z-[10050] p-0">
                      <div className="p-2">
                        <Input
                          value={projectQuery}
                          onChange={(e) => setProjectQuery(e.target.value)}
                          placeholder="Type to search projects"
                          className="mb-2"
                          onKeyDown={(e) => e.stopPropagation()}
                        />
                        <div className="max-h-56 overflow-y-auto">
                          {filteredProjects.map((project) => (
                            <SelectItem key={project._id} value={project._id}>
                              {project.name}
                            </SelectItem>
                          ))}
                          {filteredProjects.length === 0 && (
                            <div className="px-2 py-1 text-sm text-muted-foreground">No matching projects</div>
                          )}
                        </div>
                      </div>
                    </SelectContent>
                  </Select>
                </div>
              )}
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="sprintId">Sprint *</Label>
                  <Select
                    value={formData.sprintId}
                    onValueChange={(value) => handleInputChange('sprintId', value)}
                    disabled={!formData.projectId && !projectId}
                    onOpenChange={(open) => { if (open) setSprintQuery('') }}
                  >
                    <SelectTrigger className="h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                      <SelectValue placeholder="Select sprint" />
                    </SelectTrigger>
                    <SelectContent className="z-[10050] p-0">
                      <div className="p-2">
                        <Input
                          value={sprintQuery}
                          onChange={(e) => setSprintQuery(e.target.value)}
                          placeholder="Type to search sprints"
                          className="mb-2"
                          onKeyDown={(e) => e.stopPropagation()}
                        />
                        <div className="max-h-56 overflow-y-auto">
                          {filteredSprints.map((sprint) => (
                            <SelectItem key={sprint._id} value={sprint._id}>
                              {sprint.name} ({sprint.status})
                            </SelectItem>
                          ))}
                          {filteredSprints.length === 0 && (
                            <div className="px-2 py-1 text-sm text-muted-foreground">
                              {sprints.length === 0 ? 'No sprints available' : 'No matching sprints'}
                            </div>
                          )}
                        </div>
                      </div>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="eventType">Event Type *</Label>
                  <Select
                    value={formData.eventType}
                    onValueChange={(value) => handleInputChange('eventType', value)}
                    onOpenChange={(open) => { if (open) setEventTypeQuery('') }}
                  >
                    <SelectTrigger className="h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                      <SelectValue placeholder="Select event type" />
                    </SelectTrigger>
                    <SelectContent className="z-[10050] p-0">
                      <div className="p-2">
                        <Input
                          value={eventTypeQuery}
                          onChange={(e) => setEventTypeQuery(e.target.value)}
                          placeholder="Type to search event types"
                          className="mb-2"
                          onKeyDown={(e) => e.stopPropagation()}
                        />
                        <div className="max-h-56 overflow-y-auto">
                          {filteredEventTypes.map((et) => (
                            <SelectItem key={et.value} value={et.value}>
                              {et.label}
                            </SelectItem>
                          ))}
                        </div>
                      </div>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="title">Event Name *</Label>
                <Input
                  id="title"
                  value={formData.title}
                  onChange={(e) => handleInputChange('title', e.target.value)}
                  placeholder="Enter event name"
                  className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                  required
                />
              </div>
            </div>

            {/* (3) Schedule */}
            <div className="space-y-4 pt-4 border-t border-[var(--apple-separator)]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Schedule</h3>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="scheduledDate">Date *</Label>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button variant="outline" className="w-full justify-start text-left font-normal rounded-[var(--apple-radius-pill)] h-10 border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <CalendarIcon className="mr-2 h-4 w-4" />
                        {selectedDate ? format(selectedDate, 'PPP') : 'Pick a date'}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0">
                      <Calendar
                        mode="single"
                        selected={selectedDate}
                        onSelect={handleDateSelect}
                        defaultMonth={getAllowedDateRange().min ?? selectedDate ?? undefined}
                        disabled={(date) => {
                          const checkDate = new Date(date)
                          checkDate.setHours(0, 0, 0, 0)

                          const { min, max } = getAllowedDateRange()
                          if (min && checkDate < min) return true
                          if (max && checkDate > max) return true
                          return false
                        }}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                  {dateError && (
                    <Alert variant="destructive" className="mt-2">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{dateError}</AlertDescription>
                    </Alert>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="status">Status</Label>
                  <Input
                    id="status"
                    value="Scheduled"
                    disabled
                    className="h-10 rounded-[var(--apple-radius-pill)] bg-[var(--apple-tertiary-fill)] text-[14px] opacity-60"
                  />
                  <input type="hidden" value={formData.status} />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="startTime">Start Time</Label>
                  <Input
                    id="startTime"
                    type="time"
                    value={formData.startTime}
                    onChange={(e) => handleInputChange('startTime', e.target.value)}
                    className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                  />
                  {startTimeError && (
                    <Alert variant="destructive" className="mt-2">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{startTimeError}</AlertDescription>
                    </Alert>
                  )}
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="endTime">End Time</Label>
                  <Input
                    id="endTime"
                    type="time"
                    value={formData.endTime}
                    onChange={(e) => handleInputChange('endTime', e.target.value)}
                    className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                  />
                  {endTimeError && (
                    <Alert variant="destructive" className="mt-2">
                      <AlertCircle className="h-4 w-4" />
                      <AlertDescription>{endTimeError}</AlertDescription>
                    </Alert>
                  )}
                </div>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="duration">Duration</Label>
                <Input
                  id="duration"
                  value={getDurationDisplay()}
                  disabled
                  className="h-10 rounded-[var(--apple-radius-pill)] bg-[var(--apple-tertiary-fill)] text-[14px] opacity-60"
                  placeholder="Enter start and end time to calculate"
                />
                {formData.duration > MAX_DURATION_MINUTES && formData.startTime && formData.endTime && !startTimeError && !endTimeError && (
                  <div className="flex items-start gap-2 mt-2 px-3 py-2.5 rounded-[var(--apple-radius-md)] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800">
                    <AlertCircle className="h-4 w-4 text-[var(--apple-system-red)] flex-shrink-0 mt-0.5" strokeWidth={1.5} />
                    <p className="text-[12px] text-red-700 dark:text-red-300 leading-snug">
                      Duration exceeds the 8-hour limit. Please adjust your start or end time.
                    </p>
                  </div>
                )}
              </div>
            </div>

            {/* (3.5) Recurrence Settings */}
            <div className="space-y-4 pt-4 border-t border-[var(--apple-separator)]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)] flex items-center gap-1.5">
                <Repeat className="h-3.5 w-3.5" />
                Recurrence
              </h3>
              <div className="space-y-4 p-4 rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)]">
                <div className="space-y-1.5">
                  <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="recurrenceType">Repeat</Label>
                  <Select
                    value={formData.recurrence.type}
                    onValueChange={(value) => {
                      handleInputChange('recurrence.type', value)
                      // For Daily Standup with Continuous, auto-set weekdays
                      if (formData.eventType === 'daily_standup' && value === 'weekly') {
                        handleInputChange('recurrence.interval', 1)
                        handleInputChange('recurrence.daysOfWeek', [1, 2, 3, 4, 5]) // Mon-Fri
                      }
                    }}
                  >
                    <SelectTrigger className="h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-background text-[14px]">
                      <SelectValue placeholder={formData.eventType === 'daily_standup' ? 'One-time' : 'Does not repeat'} />
                    </SelectTrigger>
                    <SelectContent>
                      {formData.eventType === 'daily_standup' ? (
                        <>
                          <SelectItem value="none">One-time</SelectItem>
                          <SelectItem value="weekly">Continuous (Weekdays)</SelectItem>
                        </>
                      ) : (
                        <>
                          <SelectItem value="none">Does not repeat</SelectItem>
                          <SelectItem value="daily">Daily</SelectItem>
                          <SelectItem value="weekly">Weekly</SelectItem>
                          <SelectItem value="monthly">Monthly</SelectItem>
                        </>
                      )}
                    </SelectContent>
                  </Select>
                </div>

                {formData.recurrence.type !== 'none' && !(formData.eventType === 'daily_standup' && formData.recurrence.type === 'weekly') && (
                  <>
                    <div className="grid grid-cols-2 gap-4">
                      <div className="space-y-2">
                        <Label htmlFor="recurrenceInterval">
                          Repeat every
                        </Label>
                        <div className="flex items-center gap-2">
                          <Input
                            id="recurrenceInterval"
                            type="number"
                            min="1"
                            max="30"
                            value={formData.recurrence.interval}
                            onChange={(e) => handleInputChange('recurrence.interval', parseInt(e.target.value) || 1)}
                            className="w-20"
                          />
                          <span className="text-sm text-muted-foreground">
                            {formData.recurrence.type === 'daily' && 'day(s)'}
                            {formData.recurrence.type === 'weekly' && 'week(s)'}
                            {formData.recurrence.type === 'monthly' && 'month(s)'}
                          </span>
                        </div>
                      </div>

                      <div className="space-y-2">
                        <Label htmlFor="recurrenceEndDate">End Date (Optional)</Label>
                        <Popover>
                          <PopoverTrigger asChild>
                            <Button variant="outline" className="w-full justify-start text-left font-normal">
                              <CalendarIcon className="mr-2 h-4 w-4" />
                              {formData.recurrence.endDate
                                ? format(formData.recurrence.endDate, 'PPP')
                                : 'No end date'}
                            </Button>
                          </PopoverTrigger>
                          <PopoverContent className="w-auto p-0">
                            <Calendar
                              mode="single"
                              selected={formData.recurrence.endDate}
                              onSelect={(date) => handleInputChange('recurrence.endDate', date)}
                              disabled={(date) => {
                                if (!selectedDate) return false
                                return date < selectedDate
                              }}
                              initialFocus
                            />
                          </PopoverContent>
                        </Popover>
                      </div>
                    </div>

                    {formData.recurrence.type === 'weekly' && (
                      <div className="space-y-2">
                        <Label>Repeat on</Label>
                        <div className="flex flex-wrap gap-2">
                          {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day, index) => (
                            <Button
                              key={day}
                              type="button"
                              variant={formData.recurrence.daysOfWeek.includes(index) ? 'default' : 'outline'}
                              size="sm"
                              onClick={() => {
                                const currentDays = formData.recurrence.daysOfWeek
                                const newDays = currentDays.includes(index)
                                  ? currentDays.filter(d => d !== index)
                                  : [...currentDays, index]
                                handleInputChange('recurrence.daysOfWeek', newDays)
                              }}
                              className="w-12"
                            >
                              {day}
                            </Button>
                          ))}
                        </div>
                      </div>
                    )}

                    {formData.recurrence.type === 'monthly' && (
                      <div className="space-y-2">
                        <Label htmlFor="dayOfMonth">Day of month</Label>
                        <Select
                          value={formData.recurrence.dayOfMonth?.toString() || ''}
                          onValueChange={(value) => handleInputChange('recurrence.dayOfMonth', parseInt(value))}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select day" />
                          </SelectTrigger>
                          <SelectContent>
                            {Array.from({ length: 31 }, (_, i) => i + 1).map((day) => (
                              <SelectItem key={day} value={day.toString()}>
                                {day}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    )}

                    <div className="space-y-2">
                      <Label htmlFor="occurrences">Max occurrences (Optional)</Label>
                      <Input
                        id="occurrences"
                        type="number"
                        min="1"
                        max="365"
                        placeholder="Unlimited"
                        value={formData.recurrence.occurrences || ''}
                        onChange={(e) => handleInputChange('recurrence.occurrences', e.target.value ? parseInt(e.target.value) : undefined)}
                      />
                      <p className="text-xs text-muted-foreground">
                        Leave empty for unlimited occurrences (until end date)
                      </p>
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* (4) Attendees */}
            {(() => {
          

            

              return (
                <div className="space-y-3 pt-4 border-t border-[var(--apple-separator)]">
                  <div className="flex items-center justify-between">
                    <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Attendees</h3>
                    {formData.attendees.length > 0 && (
                      <span className="text-[12px] text-[var(--apple-secondary-label)] bg-[var(--apple-quaternary-fill)] px-2.5 py-0.5 rounded-full border border-[var(--apple-separator)]">
                        {formData.attendees.length} selected
                      </span>
                    )}
                  </div>

                  {/* Search input - outside scrollable area */}
                  <Input
                    value={attendeeQuery}
                    onChange={(e) => {
                      setAttendeeQuery(e.target.value)
                    }}
                    placeholder="Search attendees..."
                    className="w-full h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                  />

                  {/* Scrollable attendees list */}
                  <div className="max-h-48 overflow-y-auto border border-[var(--apple-separator)] rounded-[var(--apple-radius-lg)]">
                    <div className="p-3">
                      {filteredUsers && filteredUsers.length > 0 ? (
                        <div className="space-y-3">
                          {filteredUsers.map((user) => (
                            <label key={user._id} className="flex items-center space-x-3 cursor-pointer hover:bg-muted/50 p-2 rounded-md transition-colors">
                              <Checkbox
                                checked={formData.attendees.includes(user._id)}
                                onCheckedChange={() => {
                                  handleAttendeeToggle(user._id)
                                }}
                              />
                              <div className="flex-1 min-w-0">
                                <div className="text-sm font-medium truncate">
                                  {user.firstName} {user.lastName}
                                </div>
                                <div className="text-xs text-muted-foreground truncate">
                                  {user.email}
                                </div>
                              </div>
                            </label>
                          ))}
                        </div>
                      ) : users && users.length > 0 ? (
                        <div className="text-center py-8 text-sm text-muted-foreground">
                          No attendees match your search "{attendeeQuery}"
                        </div>
                      ) : (
                        <div className="text-center py-8 text-sm text-muted-foreground">
                          No attendees available
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )
            })()}

            {/* (5) Description / Notes */}
            <div className="space-y-3 pt-4 border-t border-[var(--apple-separator)]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Description / Notes</h3>
              <Textarea
                id="description"
                value={formData.description}
                onChange={(e) => handleInputChange('description', e.target.value)}
                placeholder="Meeting agenda, talking points, key decisions..."
                rows={5}
                className="resize-none rounded-[var(--apple-radius-lg)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]"
              />
            </div>

            {/* (6) Attachments */}
            <div className="space-y-3 pt-4 border-t border-[var(--apple-separator)]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Attachments (Optional)</h3>
              <FileUploader onUpload={handleFileUpload} />

              {attachments.length > 0 && (
                <AttachmentList
                  attachments={attachments}
                  onDelete={removeAttachment}
                  onDownload={handleAttachmentDownload}
                  canDelete
                />
              )}

              <div className="flex gap-2">
                <Input
                  placeholder="Enter Link"
                  value={linkUrl}
                  onChange={(e) => setLinkUrl(e.target.value)}
                  onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addLink())}
                  className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                />
                <Button type="button" variant="outline" onClick={addLink} className="rounded-full h-10 px-5 text-[14px] border-[var(--apple-separator)]">
                  Add Link
                </Button>
              </div>
            </div>

            {/* (7) Notification Settings */}
            <div className="space-y-3 pt-4 border-t border-[var(--apple-separator)]">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--apple-tertiary-label)]">Notification & Reminders</h3>
              <div className="space-y-4 p-4 rounded-[var(--apple-radius-lg)] border border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)]">
                <label className="flex items-center space-x-2">
                  <Checkbox
                    checked={formData.notificationSettings.enabled}
                    onCheckedChange={(checked) => handleInputChange('notificationSettings.enabled', checked)}
                  />
                  <span className="text-sm font-medium">Enable reminders</span>
                </label>

                {formData.notificationSettings.enabled && (
                  <div className="space-y-4 ml-6">
                    {/* Email Reminders */}
                    <div className="space-y-2">
                      <span className="text-sm font-medium text-muted-foreground">Email Reminders</span>
                      <label className="flex items-center space-x-2">
                        <Checkbox
                          checked={formData.notificationSettings.emailReminder1Day}
                          onCheckedChange={(checked) => handleInputChange('notificationSettings.emailReminder1Day', checked)}
                        />
                        <span className="text-sm">1 day before at 8:00 AM</span>
                      </label>
                    </div>

                    {/* In-app Notifications */}
                    <div className="space-y-2">
                      <span className="text-sm font-medium text-muted-foreground">In-app Notifications</span>
                      <label className="flex items-center space-x-2">
                        <Checkbox
                          checked={formData.notificationSettings.notificationReminder1Hour}
                          onCheckedChange={(checked) => handleInputChange('notificationSettings.notificationReminder1Hour', checked)}
                        />
                        <span className="text-sm">1 hour before the event</span>
                      </label>
                      <label className="flex items-center space-x-2">
                        <Checkbox
                          checked={formData.notificationSettings.notificationReminder15Min}
                          onCheckedChange={(checked) => handleInputChange('notificationSettings.notificationReminder15Min', checked)}
                        />
                        <span className="text-sm">15 minutes before the event</span>
                      </label>
                    </div>

                    {/* Legacy reminder time selector */}
                    <div className="space-y-2">
                      <Label className="text-sm font-medium text-muted-foreground">Additional Reminder</Label>
                      <Select
                        value={formData.notificationSettings.reminderTime}
                        onValueChange={(value) => handleInputChange('notificationSettings.reminderTime', value)}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">None</SelectItem>
                          <SelectItem value="10mins">10 mins before</SelectItem>
                          <SelectItem value="30mins">30 mins before</SelectItem>
                          <SelectItem value="1hour">1 hour before</SelectItem>
                          <SelectItem value="24hours">24 hours before</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Location and Meeting Link */}
            <div className="grid grid-cols-2 gap-4 pt-4 border-t border-[var(--apple-separator)]">
              <div className="space-y-1.5">
                <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="location">Location</Label>
                <Input
                  id="location"
                  value={formData.location}
                  onChange={(e) => handleInputChange('location', e.target.value)}
                  placeholder="Meeting room, office, etc."
                  className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[13px] font-medium text-[var(--apple-secondary-label)]" htmlFor="meetingLink">Meeting Link</Label>
                <Input
                  id="meetingLink"
                  value={formData.meetingLink}
                  onChange={(e) => handleInputChange('meetingLink', e.target.value)}
                  placeholder="Zoom, Teams, Google Meet link"
                  className="h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                />
              </div>
            </div>
          </form>
        </DialogBody>
        <DialogFooter className="border-t border-[var(--apple-separator)] bg-[var(--apple-bg-primary)] px-6 py-4 gap-2">
          <Button type="button" variant="outline" onClick={onClose} className="rounded-full px-6 h-10 text-[14px] border-[var(--apple-separator)] font-medium">
            Cancel
          </Button>
          <Button
            type="submit"
            form="create-sprint-event-form"
            disabled={loading || !isFormValid()}
            className="rounded-full px-6 h-10 text-[14px] bg-[var(--apple-system-blue-solid)] text-white hover:opacity-90 font-medium"
          >
            {loading ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Creating...
              </>
            ) : (
              'Create Event'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

'use client'

import { useState, useEffect, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { MainLayout } from '@/components/layout/MainLayout'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useNotify } from '@/lib/notify'
import { useDateTime } from '@/components/providers/DateTimeProvider'
import { useAuthContext } from '@/contexts/AuthContext'
import {
  ArrowLeft,
  Save,
  Loader2,
  BookOpen,
  Plus,
  X
} from 'lucide-react'

interface Project {
  _id: string
  name: string
}

interface Epic {
  _id: string
  title: string
  dueDate?: string
}

interface Sprint {
  _id: string
  name: string
}

export default function CreateStoryPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuthContext()

  const router = useRouter()
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [epics, setEpics] = useState<Epic[]>([])
  const [sprints, setSprints] = useState<Sprint[]>([])
  const [projectQuery, setProjectQuery] = useState('')
  const [epicQuery, setEpicQuery] = useState('')
  const [sprintQuery, setSprintQuery] = useState('')
  const [selectedEpicDueDate, setSelectedEpicDueDate] = useState<string | null>(null)
  const [dueDateError, setDueDateError] = useState('')

  // Use the notification hook
  const { error: notifyError } = useNotify()
  const { formatDate } = useDateTime()

  const [formData, setFormData] = useState({
    title: '',
    description: '',
    project: '',
    epic: '',
    sprint: '',
    priority: 'medium',
    dueDate: '',
    estimatedHours: '',
    storyPoints: '',
    tags: '',
    acceptanceCriteria: [] as string[]
  })

  const [newCriteria, setNewCriteria] = useState('')

  const filteredProjects = useMemo(() => {
    const query = projectQuery.trim().toLowerCase()
    if (!query) return [...projects].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
    return projects.filter(project => project.name.toLowerCase().includes(query)).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }))
  }, [projects, projectQuery])

  // Auth initialization - trigger data loading
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      fetchProjects()
    } else if (!authLoading && !isAuthenticated) {
      router.push('/login')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, isAuthenticated])

  const fetchProjects = async () => {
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
  }

  const fetchEpics = async (projectId: string) => {
    if (!projectId) {
      setEpics([])
      setSelectedEpicDueDate(null)
      return
    }

    try {
      const response = await fetch(`/api/epics?project=${encodeURIComponent(projectId)}&limit=100`)
      const data = await response.json()

      if (data.success && Array.isArray(data.data)) {
        setEpics(data.data)
        // If epics are loaded and current selection is "none", clear it
        if (formData.epic === 'none' && data.data.length > 0) {
          setFormData(prev => ({ ...prev, epic: '' }))
        }
        // If current epic is still in the list, update its dueDate
        if (formData.epic && formData.epic !== 'none') {
          const currentEpic = data.data.find((e: Epic) => e._id === formData.epic)
          if (currentEpic) {
            const formattedDueDate = formatDateForInput(currentEpic.dueDate)
            setSelectedEpicDueDate(formattedDueDate)
            validateDueDate(formData.dueDate, formattedDueDate || undefined)
          } else {
            setSelectedEpicDueDate(null)
            setDueDateError('')
          }
        }
      } else {
        setEpics([])
        setSelectedEpicDueDate(null)
      }
    } catch (err) {
      console.error('Failed to fetch epics:', err)
      setEpics([])
      setSelectedEpicDueDate(null)
    }
  }

  const formatDateForInput = (dateString?: string | null): string | null => {
    if (!dateString) return null
    const date = new Date(dateString)
    if (isNaN(date.getTime())) return null
    const year = date.getFullYear()
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const day = String(date.getDate()).padStart(2, '0')
    return `${year}-${month}-${day}`
  }

  const validateDueDate = (storyDueDate: string, epicDueDate?: string): boolean => {
    setDueDateError('')

    if (!storyDueDate) {
      return true
    }

    if (epicDueDate) {
      const storyDate = new Date(storyDueDate)
      const epicDate = new Date(epicDueDate)

      // Reset time to compare only dates
      storyDate.setHours(0, 0, 0, 0)
      epicDate.setHours(0, 0, 0, 0)

      if (storyDate > epicDate) {
        setDueDateError('Story Due Date cannot be later than the selected Epic\'s Due Date.')
        return false
      }
    }

    return true
  }

  const fetchSprints = async (projectId: string) => {
    if (!projectId) {
      setSprints([])
      return
    }

    try {
      const response = await fetch(`/api/sprints?project=${projectId}&status=planning,active`)
      const data = await response.json()
      if (data.success && Array.isArray(data.data)) {
        setSprints(data.data)
      } else {
        setSprints([])
      }
    } catch (err) {
      console.error('Failed to fetch sprints:', err)
      setSprints([])
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setDueDateError('')

    // Validate epic field - REQUIRED
    if (!formData.epic || formData.epic === 'none') {
      notifyError({ title: 'Validation Error', message: 'Please select an epic for this story' })
      setLoading(false)
      return
    }

    // Validate story points - REQUIRED
    if (!formData.storyPoints || formData.storyPoints.trim() === '') {
      notifyError({ title: 'Validation Error', message: 'Please enter story points for this story' })
      setLoading(false)
      return
    }

    const storyPointsNum = parseInt(formData.storyPoints)
    if (isNaN(storyPointsNum) || storyPointsNum < 1) {
      notifyError({ title: 'Validation Error', message: 'Story points must be a positive number' })
      setLoading(false)
      return
    }

    // Validate dueDate before submission
    if (formData.dueDate && selectedEpicDueDate) {
      if (!validateDueDate(formData.dueDate, selectedEpicDueDate)) {
        setLoading(false)
        return
      }
    }

    try {
      const response = await fetch('/api/stories', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ...formData,
          estimatedHours: formData.estimatedHours ? parseInt(formData.estimatedHours) : undefined,
          storyPoints: formData.storyPoints ? parseInt(formData.storyPoints) : undefined,
          tags: formData.tags ? formData.tags.split(',').map(tag => tag.trim()) : [],
          epic: formData.epic === 'none' ? undefined : formData.epic || undefined,
          sprint: formData.sprint === 'none' ? undefined : formData.sprint || undefined
        })
      })

      const data = await response.json()

      if (data.success) {
        router.push('/stories?success=story-created')
      } else {
        notifyError({ title: 'Failed to Create Story', message: data.error || 'Failed to create story' })
      }
    } catch (err) {
      notifyError({ title: 'Failed to Create Story', message: 'Failed to create story' })
    } finally {
      setLoading(false)
    }
  }

  const handleChange = (field: string, value: string) => {
    if (field === 'project') {
      fetchEpics(value)
      fetchSprints(value)
      setFormData(prev => ({
        ...prev,
        project: value,
        epic: '', // Clear epic and sprint when project changes:
        sprint: '', // both must belong to the story's project
      }))
      setSelectedEpicDueDate(null)
      setDueDateError('')
      return
    }

    if (field === 'epic') {
      const selectedEpic = epics.find(e => e._id === value)
      if (selectedEpic) {
        const formattedDueDate = formatDateForInput(selectedEpic.dueDate)
        setSelectedEpicDueDate(formattedDueDate)
        // Validate current dueDate against epic's dueDate
        if (formData.dueDate) {
          validateDueDate(formData.dueDate, formattedDueDate || undefined)
        }
      } else {
        setSelectedEpicDueDate(null)
        setDueDateError('')
      }
      setFormData(prev => ({
        ...prev,
        epic: value
      }))
      return
    }

    if (field === 'dueDate') {
      setFormData(prev => ({
        ...prev,
        dueDate: value
      }))
      // Validate against epic's dueDate if epic is selected
      if (selectedEpicDueDate) {
        validateDueDate(value, selectedEpicDueDate)
      }
      return
    }

    setFormData(prev => ({
      ...prev,
      [field]: value
    }))
  }

  const addCriteria = () => {
    if (newCriteria.trim()) {
      setFormData(prev => ({
        ...prev,
        acceptanceCriteria: [...prev.acceptanceCriteria, newCriteria.trim()]
      }))
      setNewCriteria('')
    }
  }

  const removeCriteria = (index: number) => {
    setFormData(prev => ({
      ...prev,
      acceptanceCriteria: prev.acceptanceCriteria.filter((_, i) => i !== index)
    }))
  }

  // Add required field validation
  const isFormValid = () => {
    const hasValidStoryPoints = !!formData.storyPoints && formData.storyPoints.trim() !== '' && !isNaN(parseInt(formData.storyPoints)) && parseInt(formData.storyPoints) >= 1

    return (
      !!formData.title.trim() &&
      !!formData.project &&
      !!formData.epic &&
      formData.epic !== 'none' &&
      !!formData.dueDate &&
      hasValidStoryPoints
    )
  }

  const handleBackNavigation = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back()
      return
    }
    router.push('/stories')
  }

  return (
    <MainLayout>
      <div className="space-y-6 overflow-x-hidden">
        <div className="flex items-center gap-3">
          <Button variant="ghost" onClick={handleBackNavigation} className="rounded-full h-9 w-9 p-0 text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="flex-1 min-w-0">
            <h1 className="text-[22px] font-semibold text-[var(--apple-label)] tracking-tight flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-blue-500 flex-shrink-0" />
              Create New Story
            </h1>
            <p className="text-[13px] text-[var(--apple-secondary-label)] mt-0.5">Create a new user story for your project</p>
          </div>
        </div>

        <Card className="rounded-[var(--apple-radius-xl)] border-[var(--apple-separator)] shadow-sm">
          <CardHeader className="border-b border-[var(--apple-separator)] px-6 py-4">
            <CardTitle className="text-[15px] font-semibold text-[var(--apple-label)]">Story Details</CardTitle>
            <CardDescription className="text-[13px] text-[var(--apple-secondary-label)]">Fill in the details for your new user story</CardDescription>
          </CardHeader>
          <CardContent className="px-6 py-5">
            <form onSubmit={handleSubmit} className="space-y-5">
              <div className="grid gap-5 md:grid-cols-2">
                <div className="space-y-4">
                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Project *</label>
                    <Select
                      value={formData.project}
                      onValueChange={(value) => handleChange('project', value)}
                      onOpenChange={open => { if (open) setProjectQuery(""); }}
                    >
                      <SelectTrigger className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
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
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Title *</label>
                    <Input
                      value={formData.title}
                      onChange={(e) => handleChange('title', e.target.value)}
                      placeholder="Enter story title"
                      className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Epic *</label>
                    <Select
                      value={formData.epic}
                      onValueChange={(value) => handleChange('epic', value)}
                      onOpenChange={open => {
                        if (open) setEpicQuery('')
                      }}
                      disabled={!formData.project}
                    >
                      <SelectTrigger className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder={!formData.project ? "Select project first" : "Select an epic"} />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        {Array.isArray(epics) && epics.length > 0 ? (
                          <div className="p-2">
                            <Input
                              value={epicQuery}
                              onChange={e => setEpicQuery(e.target.value)}
                              placeholder="Type to search epics"
                              className="mb-2"
                              onKeyDown={e => e.stopPropagation()}
                            />
                            <div className="max-h-56 overflow-y-auto">
                              {epics
                                .filter(epic =>
                                  !epicQuery.trim() ||
                                  epic.title.toLowerCase().includes(epicQuery.toLowerCase())
                                )
                                .sort((a, b) => (a.title || '').localeCompare(b.title || '', undefined, { sensitivity: 'base', numeric: true }))
                                .map(epic => (
                                  <SelectItem key={epic._id} value={epic._id}>
                                    {epic.title}
                                  </SelectItem>
                                ))}
                              {epics.filter(epic =>
                                !epicQuery.trim() ||
                                epic.title.toLowerCase().includes(epicQuery.toLowerCase())
                              ).length === 0 && (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">
                                    No matching epics
                                  </div>
                                )}
                            </div>
                          </div>
                        ) : (
                          <div className="px-2 py-1 text-sm text-muted-foreground">
                            No epics available. Please create an epic first.
                          </div>
                        )}
                      </SelectContent>
                    </Select>
                    {!formData.project && (
                      <p className="text-xs text-muted-foreground mt-1">Select a project to view available epics</p>
                    )}
                    {formData.project && epics.length === 0 && (
                      <p className="text-xs text-amber-600 dark:text-amber-400 mt-1">⚠️ No epics found for this project. Please create an epic before creating a story.</p>
                    )}
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Sprint</label>
                    <Select
                      value={formData.sprint}
                      onValueChange={(value) => handleChange('sprint', value)}
                      onOpenChange={open => {
                        if (open) setSprintQuery('')
                      }}
                    >
                      <SelectTrigger className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder="Select a sprint" />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        {Array.isArray(sprints) && sprints.length > 0 ? (
                          <div className="p-2">
                            <Input
                              value={sprintQuery}
                              onChange={e => setSprintQuery(e.target.value)}
                              placeholder="Type to search sprints"
                              className="mb-2"
                              onKeyDown={e => e.stopPropagation()}
                            />
                            <div className="max-h-56 overflow-y-auto">
                              {sprints
                                .filter(sprint =>
                                  !sprintQuery.trim() ||
                                  sprint.name.toLowerCase().includes(sprintQuery.toLowerCase())
                                )
                                .sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true }))
                                .map(sprint => (
                                  <SelectItem key={sprint._id} value={sprint._id}>
                                    {sprint.name}
                                  </SelectItem>
                                ))}
                              {sprints.filter(sprint =>
                                !sprintQuery.trim() ||
                                sprint.name.toLowerCase().includes(sprintQuery.toLowerCase())
                              ).length === 0 && (
                                  <div className="px-2 py-1 text-sm text-muted-foreground">
                                    No matching sprints
                                  </div>
                                )}
                            </div>
                          </div>
                        ) : (
                          <SelectItem value="none">No Sprint</SelectItem>
                        )}
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Priority</label>
                    <Select value={formData.priority} onValueChange={(value) => handleChange('priority', value)}>
                      <SelectTrigger className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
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
                </div>

                <div className="space-y-4">

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Due Date *</label>
                    <Input
                      type="date"
                      value={formData.dueDate}
                      onChange={(e) => handleChange('dueDate', e.target.value)}
                      max={selectedEpicDueDate || undefined}
                      className={`mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px] ${dueDateError ? 'border-destructive' : ''}`}
                    />
                    {dueDateError && (
                      <p className="text-sm text-destructive mt-1">{dueDateError}</p>
                    )}
                    {selectedEpicDueDate && !dueDateError && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Epic Due Date: {formatDate(selectedEpicDueDate + 'T00:00:00')}
                      </p>
                    )}
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Estimated Hours</label>
                    <Input
                      type="number"
                      value={formData.estimatedHours}
                      onChange={(e) => handleChange('estimatedHours', e.target.value)}
                      placeholder="Enter estimated hours"
                      className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                    />
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Story Points *</label>
                    <Select value={formData.storyPoints} onValueChange={(value) => handleChange('storyPoints', value)}>
                      <SelectTrigger className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder="Select story points" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="1">1</SelectItem>
                        <SelectItem value="2">2</SelectItem>
                        <SelectItem value="3">3</SelectItem>
                        <SelectItem value="5">5</SelectItem>
                        <SelectItem value="8">8</SelectItem>
                        <SelectItem value="13">13</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Tags</label>
                    <Input
                      value={formData.tags}
                      onChange={(e) => handleChange('tags', e.target.value)}
                      placeholder="Enter tags separated by commas"
                      className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Description</label>
                <Textarea
                  value={formData.description}
                  onChange={(e) => handleChange('description', e.target.value)}
                  placeholder="Enter story description"
                  rows={4}
                  className="mt-1.5 rounded-[var(--apple-radius-lg)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px] resize-none"
                />
              </div>

              <div>
                <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Acceptance Criteria</label>
                <div className="space-y-2 mt-1.5">
                  <div className="flex gap-2 min-w-0">
                    <Input
                      value={newCriteria}
                      onChange={(e) => setNewCriteria(e.target.value)}
                      placeholder="Enter acceptance criteria"
                      onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addCriteria())}
                      className="flex-1 min-w-0 h-9 rounded-[var(--apple-radius-pill)] text-[14px]"
                    />
                    <Button type="button" onClick={addCriteria} size="sm" disabled={newCriteria.trim() === ''} className="flex-shrink-0 rounded-full h-9 px-4">
                      <Plus className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {formData.acceptanceCriteria.map((criteria, index) => (
                      <div key={index} className="flex items-center gap-1.5 px-3 py-1 bg-[var(--apple-quaternary-fill)] rounded-full border border-[var(--apple-separator)]">
                        <span className="text-sm truncate max-w-[200px] sm:max-w-none" title={criteria}>{criteria}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() => removeCriteria(index)}
                          className="h-5 w-5 p-0 flex-shrink-0 hover:bg-destructive/10 hover:text-destructive"
                        >
                          <X className="h-3 w-3" />
                        </Button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-5 mt-2 border-t border-[var(--apple-separator)]">
                <Button type="button" variant="outline" onClick={() => router.push('/stories')} className="rounded-full px-6 h-10 text-[14px] border-[var(--apple-separator)] font-medium w-full sm:w-auto">
                  Cancel
                </Button>
                <Button type="submit" disabled={loading || !isFormValid()} className="rounded-full px-6 h-10 text-[14px] bg-[var(--apple-system-blue-solid)] text-white hover:opacity-90 font-medium w-full sm:w-auto">
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                      Creating...
                    </>
                  ) : (
                    <>
                      <Save className="h-4 w-4 mr-2" />
                      Create Story
                    </>
                  )}
                </Button>
              </div>
            </form>
          </CardContent>
        </Card>
      </div>
    </MainLayout>
  )
}

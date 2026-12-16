'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { MainLayout } from '@/components/layout/MainLayout'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card'
import { Button } from '@/components/ui/Button'
import { Input } from '@/components/ui/Input'
import { Textarea } from '@/components/ui/textarea'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { useAuthContext } from '@/contexts/AuthContext'
import {
  ArrowLeft,
  Save,
  Loader2,
  Layers,
  Plus,
  X
} from 'lucide-react'
import { useNotify } from '@/lib/notify'

interface Project {
  _id: string
  name: string
  startDate?: Date
  endDate?: Date
}

export default function CreateEpicPage() {
  const { user, isAuthenticated, isLoading: authLoading } = useAuthContext()

  const router = useRouter()
  const { success: notifySuccess, error: notifyError } = useNotify()
  const [loading, setLoading] = useState(false)
  const [projects, setProjects] = useState<Project[]>([])
  const [projectQuery, setProjectQuery] = useState("");

  const [formData, setFormData] = useState({
    name: '',
    description: '',
    project: '',
    assignedTo: '',
    priority: 'medium',
    dueDate: '',
    estimatedHours: '',
    labels: [] as string[]
  })
  const [newLabel, setNewLabel] = useState('')


  // Auth initialization - trigger data loading
  useEffect(() => {
    if (!authLoading && isAuthenticated) {
      fetchProjects()
    } else if (!authLoading && !isAuthenticated) {
      router.push('/login')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, isAuthenticated])

  // Clear due date if it's outside the valid range when project changes
  useEffect(() => {
    if (formData.project && formData.dueDate) {
      const dateRange = getValidDateRange()
      if (dateRange) {
        const selectedDate = new Date(formData.dueDate)
        const isBeforeMin = dateRange.minDate && selectedDate < dateRange.minDate
        const isAfterMax = dateRange.maxDate && selectedDate > dateRange.maxDate

        if (isBeforeMin || isAfterMax) {
          setFormData(prev => ({ ...prev, dueDate: '' }))
        }
      }
    }
  }, [formData.project])

  const fetchProjects = async () => {
    try {
      const response = await fetch('/api/projects?fields=name,startDate,endDate')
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

  const addLabel = () => {
    if (newLabel.trim() && !formData.labels.includes(newLabel.trim())) {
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

  // Calculate valid date range for due date based on selected project
  const getValidDateRange = () => {
    const selectedProject = projects.find(p => p._id === formData.project)
    if (!selectedProject) return null

    let minDate = null
    let maxDate = null

    // If project has start date, due date should be on or after project start
    if (selectedProject.startDate) {
      minDate = new Date(selectedProject.startDate)
      minDate.setHours(0, 0, 0, 0)
    }

    // If project has end date, due date should be on or before project end
    if (selectedProject.endDate) {
      maxDate = new Date(selectedProject.endDate)
      maxDate.setHours(23, 59, 59, 999)
    }

    return { minDate, maxDate }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)

    try {
      const response = await fetch('/api/epics', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          ...formData,
          title: formData.name?.trim() || undefined,
          estimatedHours: formData.estimatedHours ? parseInt(formData.estimatedHours) : undefined,
          labels: formData.labels
        })
      })

      const data = await response.json()

      if (data.success) {
        notifySuccess({ title: 'Epic created successfully' })
        router.push('/epics?created=1')
      } else {
        notifyError({ title: data.error || 'Failed to create epic' })
      }
    } catch (err) {
      notifyError({ title: 'Failed to create epic' })
    } finally {
      setLoading(false)
    }
  }

  const handleChange = (field: string, value: string) => {
    setFormData(prev => ({
      ...prev,
      [field]: value
    }))
  }

  // Required field validation for Epic
  const isFormValid = () => {
    return (
      !!formData.name.trim() &&
      !!formData.project &&
      !!formData.dueDate
    );
  };

  const handleBackNavigation = () => {
    if (typeof window !== 'undefined' && window.history.length > 1) {
      router.back()
      return
    }
    router.push('/epics')
  }

  return (
    <MainLayout>
      <div className="space-y-6 overflow-x-hidden">
        <div className="flex items-center gap-3">
          <Button variant="ghost" onClick={handleBackNavigation} className="rounded-full h-9 w-9 p-0 text-[var(--apple-secondary-label)] hover:text-[var(--apple-label)] hover:bg-[var(--apple-quaternary-fill)]">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <h1 className="text-[22px] font-semibold text-[var(--apple-label)] tracking-tight flex items-center gap-2">
              <Layers className="h-5 w-5 text-purple-500 flex-shrink-0" />
              Create New Epic
            </h1>
            <p className="text-[13px] text-[var(--apple-secondary-label)] mt-0.5">Create a new epic for your project</p>
          </div>
        </div>

        <Card className="overflow-x-hidden rounded-[var(--apple-radius-xl)] border-[var(--apple-separator)] shadow-sm">
          <CardHeader className="border-b border-[var(--apple-separator)] px-6 py-4">
            <CardTitle className="text-[15px] font-semibold text-[var(--apple-label)]">Epic Details</CardTitle>
            <CardDescription className="text-[13px] text-[var(--apple-secondary-label)]">Fill in the details for your new epic</CardDescription>
          </CardHeader>
          <CardContent className="px-6 py-5">
            <form onSubmit={handleSubmit} className="space-y-5">
              <div className="grid gap-5 md:grid-cols-2">
                <div className="space-y-4">
                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Name *</label>
                    <Input
                      value={formData.name}
                      onChange={(e) => handleChange('name', e.target.value)}
                      placeholder="Enter epic name"
                      className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                      required
                    />
                  </div>

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Project *</label>
                    <Select
                      value={formData.project}
                      onValueChange={(value) => handleChange('project', value)}
                      onOpenChange={open => { if (open) setProjectQuery(""); }}
                    >
                      <SelectTrigger className="mt-1.5 w-full h-10 rounded-[var(--apple-radius-pill)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px]">
                        <SelectValue placeholder="Select a project" />
                      </SelectTrigger>
                      <SelectContent className="z-[10050] p-0">
                        <div className="p-2">
                          <Input
                            value={projectQuery}
                            onChange={e => setProjectQuery(e.target.value)}
                            placeholder="Type to search projects"
                            className="mb-2"
                          />
                          <div className="max-h-56 overflow-y-auto">
                            {projects.filter(p => !projectQuery.trim() || p.name.toLowerCase().includes(projectQuery.toLowerCase())).sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base', numeric: true })).map((project) => (
                              <SelectItem key={project._id} value={project._id}>
                                <span className="truncate block max-w-[200px]" title={project.name}>
                                  {project.name}
                                </span>
                              </SelectItem>
                            ))}
                            {projects.filter(p => !projectQuery.trim() || p.name.toLowerCase().includes(projectQuery.toLowerCase())).length === 0 && (
                              <div className="px-2 py-1 text-sm text-muted-foreground">No matching projects</div>
                            )}
                          </div>
                        </div>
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

                  <div>
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Due Date *</label>
                    <Input
                      type="date"
                      value={formData.dueDate}
                      onChange={(e) => handleChange('dueDate', e.target.value)}
                      className="mt-1.5 h-10 rounded-[var(--apple-radius-pill)] text-[14px]"
                      min={(() => {
                        const minDate = getValidDateRange()?.minDate;
                        if (minDate) {
                          const nextDay = new Date(minDate);
                          nextDay.setDate(nextDay.getDate() + 1);
                          return nextDay.toISOString().split('T')[0];
                        }
                        return undefined;
                      })()}
                      max={getValidDateRange()?.maxDate?.toISOString().split('T')[0]}
                      required
                    />
                    {formData.project && getValidDateRange() && (
                      <p className="text-xs text-muted-foreground mt-1">
                        Due date must be within the selected project's date range
                      </p>
                    )}
                  </div>
                </div>

                <div className="space-y-4">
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
                    <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Labels</label>
                    <div className="space-y-2">
                      <div className="flex space-x-2 mt-1.5">
                        <Input
                          value={newLabel}
                          onChange={(e) => setNewLabel(e.target.value)}
                          placeholder="Enter label"
                          onKeyPress={(e) => e.key === 'Enter' && (e.preventDefault(), addLabel())}
                          className="h-9 rounded-[var(--apple-radius-pill)] text-[14px]"
                        />
                        <Button type="button" onClick={addLabel} size="sm" disabled={newLabel.trim() === ''} className="rounded-full h-9 px-4">
                          <Plus className="h-4 w-4" />
                        </Button>
                      </div>
                      {formData.labels.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {formData.labels.map((label, index) => (
                            <div
                              key={index}
                              className="inline-flex items-center gap-1.5 bg-[var(--apple-quaternary-fill)] border border-[var(--apple-separator)] px-3 py-1 rounded-full text-[13px]"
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
                </div>
              </div>

              <div>
                <label className="text-[13px] font-medium text-[var(--apple-secondary-label)]">Description</label>
                <Textarea
                  value={formData.description}
                  onChange={(e) => handleChange('description', e.target.value)}
                  placeholder="Enter epic description"
                  rows={4}
                  className="mt-1.5 rounded-[var(--apple-radius-lg)] border-[var(--apple-separator)] bg-[var(--apple-quaternary-fill)] text-[14px] resize-none"
                />
              </div>

              <div className="flex flex-col sm:flex-row justify-end gap-2 pt-5 mt-2 border-t border-[var(--apple-separator)]">
                <Button type="button" variant="outline" onClick={() => router.push('/epics')} className="rounded-full px-6 h-10 text-[14px] border-[var(--apple-separator)] font-medium w-full sm:w-auto">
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
                      Create Epic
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

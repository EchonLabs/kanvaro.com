'use client'

import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { useNotify } from '@/lib/notify'
import { usePermissions } from '@/lib/permissions/permission-context'
import { Permission } from '@/lib/permissions/permission-definitions'
import type { TaskCategory } from '@/lib/task-categories'

interface LoadDefaultCategoriesButtonProps {
  projectId: string
  onLoaded: (categories: TaskCategory[]) => void
}

// Shown when a project has no task categories; PMs/admins and project QA can add defaults.
export default function LoadDefaultCategoriesButton({ projectId, onLoaded }: LoadDefaultCategoriesButtonProps) {
  const { success: notifySuccess, error: notifyError } = useNotify()
  const { hasPermission } = usePermissions()
  const [loading, setLoading] = useState(false)

  const canAddDefaults =
    hasPermission(Permission.PROJECT_UPDATE, projectId) ||
    hasPermission(Permission.TASK_EDIT_ASSIGNED_PROJECTS)

  const handleClick = async () => {
    setLoading(true)
    try {
      const response = await fetch(`/api/projects/${projectId}/task-categories`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ defaults: true })
      })
      const data = await response.json()
      if (!response.ok || !data.success) throw new Error(data.error || 'Failed to add default categories')
      onLoaded(data.data)
      notifySuccess({ title: 'Categories Added', message: 'Default task categories were added to this project' })
    } catch (err) {
      notifyError({ title: 'Failed to Add Categories', message: err instanceof Error ? err.message : 'Failed to add default categories' })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
      <span>This project has no task categories.</span>
      {canAddDefaults ? (
        <Button type="button" variant="outline" size="sm" className="h-7 px-2 text-xs" onClick={handleClick} disabled={loading}>
          {loading && <Loader2 className="h-3.5 w-3.5 mr-1 animate-spin" />}
          Add default categories
        </Button>
      ) : (
        <span>Ask a project manager to add them.</span>
      )}
    </div>
  )
}

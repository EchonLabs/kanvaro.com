/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import EditTaskPage from '../[id]/edit/page'

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn() }
const mockParams = { id: 'task-1' }
const mockAuth = { user: { id: 'member-1' }, isAuthenticated: true, isLoading: false }
const mockBreadcrumb = { setItems: jest.fn() }
const mockNotify = { success: jest.fn(), error: jest.fn() }

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => mockParams
}))
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => mockAuth }))
jest.mock('@/contexts/BreadcrumbContext', () => ({ useBreadcrumb: () => mockBreadcrumb }))
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>
}))
jest.mock('@/components/ui/RichTextEditor', () => ({ RichTextEditor: () => null }))
jest.mock('@/components/ui/AttachmentList', () => ({ AttachmentList: () => null }))
jest.mock('@/components/tasks/SubtasksEditor', () => ({ SubtasksEditor: () => null }))
jest.mock('@/components/tasks/TaskDependencies', () => ({
  TaskDependencies: () => null,
  syncTaskDependencies: jest.fn()
}))
jest.mock('@/components/tasks/TaskCategoryManagerModal', () => () => null)
jest.mock('@/components/tasks/LoadDefaultCategoriesButton', () => () => null)
jest.mock('@/lib/permissions/permission-components', () => ({ PermissionGate: () => null }))

const member = { _id: 'member-1', firstName: 'Ann', lastName: 'Lee', email: 'ann@example.test' }

it('keeps a removed assignee listed once the project members have loaded', async () => {
  const task = {
    _id: 'task-1',
    title: 'Shared task',
    status: 'todo',
    priority: 'medium',
    type: 'task',
    category: 'general',
    project: { _id: 'project-1', name: 'P' },
    assignedTo: [
      { _id: 'entry-1', user: member },
      {
        _id: 'entry-2',
        user: { _id: 'removed-1', firstName: 'Deleted', lastName: 'user', email: '', deleted: true }
      }
    ]
  }
  global.fetch = jest.fn(async (url: any) => {
    const path = String(url)
    const data = path.endsWith('/api/tasks/task-1')
      ? task
      : path.endsWith('/api/projects/project-1')
        ? { teamMembers: [{ memberId: member }] }
        : []
    return { ok: true, json: async () => ({ success: true, data }) } as any
  })

  render(<EditTaskPage />)
  // The member list has loaded once the billable default and members are applied.
  await waitFor(() =>
    expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('/api/projects/project-1'))
  )
  await new Promise((resolve) => setTimeout(resolve, 100))

  expect(screen.getByText('Ann Lee')).toBeTruthy()
  expect(screen.getByText('Deleted user')).toBeTruthy()

  fireEvent.click(screen.getAllByRole('button', { name: 'Remove assignee' })[1])
  expect(screen.queryByText('Deleted user')).toBeNull()
})

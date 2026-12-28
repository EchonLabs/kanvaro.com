/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import ProjectDetailPage from '../[id]/page'

const mockPush = jest.fn()
const mockReplace = jest.fn()
const mockBack = jest.fn()
const mockRouter = { push: mockPush, replace: mockReplace, back: mockBack }
let mockSearch = new URLSearchParams()
let mockCanUpdate = true
const mockNotify = { success: jest.fn(), error: jest.fn() }
const mockPermissions = {
  hasPermission: (permission: string) => mockCanUpdate || permission !== 'project:update',
  loading: false,
  permissions: { userRole: 'admin' },
}

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useParams: () => ({ id: 'p1' }),
  useSearchParams: () => mockSearch,
}))
jest.mock('@/lib/permissions/permission-context', () => ({ usePermissions: () => mockPermissions }))
jest.mock('@/lib/permissions/permission-components', () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => ({ user: { id: 'u1' } }) }))
jest.mock('@/hooks/useOrganization', () => ({ useOrganization: () => ({ organization: null }) }))
jest.mock('@/hooks/useOrgCurrency', () => ({ useOrgCurrency: () => ({ formatCurrency: String }) }))
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/components/providers/DateTimeProvider', () => ({
  useDateTime: () => ({ formatDate: (d: string) => d }),
}))
jest.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
jest.mock('@/components/test-management/TestSuiteTree', () => ({
  __esModule: true,
  default: ({ onSuiteDelete, onSuiteCreate }: { onSuiteDelete: (id: string, name: string) => void; onSuiteCreate: () => void }) => (
    <>
      <button onClick={() => onSuiteDelete('s1', 'Smoke tests')}>Delete Suite</button>
      <button onClick={() => onSuiteCreate()}>New suite</button>
    </>
  ),
}))
jest.mock('@/components/test-management/TestCaseList', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/test-management/TestSuiteForm', () => ({
  TestSuiteForm: ({ onSave }: { onSave: (data: { name: string }) => void }) => (
    <button onClick={() => onSave({ name: 'Smoke' })}>Save suite</button>
  ),
}))
jest.mock('@/components/test-management/TestSuiteDetailDialog', () => ({ TestSuiteDetailDialog: () => null }))
jest.mock('@/components/ui/ResponsiveDialog', () => ({
  ResponsiveDialog: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? <>{children}</> : null),
}))
jest.mock('@/components/tasks/CreateTaskModal', () => ({
  __esModule: true,
  default: ({ onRefreshTasks }: { onRefreshTasks: () => void }) => (
    <button onClick={onRefreshTasks}>Refresh after creating</button>
  ),
}))
jest.mock('@/components/tasks/BulkTaskUploadDialog', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/tasks/EditTaskModal', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/tasks/ViewTaskModal', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/tasks/TaskList', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/tasks/KanbanBoard', () => ({ __esModule: true, default: () => null }))
jest.mock('@/components/tasks/BacklogView', () => ({
  __esModule: true,
  default: ({ onDeleteTask }: { onDeleteTask: (id: string) => void }) => (
    <button onClick={() => onDeleteTask('t1')}>Delete task</button>
  ),
}))
jest.mock('@/components/projects/AddExpenseDialog', () => ({ AddExpenseDialog: () => null }))
jest.mock('@/components/projects/AddIncomeDialog', () => ({ AddIncomeDialog: () => null }))
jest.mock('@/components/projects/ProjectTeamTab', () => ({ ProjectTeamTab: () => null }))
jest.mock('@/components/projects/ProjectViewHeader', () => ({
  ProjectViewHeader: ({ onBack, onGoToTeam }: { onBack: () => void; onGoToTeam: () => void }) => (
    <>
      <button onClick={onBack}>Back</button>
      <button onClick={onGoToTeam}>View team</button>
    </>
  ),
}))
jest.mock('@/components/projects/ProjectInsightsTab', () => ({ ProjectInsightsTab: () => null }))
jest.mock('@/components/projects/ProjectLearningsTab', () => ({ ProjectLearningsTab: () => null }))
jest.mock('@/components/standup/StandupSettingsPanel', () => ({ StandupSettingsPanel: () => null }))

const baseProject = {
  _id: 'p1',
  name: 'Apollo',
  status: 'active',
  priority: 'medium',
  teamMembers: [],
  createdBy: { firstName: 'Ada', lastName: 'Lovelace' },
}

let project: Record<string, unknown> = baseProject
let deleteResponse: { ok: boolean; body: unknown }
let deletes: string[] = []
let failing: string[] = []

beforeEach(() => {
  mockSearch = new URLSearchParams()
  mockCanUpdate = true
  project = baseProject
  deleteResponse = { ok: true, body: { success: true } }
  deletes = []
  failing = []
  mockPush.mockClear()
  mockReplace.mockClear()
  mockBack.mockClear()
  mockNotify.success.mockClear()
  mockNotify.error.mockClear()
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      deletes.push(String(url))
      return { ok: deleteResponse.ok, json: async () => deleteResponse.body }
    }
    if (failing.includes(String(url))) {
      return { ok: false, json: async () => ({ success: false, error: 'Server error' }) }
    }
    const data = String(url) === '/api/projects/p1'
      ? project
      : String(url) === '/api/tasks?project=p1' ? [{ _id: 't1', title: 'Write docs' }] : []
    return { ok: true, json: async () => ({ success: true, data }) }
  }) as unknown as typeof fetch
})

const renderPage = async (tab?: string) => {
  if (tab) mockSearch = new URLSearchParams({ tab })
  render(<ProjectDetailPage />)
  await screen.findByRole('tablist')
}

describe('budget tab', () => {
  it('says no budget is set instead of showing NaN, and offers to set one', async () => {
    project = { ...baseProject, budget: { spent: 0, categories: {} } }
    await renderPage('budget')

    expect(screen.getByText('No budget set')).toBeTruthy()
    expect(document.body.textContent).not.toContain('NaN')

    fireEvent.click(screen.getByRole('button', { name: 'Set a budget' }))
    expect(mockPush).toHaveBeenCalledWith('/projects/create?edit=p1&step=3')
  })

  it('does not offer to set a budget without permission to edit the project', async () => {
    mockCanUpdate = false
    project = { ...baseProject, budget: { spent: 0, categories: {} } }
    await renderPage('budget')

    expect(screen.getByText('No budget set')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Set a budget' })).toBeNull()
  })

  it('still shows the amounts when a budget is set', async () => {
    project = { ...baseProject, budget: { total: 1000, spent: 250, categories: {} } }
    await renderPage('budget')

    expect(screen.getByText('$1,000.00')).toBeTruthy()
    expect(screen.getByText('$750.00')).toBeTruthy()
    expect(screen.queryByText('No budget set')).toBeNull()
  })
})

describe('section navigation', () => {
  it('names each tab by its section, without a step number', async () => {
    await renderPage()

    expect(screen.getByRole('tab', { name: 'Team' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Settings' })).toBeTruthy()
  })

  it('lets a small screen jump straight to any section', async () => {
    await renderPage()

    const picker = screen.getByRole('combobox', { name: 'Project section' }) as HTMLSelectElement
    expect(picker.value).toBe('overview')
    expect(within(picker).getAllByRole('option')).toHaveLength(screen.getAllByRole('tab').length)

    fireEvent.change(picker, { target: { value: 'settings' } })
    expect(mockReplace).toHaveBeenCalledWith('/projects/p1?tab=settings', { scroll: false })
  })

  it('steps to the previous and next section', async () => {
    await renderPage('team')

    fireEvent.click(screen.getByRole('button', { name: 'Previous section' }))
    expect(mockReplace).toHaveBeenLastCalledWith('/projects/p1?tab=overview', { scroll: false })

    fireEvent.click(screen.getByRole('button', { name: 'Next section' }))
    expect(mockReplace).toHaveBeenLastCalledWith('/projects/p1?tab=attachments', { scroll: false })
  })

  it('cannot step before the first section', async () => {
    await renderPage()

    const previous = screen.getByRole('button', { name: 'Previous section' }) as HTMLButtonElement
    expect(previous.disabled).toBe(true)
  })
})

describe('deleting a test suite', () => {
  const askToDelete = async () => {
    await renderPage('testing')
    fireEvent.click(screen.getByRole('button', { name: 'Delete Suite' }))
    return screen.findByRole('dialog', { name: 'Delete Test Suite' })
  }
  const press = async (dialog: HTMLElement, name: string) => {
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name }))
    })
  }

  it('asks first, naming the suite, and deletes nothing until confirmed', async () => {
    const dialog = await askToDelete()

    expect(dialog.textContent).toContain('Smoke tests')
    expect(deletes).toEqual([])
  })

  it('keeps the suite when cancelled', async () => {
    const dialog = await askToDelete()
    await press(dialog, 'Cancel')

    expect(deletes).toEqual([])
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('deletes and reports success once confirmed', async () => {
    const dialog = await askToDelete()
    await press(dialog, 'Delete')

    expect(deletes).toEqual(['/api/test-suites/s1'])
    expect(mockNotify.success).toHaveBeenCalledWith({ title: 'Test Suite deleted successfully.' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('tells the user why when the server refuses', async () => {
    deleteResponse = { ok: false, body: { error: 'Cannot delete test suite with child suites' } }
    const dialog = await askToDelete()
    await press(dialog, 'Delete')

    expect(mockNotify.error).toHaveBeenCalledWith({
      title: 'Failed to delete test suite.',
      message: 'Cannot delete test suite with child suites',
    })
  })
})

const click = async (name: string) => {
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name }))
  })
}

describe('leaving the page', () => {
  it('goes back to the project list, not to the tab viewed before', async () => {
    await renderPage('budget')
    await click('Back')

    expect(mockPush).toHaveBeenCalledWith('/projects')
    expect(mockBack).not.toHaveBeenCalled()
  })

  it('changes section from the header without adding history', async () => {
    await renderPage()
    await click('View team')

    expect(mockReplace).toHaveBeenCalledWith('/projects/p1?tab=team', { scroll: false })
    expect(mockPush).not.toHaveBeenCalled()
  })
})

it('does not offer report actions that do nothing', async () => {
  await renderPage('reports')

  expect(screen.queryByRole('button', { name: /export|schedule report/i })).toBeNull()
})

describe('money spent', () => {
  beforeEach(() => {
    project = {
      ...baseProject,
      budget: { total: 1000, spent: 100, categories: {} },
      stats: { budget: { total: 1000, actualSpend: 400, spent: 400 } },
    }
  })

  it('shows the same spend on the budget tab as on the overview card', async () => {
    await renderPage('budget')

    expect(screen.getByText('$400.00')).toBeTruthy()
    expect(screen.getByText('$600.00')).toBeTruthy()
    expect(screen.queryByText('$100.00')).toBeNull()
  })

  it.each([undefined, 'team'])('shows the budget card once, above the tabs (%s)', async (tab) => {
    await renderPage(tab)

    const card = screen.getByText('Project Budget Consumption')
    const tabs = screen.getByRole('tablist')
    expect(card.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('when something fails to load', () => {
  it.each([
    ['expenses', '/api/projects/p1/expenses', 'No expenses added yet'],
    ['income', '/api/projects/p1/income', 'No income added yet'],
  ])('says %s did not load, instead of showing none, and can retry', async (what, url, empty) => {
    project = { ...baseProject, budget: { total: 10, categories: {} }, settings: { allowExpenseTracking: true } }
    failing = [url]
    await renderPage('budget')

    await screen.findByText(`Couldn't load ${what}.`)
    expect(screen.queryByText(empty)).toBeNull()

    failing = []
    await click('Try again')
    expect(screen.getByText(empty)).toBeTruthy()
  })

  it('offers to retry when the project itself fails', async () => {
    failing = ['/api/projects/p1']
    render(<ProjectDetailPage />)
    await screen.findByText('Server error')

    failing = []
    await click('Try again')
    expect(await screen.findByRole('tablist')).toBeTruthy()
  })

  it('keeps the page up when a refresh in the background fails', async () => {
    await renderPage()
    failing = ['/api/projects/p1']
    await click('Refresh after creating')

    expect(screen.getByRole('tablist')).toBeTruthy()
    expect(mockNotify.error).toHaveBeenCalledWith({ title: 'Could not refresh the project.' })
  })
})

describe('when saving or deleting fails', () => {
  it('reports a task that could not be deleted', async () => {
    deleteResponse = { ok: false, body: { error: 'Not allowed' } }
    await renderPage('backlog')
    await click('Delete task')
    const dialog = await screen.findByRole('dialog', { name: 'Delete Task' })
    await act(async () => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }))
    })

    expect(mockNotify.error).toHaveBeenCalledWith({ title: 'Failed to delete task.', message: 'Not allowed' })
  })

  it('reports a test suite that could not be saved', async () => {
    await renderPage('testing')
    failing = ['/api/test-suites']
    await click('New suite')
    await click('Save suite')

    expect(mockNotify.error).toHaveBeenCalledWith({ title: 'Failed to save test suite.', message: 'Server error' })
  })
})

describe('attachments', () => {
  it('leads to where files and links are added', async () => {
    await renderPage('attachments')
    await click('Add files or links')

    expect(mockPush).toHaveBeenCalledWith('/projects/create?edit=p1&step=5')
    expect(screen.queryByText('No files uploaded yet')).toBeNull()
  })

  it('does not offer that without permission to edit the project', async () => {
    mockCanUpdate = false
    await renderPage('attachments')

    expect(screen.getByText('No attachments or links added yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /files or links/i })).toBeNull()
  })
})

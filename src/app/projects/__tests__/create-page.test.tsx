/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import CreateProjectPage from '../create/page'
import { requestLeave } from '@/lib/leave-guard'

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
let mockSearch = new URLSearchParams()
const mockAuth = { user: { id: 'u1', role: 'admin' }, isAuthenticated: true, isLoading: false }
const mockNotify = { success: jest.fn(), error: jest.fn() }
const mockOrganization = { organization: null }
let mockAllowed = true
const mockPermissions = { hasPermission: () => mockAllowed, loading: false, permissions: {} }

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearch,
}))
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => mockAuth }))
jest.mock('@/lib/permissions/permission-context', () => ({ usePermissions: () => mockPermissions }))
jest.mock('@/hooks/useOrganization', () => ({ useOrganization: () => mockOrganization }))
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/components/providers/DateTimeProvider', () => ({
  useDateTime: () => ({ formatDate: (d: string) => d }),
}))
jest.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: React.ReactNode }) => (
    <div>
      <a href="/dashboard">Dashboard link</a>
      {children}
    </div>
  ),
}))

const grace = { _id: 'm1', firstName: 'Grace', lastName: 'Hopper', email: 'grace@x.test', role: 'client' }
const liveProject = {
  _id: 'p1',
  name: 'Apollo',
  status: 'active',
  isDraft: false,
  priority: 'medium',
  teamMembers: [],
  attachments: [{ name: 'brief.pdf', url: '/u/brief.pdf', size: 10, type: 'application/pdf' }],
  externalLinks: { figma: ['https://figma.com/a'], documentation: ['https://docs.test/a'] },
}

let project: Record<string, unknown> = liveProject
let saves: Array<{ url: string; method: string; body: any }> = []
let loadFails = false
let orgRequiresApproval = true

beforeEach(() => {
  // jsdom has no layout, so it does not implement scrolling
  Element.prototype.scrollIntoView = jest.fn()
  mockSearch = new URLSearchParams()
  project = liveProject
  saves = []
  loadFails = false
  orgRequiresApproval = true
  mockAllowed = true
  mockRouter.push.mockClear()
  mockRouter.back.mockClear()
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PUT') {
      saves.push({ url: String(url), method: init.method, body: JSON.parse(String(init.body)) })
      return { ok: true, json: async () => ({ success: true, data: { _id: 'new1' } }) }
    }
    if (loadFails && String(url) === '/api/projects/p1') {
      return { ok: false, json: async () => ({ success: false }) }
    }
    if (String(url) === '/api/time-tracking/settings') {
      return { ok: true, json: async () => ({ settings: { requireApproval: orgRequiresApproval } }) }
    }
    const data = String(url) === '/api/projects/p1'
      ? project
      : String(url).startsWith('/api/members') ? { members: [grace] } : []
    return { ok: true, json: async () => ({ success: true, data }) }
  }) as unknown as typeof fetch
})

const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element)
  })
}
const button = (name: string | RegExp) => screen.getByRole('button', { name })
const queryButton = (name: string | RegExp) => screen.queryByRole('button', { name })

const openCreate = async () => {
  await act(async () => {
    render(<CreateProjectPage />)
  })
}
const openEdit = async (step = 1) => {
  mockSearch = new URLSearchParams({ edit: 'p1', step: String(step) })
  await act(async () => {
    render(<CreateProjectPage />)
  })
}
const typeName = (value = 'Zeus') =>
  fireEvent.change(screen.getByLabelText('Project Name *'), { target: { value } })

describe('saving as a draft', () => {
  it.each([1, 7])('is not offered for a live project (step %i)', async (step) => {
    await openEdit(step)

    expect(queryButton(/draft/i)).toBeNull()
  })

  it.each([1, 7])('can update a project that is still a draft (step %i)', async (step) => {
    project = { ...liveProject, status: 'draft', isDraft: true }
    await openEdit(step)

    expect(screen.getAllByRole('button', { name: 'Update Draft' })).toHaveLength(1)
  })

  it('saves a new project from the first step', async () => {
    await openCreate()
    typeName()
    await click(button('Save as Draft'))

    expect(saves).toHaveLength(1)
    expect(saves[0].method).toBe('POST')
    expect(saves[0].body).toMatchObject({ name: 'Zeus', status: 'draft', isDraft: true })
  })

  it('cannot be sent twice while the page is about to move on', async () => {
    await openCreate()
    typeName()
    await click(button('Save as Draft'))

    expect((button(/saving|save as draft/i) as HTMLButtonElement).disabled).toBe(true)
  })
})

describe('leaving with unsaved changes', () => {
  const unload = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }
  const dialog = () => screen.queryByRole('dialog', { name: 'Leave without saving?' })
  const followLink = () => click(screen.getByText('Dashboard link'))

  it('does not get in the way when nothing changed', async () => {
    await openEdit()
    await click(button('Back'))

    expect(dialog()).toBeNull()
    expect(mockRouter.back).toHaveBeenCalled()
    expect(unload()).toBe(false)
  })

  it('warns before the tab is closed or reloaded', async () => {
    await openCreate()
    typeName()

    expect(unload()).toBe(true)
  })

  it('asks before following a link, and stays when told to', async () => {
    await openCreate()
    typeName()
    await followLink()
    await click(within(dialog()!).getByRole('button', { name: 'Keep editing' }))

    expect(dialog()).toBeNull()
    expect(mockRouter.push).not.toHaveBeenCalled()
  })

  it('follows the link once leaving is confirmed', async () => {
    await openCreate()
    typeName()
    await followLink()
    await click(within(dialog()!).getByRole('button', { name: 'Leave' }))

    expect(mockRouter.push).toHaveBeenCalledWith('/dashboard')
  })

  it('asks for the Back button, the browser back button and the sidebar', async () => {
    await openCreate()
    typeName()
    const keep = () => click(within(dialog()!).getByRole('button', { name: 'Keep editing' }))

    await click(button('Back'))
    expect(mockRouter.back).not.toHaveBeenCalled()
    await keep()

    await act(async () => {
      window.dispatchEvent(new PopStateEvent('popstate'))
    })
    expect(dialog()).not.toBeNull()
    await keep()

    const proceed = jest.fn()
    act(() => requestLeave(proceed))
    expect(proceed).not.toHaveBeenCalled()
    expect(dialog()).not.toBeNull()
  })

  it('lets the user go without asking once the work is saved', async () => {
    await openCreate()
    typeName()
    await click(button('Save as Draft'))

    expect(unload()).toBe(false)
  })
})

describe('choosing a client', () => {
  it('offers each person as a button', async () => {
    await openEdit(4)
    await click(button('Add Client'))
    await click(button(/Grace Hopper/))

    expect(button('Remove client Grace Hopper')).toBeTruthy()
  })
})

describe('names for controls', () => {
  it('names the status and priority lists', async () => {
    await openCreate()

    expect(screen.getByRole('combobox', { name: 'Status' })).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Priority' })).toBeTruthy()
  })

  it('names every setting checkbox', async () => {
    await openEdit(6)

    for (const name of [
      'Billable Project',
      'Allow Time Tracking',
      'Allow Manual Time Submission',
      'Allow Expense Tracking',
      'Require Approval',
    ]) {
      expect(screen.getByRole('checkbox', { name })).toBeTruthy()
    }
  })

  it('names the file and link controls', async () => {
    await openEdit(5)

    for (const name of [
      'Add Figma link',
      'Add documentation URL',
      'Remove link https://figma.com/a',
      'Remove link https://docs.test/a',
      'Delete brief.pdf',
    ]) {
      expect(button(name)).toBeTruthy()
    }
    expect(screen.getByRole('link', { name: 'Open brief.pdf' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Download brief.pdf' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Figma Links' })).toBeTruthy()
    expect(screen.getByRole('textbox', { name: 'Documentation URLs' })).toBeTruthy()
  })

  it('names the team controls', async () => {
    project = { ...liveProject, teamMembers: [{ memberId: 'm1' }] }
    await openEdit(4)

    expect(button('Remove Grace Hopper')).toBeTruthy()
    expect(screen.getByRole('spinbutton', { name: 'Hourly rate for Grace Hopper' })).toBeTruthy()

    await click(button('Add Members'))
    expect(button('Close member search')).toBeTruthy()
    expect(screen.getByRole('combobox', { name: 'Select Member' })).toBeTruthy()
  })
})

const goToTab = async (name: RegExp) => {
  await act(async () => {
    fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 })
  })
}
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } })

describe('step navigation', () => {
  it('has one row of steps, with the open one selected', async () => {
    await openEdit(3)

    expect(screen.getAllByRole('tablist')).toHaveLength(1)
    expect(screen.getByRole('tab', { name: /Budget/ }).getAttribute('aria-selected')).toBe('true')
    expect(screen.queryByText('Progress')).toBeNull()
    expect(screen.getByText('Step 3 of 7')).toBeTruthy()
  })

  it('lets phones jump to any step', async () => {
    await openEdit(1)
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'Step' }), { target: { value: '6' } })
    })

    expect(screen.getByRole('checkbox', { name: 'Billable Project' })).toBeTruthy()
  })

  it('does not skip past a missing name, and says why', async () => {
    await openCreate()
    await goToTab(/Team/)

    expect(screen.getByLabelText('Project Name *').getAttribute('aria-invalid')).toBe('true')
    expect(screen.getAllByRole('alert').map((a) => a.textContent).join(' ')).toContain(
      'Please fill in all required fields'
    )
  })
})

describe('saving an existing project', () => {
  it('can be done from any step', async () => {
    project = { ...liveProject, startDate: '2026-01-05' }
    await openEdit(1)
    await click(button('Update Project'))

    expect(saves).toHaveLength(1)
    expect(saves[0]).toMatchObject({ method: 'PUT', url: '/api/projects/p1' })
  })

  it('goes to the project afterwards', async () => {
    jest.useFakeTimers()
    await openCreate()
    typeName()
    await click(button('Save as Draft'))
    act(() => {
      jest.advanceTimersByTime(2000)
    })
    jest.useRealTimers()

    expect(mockRouter.push).toHaveBeenCalledWith('/projects/new1')
  })

  it('includes a link that was typed but not added', async () => {
    await openCreate()
    typeName()
    await goToTab(/Timeline/)
    type(/^Start Date/, '2026-01-05')
    await goToTab(/Attachments/)
    type('Figma Links', 'figma.com/new')
    await click(button('Save as Draft'))

    expect(saves[0].body.externalLinks.figma).toEqual(['https://figma.com/new'])
  })
})

describe('loading a project to edit', () => {
  it('offers no form, only a retry, when loading fails', async () => {
    loadFails = true
    await openEdit(1)

    expect(screen.queryByLabelText('Project Name *')).toBeNull()
    expect(queryButton('Next')).toBeNull()

    loadFails = false
    await click(button('Try again'))

    expect((screen.getByLabelText('Project Name *') as HTMLInputElement).value).toBe('Apollo')
  })

  it('refuses people who may not edit', async () => {
    mockAllowed = false
    await openEdit(1)

    expect(screen.getByText('You don\u2019t have permission to edit this project.')).toBeTruthy()
    expect(screen.queryByLabelText('Project Name *')).toBeNull()
  })

  it('refuses people who may not create', async () => {
    mockAllowed = false
    await openCreate()

    expect(screen.getByText('You don\u2019t have permission to create projects.')).toBeTruthy()
  })

  it('lists members who are no longer active, so they can be removed', async () => {
    project = {
      ...liveProject,
      teamMembers: [{ memberId: { _id: 'gone', firstName: 'Alan', lastName: 'Turing', email: 'alan@x.test' } }],
    }
    await openEdit(4)

    expect(screen.getByText('Inactive')).toBeTruthy()
    await click(button('Remove Alan Turing'))
    expect(queryButton('Remove Alan Turing')).toBeNull()
  })
})

describe('review', () => {
  it('shows the files and links', async () => {
    await openEdit(7)

    expect(screen.getByText('brief.pdf')).toBeTruthy()
    expect(screen.getByText('https://figma.com/a')).toBeTruthy()
    expect(screen.getByText('https://docs.test/a')).toBeTruthy()
  })

  it('speaks of updating when editing, without filler checks', async () => {
    await openEdit(7)

    expect(screen.getByText('Ready to update?')).toBeTruthy()
    expect(screen.queryByText('Budget allocation set')).toBeNull()
    expect(screen.queryByText('Budget Distribution')).toBeNull()
  })
})

describe('budget', () => {
  it('rejects a negative amount', async () => {
    await openEdit(3)
    type('Total Budget', '-5')
    await click(button('Next'))

    expect(screen.getByText('Budget cannot be negative')).toBeTruthy()
    expect(screen.getByRole('tab', { name: /Budget/ }).getAttribute('aria-selected')).toBe('true')
  })
})

describe('negative amounts', () => {
  const rateError = 'Hourly rate cannot be negative'
  const budgetError = 'Budget cannot be negative'
  const rate = () => screen.getByLabelText('Hourly rate for Grace Hopper')
  const currentStep = () => (screen.getByRole('combobox', { name: 'Step' }) as HTMLSelectElement).value
  const goTo = async (step: number) => {
    await act(async () => {
      fireEvent.change(screen.getByRole('combobox', { name: 'Step' }), { target: { value: String(step) } })
    })
  }
  const openWithNegativeRate = async () => {
    project = { ...liveProject, startDate: '2026-01-05', teamMembers: [{ memberId: 'm1' }] }
    await openEdit(4)
    fireEvent.change(rate(), { target: { value: '-5' } })
  }

  it('explains a negative member rate beside the field and stays on the Team step', async () => {
    await openWithNegativeRate()
    await click(button('Next'))

    expect(currentStep()).toBe('4')
    expect(screen.getByText(rateError)).toBeTruthy()
    expect(rate().getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText(budgetError)).toBeNull()
  })

  it('opens the Team step on saving when the bad value is a member rate', async () => {
    await openWithNegativeRate()
    await goTo(1)
    await click(button('Update Project'))

    expect(currentStep()).toBe('4')
    expect(screen.getByText(rateError)).toBeTruthy()
    expect(screen.queryByText(budgetError)).toBeNull()
    expect(saves).toHaveLength(0)
  })

  it('does not hold up the Budget step because of a member rate', async () => {
    await openWithNegativeRate()
    await goTo(3)
    await click(button('Next'))

    expect(currentStep()).toBe('4')
  })

  it('drops the budget message as soon as the value is corrected', async () => {
    project = { ...liveProject, startDate: '2026-01-05' }
    await openEdit(3)
    type('Total Budget', '-5')
    await goTo(1)
    await click(button('Update Project'))

    expect(currentStep()).toBe('3')
    expect(screen.getByText(budgetError)).toBeTruthy()

    type('Total Budget', '5')
    expect(screen.queryByText(budgetError)).toBeNull()
  })
})

describe('approval when the organisation has it turned off', () => {
  beforeEach(() => {
    orgRequiresApproval = false
    project = { ...liveProject, startDate: '2026-01-05', settings: { requireApproval: true, notifications: {} } }
  })

  it('shows it as off on the Review step', async () => {
    await openEdit(7)

    expect(screen.getByText('Require Approval', { selector: 'span' }).parentElement?.textContent).toContain('No')
  })

  it('saves it as off and does not ask before leaving afterwards', async () => {
    await openEdit(1)
    await click(button('Update Project'))

    expect((saves[0].body.settings as { requireApproval: boolean }).requireApproval).toBe(false)
    // A reload in the moment before the redirect
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(false)
  })
})

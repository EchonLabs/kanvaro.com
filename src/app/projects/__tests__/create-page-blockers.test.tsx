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

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearch,
}))
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => mockAuth }))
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

beforeEach(() => {
  // jsdom has no layout, so it does not implement scrolling
  Element.prototype.scrollIntoView = jest.fn()
  mockSearch = new URLSearchParams()
  project = liveProject
  saves = []
  mockRouter.push.mockClear()
  mockRouter.back.mockClear()
  global.fetch = jest.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'POST' || init?.method === 'PUT') {
      saves.push({ url: String(url), method: init.method, body: JSON.parse(String(init.body)) })
      return { ok: true, json: async () => ({ success: true }) }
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

/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import ProjectsPage from '../page'

const mockPush = jest.fn()
const mockRouter = { push: mockPush, prefetch: jest.fn() }
const mockSearchParams = new URLSearchParams()
const mockAuth = { user: { role: 'admin' }, isAuthenticated: true, isLoading: false }
const mockNotify = { success: jest.fn(), error: jest.fn() }

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}))
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => mockAuth }))
jest.mock('@/hooks/useOrganization', () => ({ useOrganization: () => ({ organization: null }) }))
jest.mock('@/hooks/useOrgCurrency', () => ({ useOrgCurrency: () => ({ formatCurrency: String }) }))
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/components/providers/DateTimeProvider', () => ({
  useDateTime: () => ({ formatDate: (d: string) => d }),
}))
jest.mock('@/lib/permissions/permission-components', () => ({
  PermissionGate: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
jest.mock('@/components/ui/PageContent', () => ({
  PageContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))
jest.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const project = {
  _id: 'p1',
  name: 'Apollo',
  status: 'active',
  priority: 'medium',
  teamMembers: [],
  progress: { completionPercentage: 0, tasksCompleted: 0, totalTasks: 0 },
}

let requests: URLSearchParams[] = []

beforeEach(() => {
  jest.useFakeTimers()
  requests = []
  mockPush.mockClear()
  global.fetch = jest.fn(async (url: RequestInfo | URL) => {
    requests.push(new URLSearchParams(String(url).split('?')[1]))
    return { json: async () => ({ success: true, data: [project], pagination: { total: 13 } }) }
  }) as unknown as typeof fetch
})

afterEach(() => jest.useRealTimers())

const settle = () => act(async () => { await jest.advanceTimersByTimeAsync(400) })
const lastRequest = () => requests[requests.length - 1]
const search = (value: string) =>
  fireEvent.change(screen.getByPlaceholderText('Search projects...'), { target: { value } })

async function renderPage() {
  render(<ProjectsPage />)
  await settle()
}

describe.each(['grid', 'list'])('keyboard use in %s view', (view) => {
  beforeEach(async () => {
    await renderPage()
    if (view === 'list') fireEvent.click(screen.getByRole('button', { name: 'List view' }))
  })

  it('does not open the project when Enter is pressed on the options menu', () => {
    fireEvent.keyDown(screen.getByRole('button', { name: /options/i }), { key: 'Enter' })

    expect(mockPush).not.toHaveBeenCalled()
  })

  it('opens the project from a link that does not contain the options menu', () => {
    const link = screen.getByRole('link', { name: 'Apollo' })
    const menu = screen.getByRole('button', { name: /options/i })

    expect(link.getAttribute('href')).toBe('/projects/p1')
    expect(menu.closest('a, [role="button"]')).toBeNull()
  })
})

it('keeps the search and page when the window regains focus', async () => {
  await renderPage()
  search('apo')
  await settle()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  await settle()

  act(() => { window.dispatchEvent(new Event('focus')) })
  await settle()

  expect(lastRequest().get('search')).toBe('apo')
  expect(lastRequest().get('page')).toBe('2')
})

it('returns to page 1 when the search changes', async () => {
  await renderPage()
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }))
  await settle()
  const before = requests.length

  search('apo')
  await settle()

  expect(requests.slice(before).map((r) => `${r.get('search')}:${r.get('page')}`)).toEqual(['apo:1'])
})

describe('when loading fails', () => {
  const failRequests = () =>
    (global.fetch as jest.Mock).mockResolvedValue({
      json: async () => ({ success: false, error: 'Database unavailable' }),
    })

  it('shows an error instead of an empty list on first load', async () => {
    failRequests()
    await renderPage()

    expect(screen.getByRole('alert').textContent).toContain('load projects')
    expect(screen.queryByText('No projects yet')).toBeNull()
    expect(screen.queryByText('No matching projects')).toBeNull()
  })

  it('shows the error when the network request itself fails', async () => {
    ;(global.fetch as jest.Mock).mockRejectedValue(new Error('offline'))
    await renderPage()

    expect(screen.queryByRole('alert')).not.toBeNull()
  })

  it('loads the list again from "Try again"', async () => {
    const working = (global.fetch as jest.Mock).getMockImplementation()!
    failRequests()
    await renderPage()

    ;(global.fetch as jest.Mock).mockReset().mockImplementation(working)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await settle()

    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('link', { name: 'Apollo' })).toBeTruthy()
  })

  it('does not leave earlier results under a new search', async () => {
    await renderPage()
    failRequests()
    search('zzz')
    await settle()

    expect(screen.queryByRole('alert')).not.toBeNull()
    expect(screen.queryByRole('link', { name: 'Apollo' })).toBeNull()
    expect(screen.queryByText('13 projects')).toBeNull()
  })

  it('keeps the list when only a background refresh fails', async () => {
    await renderPage()
    failRequests()
    act(() => { window.dispatchEvent(new Event('focus')) })
    await settle()

    expect(screen.getByRole('link', { name: 'Apollo' })).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(mockNotify.error).toHaveBeenCalled()
  })
})

describe('counts and dates say what they are', () => {
  const detailed = {
    ...project,
    teamMembers: [{}],
    progress: { completionPercentage: 30, tasksCompleted: 1, totalTasks: 3 },
    endDate: '2027-01-01',
    budget: { total: 500, spent: 0, currency: 'USD' },
  }

  beforeEach(async () => {
    ;(global.fetch as jest.Mock).mockResolvedValue({
      json: async () => ({ success: true, data: [detailed], pagination: { total: 1 } }),
    })
    await renderPage()
  })

  const card = () => screen.getByRole('link', { name: 'Apollo' }).closest('.group')!.textContent

  it('labels every value on a grid card', () => {
    for (const label of ['30% complete', '1/3 tasks', '1 member', 'Budget 500', 'Ends 2027-01-01']) {
      expect(card()).toContain(label)
    }
    expect(card()).not.toContain('1 members')
  })

  it('labels progress and team size in a list row', () => {
    fireEvent.click(screen.getByRole('button', { name: 'List view' }))

    expect(card()).toContain('30% complete')
    expect(card()).toContain('1 member')
  })
})

describe('search box', () => {
  it('has a label of its own, not only a placeholder', async () => {
    await renderPage()

    expect(screen.getByLabelText('Search projects')).toBe(
      screen.getByPlaceholderText('Search projects...'),
    )
  })

  it('announces the number of results, including none', async () => {
    await renderPage()
    const status = screen.getByRole('status')
    expect(status.textContent).toBe('13 projects')

    ;(global.fetch as jest.Mock).mockResolvedValue({
      json: async () => ({ success: true, data: [], pagination: { total: 0 } }),
    })
    search('zzz')
    await settle()

    expect(status.textContent).toBe('0 projects')
  })
})

it('names every dropdown', async () => {
  await renderPage()

  for (const name of ['Filter by status', 'Filter by priority', 'Projects per page']) {
    expect(screen.getByRole('combobox', { name })).toBeTruthy()
  }
})

describe('while new results load', () => {
  type Reply = { json: () => Promise<unknown> }
  let pending: Array<(names: string[]) => Promise<void>>

  // Every request from here on stays open until the test answers it.
  const holdRequests = () => {
    pending = []
    ;(global.fetch as jest.Mock).mockImplementation(
      () =>
        new Promise<Reply>((resolve) => {
          pending.push((names) =>
            act(async () => {
              resolve({
                json: async () => ({
                  success: true,
                  data: names.map((name) => ({ ...project, _id: name, name })),
                  pagination: { total: names.length },
                }),
              })
            }),
          )
        }),
    )
  }

  const link = (name: string) => screen.queryByRole('link', { name })
  const results = (el: HTMLElement) => el.closest('[aria-busy]')!

  it('keeps the current results, marked busy, until the new ones arrive', async () => {
    await renderPage()
    holdRequests()
    search('bor')
    await settle()

    expect(results(link('Apollo')!).getAttribute('aria-busy')).toBe('true')

    await pending[0](['Borealis'])

    expect(link('Apollo')).toBeNull()
    expect(results(link('Borealis')!).getAttribute('aria-busy')).toBe('false')
  })

  it('keeps "No matching projects" on screen while the search changes', async () => {
    await renderPage()
    holdRequests()
    search('zz')
    await settle()
    await pending[0]([])

    search('zzz')
    await settle()

    expect(screen.queryByText('No matching projects')).not.toBeNull()
  })

  it('does not claim there are no projects while clearing a search', async () => {
    await renderPage()
    holdRequests()
    search('zz')
    await settle()
    await pending[0]([])

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    await settle()

    expect(screen.queryByText('No projects yet')).toBeNull()
  })

  it('ignores a slow response that arrives after a newer one', async () => {
    await renderPage()
    holdRequests()
    search('a')
    await settle()
    search('bor')
    await settle()

    await pending[1](['Borealis'])
    await pending[0](['Atlas'])

    expect(link('Borealis')).not.toBeNull()
    expect(link('Atlas')).toBeNull()
  })
})

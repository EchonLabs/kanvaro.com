/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen } from '@testing-library/react'
import CreateProjectPage from '../create/page'

const mockRouter = { push: jest.fn(), replace: jest.fn(), back: jest.fn() }
let mockSearchParams = new URLSearchParams({ edit: 'p1' })
const mockAuth = { user: { id: 'u1', role: 'admin' }, isAuthenticated: true, isLoading: false }
const mockNotify = { success: jest.fn(), error: jest.fn() }
const mockOrganization = { organization: null }

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockSearchParams,
}))
jest.mock('@/lib/permissions/permission-context', () => {
  const permissions = { hasPermission: () => true, loading: false, permissions: {} }
  return { usePermissions: () => permissions }
})
jest.mock('@/contexts/AuthContext', () => ({ useAuthContext: () => mockAuth }))
jest.mock('@/hooks/useOrganization', () => ({ useOrganization: () => mockOrganization }))
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
jest.mock('@/components/providers/DateTimeProvider', () => ({
  useDateTime: () => ({ formatDate: (d: string) => d }),
}))
jest.mock('@/components/layout/MainLayout', () => ({
  MainLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const stored = {
  _id: 'p1',
  name: 'Apollo',
  status: 'active',
  priority: 'medium',
  teamMembers: [],
  // Saved without a total budget
  budget: { spent: 0, categories: { materials: 0, overhead: 0 } },
}

beforeEach(() => {
  global.fetch = jest.fn(async (url: RequestInfo | URL) => ({
    ok: true,
    json: async () => ({
      success: true,
      data: String(url) === '/api/projects/p1' ? stored : String(url).startsWith('/api/members') ? { members: [] } : [],
    }),
  })) as unknown as typeof fetch
})

it('opens a project that has no total budget', async () => {
  render(<CreateProjectPage />)

  expect(await screen.findByDisplayValue('Apollo')).toBeTruthy()
})

it('opens on the step named in the link', async () => {
  mockSearchParams = new URLSearchParams({ edit: 'p1', step: '5' })
  render(<CreateProjectPage />)

  expect(await screen.findByText('Step 5 of 7')).toBeTruthy()
})

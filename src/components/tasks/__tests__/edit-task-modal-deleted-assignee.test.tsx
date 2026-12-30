/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import EditTaskModal from '../EditTaskModal'

jest.mock('@/lib/notify', () => {
  const notify = { success: jest.fn(), error: jest.fn() }
  return { useNotify: () => notify }
})
jest.mock('@/components/ui/RichTextEditor', () => ({ RichTextEditor: () => null }))
jest.mock('@/components/tasks/SubtasksEditor', () => ({ SubtasksEditor: () => null }))
jest.mock('@/components/tasks/TaskDependencies', () => ({
  TaskDependencies: () => null,
  syncTaskDependencies: jest.fn()
}))
jest.mock('@/components/tasks/TaskCategoryManagerModal', () => () => null)
jest.mock('../LoadDefaultCategoriesButton', () => () => null)
jest.mock('@/lib/permissions/permission-components', () => ({
  PermissionGate: () => null
}))

const member = { _id: 'member-1', firstName: 'Ann', lastName: 'Lee', email: 'ann@example.test' }
const task = {
  _id: 'task-1',
  title: 'Shared task',
  status: 'todo',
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

let saved: any

beforeEach(() => {
  saved = undefined
  global.fetch = jest.fn(async (url: any, init?: any) => {
    if (init?.method === 'PUT') saved = JSON.parse(init.body)
    const body = String(url).endsWith('/api/projects/project-1')
      ? { success: true, data: { teamMembers: [{ memberId: member }] } }
      : { success: true, data: [] }
    return { ok: true, json: async () => body } as any
  })
})

const open = async () => {
  render(<EditTaskModal isOpen onClose={jest.fn()} task={task} onTaskUpdated={jest.fn()} />)
  await screen.findByRole('button', { name: 'Remove Ann Lee' })
}

const submit = async () => {
  const button = screen.getByRole('button', { name: /update task|save/i })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
  await waitFor(() => expect(saved).toBeDefined())
  return saved.assignedTo.map((a: any) => a.user)
}

it('shows a removed assignee and keeps them on save', async () => {
  await open()
  expect(screen.getByRole('button', { name: 'Remove Deleted user' })).toBeTruthy()
  expect(await submit()).toEqual(['member-1', 'removed-1'])
})

it('lets a removed assignee be taken off the task', async () => {
  await open()
  fireEvent.click(screen.getByRole('button', { name: 'Remove Deleted user' }))
  expect(await submit()).toEqual(['member-1'])
})

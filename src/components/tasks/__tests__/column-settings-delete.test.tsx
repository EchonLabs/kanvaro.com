/** @jest-environment jsdom */
/**
 * Deleting a Kanban column moves its tasks first. If the tasks cannot be
 * counted or moved, the column must stay: its tasks would vanish from the board.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import ColumnSettingsModal from '../ColumnSettingsModal'

const mockNotify = { success: jest.fn(), error: jest.fn() }
jest.mock('@/lib/notify', () => ({ useNotify: () => mockNotify }))
// The destination list as a native select: Radix Select does not open in jsdom.
jest.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: any) => (
    <select aria-label="Move tasks to" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="">Select a column</option>
      {children}
    </select>
  ),
  SelectContent: ({ children }: any) => <>{children}</>,
  SelectItem: ({ value, children }: any) => <option value={value}>{children}</option>,
  SelectTrigger: () => null,
  SelectValue: () => null
}))

const columns = [
  { key: 'todo', title: 'To Do', order: 0 },
  { key: 'testing', title: 'Testing', order: 1 }
]

/** Every write the dialog makes, in order. */
let writes: string[]
let failMove: boolean
let failCount: boolean

beforeEach(() => {
  writes = []
  failMove = false
  failCount = false
  mockNotify.success.mockClear()
  mockNotify.error.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => {})
  let saved = columns.map((c) => c.key)
  const reply = (ok: boolean, body: unknown) =>
    ({ ok, status: ok ? 200 : 400, json: async () => body, text: async () => JSON.stringify(body) }) as any
  global.fetch = jest.fn(async (url: any, init?: any) => {
    if (init?.method === 'PUT') {
      saved = JSON.parse(init.body).settings.kanbanStatuses.map((c: any) => c.key)
      writes.push(`save ${saved.join(',')}`)
      return reply(true, { success: true })
    }
    if (init?.method === 'POST') {
      const to = JSON.parse(init.body).updates.status
      writes.push(`move ${to}`)
      // Like the real route: only a saved column can receive tasks.
      return failMove || !saved.includes(to)
        ? reply(false, { success: false, error: 'Status is not available' })
        : reply(true, { success: true })
    }
    return failCount
      ? reply(false, { success: false, error: 'Server error' })
      : reply(true, { success: true, data: [{ _id: 'task-1' }], pagination: { total: 1, totalPages: 1 } })
  })
})
afterEach(() => jest.restoreAllMocks())

const open = () =>
  render(<ColumnSettingsModal isOpen onClose={jest.fn()} projectId="p1" currentColumns={columns} onColumnsUpdated={jest.fn()} />)

const addColumn = (title: string, key: string) => {
  fireEvent.change(screen.getByPlaceholderText('e.g., In Review'), { target: { value: title } })
  fireEvent.change(screen.getByPlaceholderText('e.g., in_review'), { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: /add column/i }))
}

/** Opens the delete confirmation for "Testing" (the second row's trash button). */
const askToDeleteTesting = () => {
  const row = screen.getByDisplayValue('testing').closest('div.rounded-lg') as HTMLElement
  const buttons = row.querySelectorAll('button')
  fireEvent.click(buttons[buttons.length - 1])
}

const moveTo = async (key: string) => {
  fireEvent.change(await screen.findByLabelText('Move tasks to'), { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: /delete column/i }))
}

it('saves a new column before moving tasks into it, then deletes', async () => {
  open()
  addColumn('Review', 'review')
  askToDeleteTesting()
  await moveTo('review')
  await waitFor(() => expect(mockNotify.success).toHaveBeenCalled())
  expect(writes).toEqual(['save todo,testing,review', 'move review', 'save todo,review'])
})

it('moves tasks to a saved column without an extra save', async () => {
  open()
  askToDeleteTesting()
  await moveTo('todo')
  await waitFor(() => expect(mockNotify.success).toHaveBeenCalled())
  expect(writes).toEqual(['move todo', 'save todo'])
})

it('keeps the column when the tasks cannot be moved', async () => {
  failMove = true
  open()
  askToDeleteTesting()
  await moveTo('todo')
  await waitFor(() => expect(mockNotify.error).toHaveBeenCalled())
  expect(writes).toEqual(['move todo'])
  expect(screen.getByDisplayValue('testing')).toBeTruthy()
})

it('does not offer the delete when the tasks cannot be counted', async () => {
  failCount = true
  open()
  askToDeleteTesting()
  await waitFor(() => expect(mockNotify.error).toHaveBeenCalled())
  await waitFor(() => expect(screen.queryByRole('button', { name: /delete column/i })).toBeNull())
  expect(writes).toEqual([])
})

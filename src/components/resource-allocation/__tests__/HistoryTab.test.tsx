/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import { HistoryTab } from '@/components/resource-allocation/HistoryTab'

const entry = (id: string, status: string, over: Record<string, unknown> = {}) => ({
  id,
  date: '2026-09-30T10:32:00.000Z',
  member: { _id: 'u1', name: 'Dulmi Kaushalya' },
  changedBy: { _id: 'hr', name: 'Buddhini Perera', roleLabel: 'Human Resource' },
  project: { _id: 'p1', name: 'AVO' },
  previousPercent: 100,
  newPercent: 70,
  reason: 'Project workload change',
  status,
  ...over
})

const json = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: () => Promise.resolve(body) } as Response)

describe('HistoryTab', () => {
  it('renders Updated/Approved/Rejected statuses and paginates', async () => {
    const fetchMock = jest.fn((url: string) => {
      const page = new URL(url, 'http://x').searchParams.get('page')
      const items =
        page === '2'
          ? [entry('e4', 'updated', { member: { _id: 'u4', name: 'Kavindu Silva' } })]
          : [
              entry('e1', 'updated'),
              entry('e2', 'approved', { approvedBy: { _id: 'hr', name: 'Buddhini Perera' } }),
              entry('e3', 'rejected')
            ]
      return json({ success: true, data: { items, total: 13 } })
    })
    global.fetch = fetchMock as unknown as typeof fetch

    render(<HistoryTab />)

    expect(await screen.findByText('Updated')).toBeInTheDocument()
    expect(screen.getByText('Approved')).toBeInTheDocument()
    expect(screen.getByText('Rejected')).toBeInTheDocument()
    const row = screen.getAllByText('Dulmi Kaushalya')[0].closest('tr') as HTMLElement
    expect(within(row).getByText('Buddhini Perera')).toBeInTheDocument()
    expect(within(row).getByText('Human Resource')).toBeInTheDocument()
    expect(within(row).getByText('100%')).toBeInTheDocument()
    expect(within(row).getByText('70%')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(await screen.findByText('Kavindu Silva')).toBeInTheDocument()
  })

  it('shows avatars for the employee and the person who made the change, like the design', async () => {
    global.fetch = jest.fn(() => json({ success: true, data: { items: [entry('e1', 'updated')], total: 1 } })) as unknown as typeof fetch

    render(<HistoryTab />)

    const row = (await screen.findByText('Dulmi Kaushalya')).closest('tr') as HTMLElement
    expect(within(row).getByText('DK')).toBeInTheDocument()
    expect(within(row).getByText('BP')).toBeInTheDocument()
  })

  it('shows the approver’s note under the reason of a rejected entry', async () => {
    global.fetch = jest.fn(() =>
      json({ success: true, data: { items: [entry('e1', 'rejected', { note: 'Not this quarter' })], total: 1 } })
    ) as unknown as typeof fetch

    render(<HistoryTab />)

    expect(await screen.findByText('Note: Not this quarter')).toBeInTheDocument()
  })

  it('searches history', async () => {
    const fetchMock = jest.fn((_url: string) => json({ success: true, data: { items: [], total: 0 } }))
    global.fetch = fetchMock as unknown as typeof fetch

    render(<HistoryTab />)
    fireEvent.change(screen.getByPlaceholderText('Search history...'), { target: { value: 'avo' } })

    await waitFor(() =>
      expect(fetchMock.mock.calls.some(([url]) => String(url).includes('q=avo'))).toBe(true)
    )
    expect(await screen.findByText('No allocation changes yet.')).toBeInTheDocument()
  })

  it('stops paging at the history window and points to search', async () => {
    const fetchMock = jest.fn((url: string) => {
      const page = Number(new URL(url, 'http://x').searchParams.get('page'))
      return json({ success: true, data: { items: [entry(`e${page}`, 'updated')], total: 25000 } })
    })
    global.fetch = fetchMock as unknown as typeof fetch

    render(<HistoryTab />)

    // 10 per page: the server serves pages 1–1000 of the 25,000 records.
    expect(await screen.findByText('1 / 1000')).toBeInTheDocument()
    expect(screen.getByText('Showing the newest 10,000 records. Search to find older changes.')).toBeInTheDocument()
  })

  it('shows no window notice for a history that fits', async () => {
    global.fetch = jest.fn(() => json({ success: true, data: { items: [entry('e1', 'updated')], total: 13 } })) as unknown as typeof fetch

    render(<HistoryTab />)

    expect(await screen.findByText('1 / 2')).toBeInTheDocument()
    expect(screen.queryByText(/Search to find older changes/)).not.toBeInTheDocument()
  })
})

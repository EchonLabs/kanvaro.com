/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'

import { AllocationFilters, type FilterState } from '@/components/resource-allocation/AllocationFilters'

const EMPTY: FilterState = { q: '', role: '', project: '', status: '' }

describe('AllocationFilters', () => {
  it('hides Clear filters while nothing is filtered', () => {
    render(<AllocationFilters value={EMPTY} roles={[]} projects={[]} onChange={jest.fn()} />)

    expect(screen.queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument()
  })

  it('resets every filter at once', () => {
    const onChange = jest.fn()
    render(
      <AllocationFilters
        value={{ q: 'shal', role: 'Developer', project: '', status: 'over' }}
        roles={['Developer']}
        projects={[]}
        onChange={onChange}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(onChange).toHaveBeenCalledWith(EMPTY)
  })
})

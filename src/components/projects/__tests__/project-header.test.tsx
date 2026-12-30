/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen } from '@testing-library/react'
import { ProjectViewHeader } from '../ProjectViewHeader'
import { ProjectBudgetConsumptionCard } from '../ProjectBudgetConsumptionCard'

jest.mock('@/components/ui/GravatarAvatar', () => ({ GravatarAvatar: () => null }))

it('names the icon-only header buttons', () => {
  const noop = () => {}
  render(
    <ProjectViewHeader
      project={{ _id: 'p1', name: 'Apollo', status: 'active' }}
      onBack={noop}
      onAddTask={noop}
      onBulkUpload={noop}
      onEditProject={noop}
      onGoToTeam={noop}
      onGoToReports={noop}
      formatCurrency={String}
    />
  )

  for (const name of ['Edit project', 'View team', 'Reports and analytics']) {
    expect(screen.getByRole('button', { name })).toBeTruthy()
  }
})

it('shows how far over budget a project is, instead of zero remaining', () => {
  render(<ProjectBudgetConsumptionCard totalBudget={100} actualSpend={150} formatCurrency={String} />)

  expect(screen.getByText('-50')).toBeTruthy()
})

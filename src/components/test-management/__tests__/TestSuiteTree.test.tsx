/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import TestSuiteTree from '../TestSuiteTree'

const suite = { _id: 's1', name: 'Smoke tests', project: 'p1' }

beforeEach(() => {
  global.fetch = jest.fn(async () => ({
    json: async () => ({ success: true, data: [suite] }),
  })) as unknown as typeof fetch
})

const renderTree = async () => {
  const actions = {
    onSuiteView: jest.fn(),
    onSuiteCreate: jest.fn(),
    onSuiteEdit: jest.fn(),
    onSuiteDelete: jest.fn(),
  }
  render(<TestSuiteTree projectId="p1" {...actions} />)
  await screen.findByText('Smoke tests')
  return actions
}

const choose = async (item: string) => {
  const trigger = screen.getAllByRole('button').find((b) => b.getAttribute('aria-haspopup') === 'menu')!
  fireEvent.keyDown(trigger, { key: 'Enter' })
  fireEvent.click(await screen.findByRole('menuitem', { name: item }))
}

it.each([
  ['Delete Suite', 'onSuiteDelete'],
  ['Edit Suite', 'onSuiteEdit'],
  ['Add Child Suite', 'onSuiteCreate'],
] as const)('%s from the menu does not also open the suite', async (item, action) => {
  const actions = await renderTree()
  await choose(item)

  await waitFor(() => expect(actions[action]).toHaveBeenCalledTimes(1))
  expect(actions.onSuiteView).not.toHaveBeenCalled()
})

it('asks to delete only after focus is back on the menu button, so a dialog can take it', async () => {
  const actions = await renderTree()
  let focused: Element | null = null
  actions.onSuiteDelete.mockImplementation(() => { focused = document.activeElement })
  await choose('Delete Suite')

  await waitFor(() => expect(actions.onSuiteDelete).toHaveBeenCalledWith('s1', 'Smoke tests'))
  expect(focused!.getAttribute('aria-haspopup')).toBe('menu')
})

it('View Details opens the suite once', async () => {
  const actions = await renderTree()
  await choose('View Details')

  expect(actions.onSuiteView).toHaveBeenCalledTimes(1)
})

it('clicking the suite row still opens it', async () => {
  const actions = await renderTree()
  fireEvent.click(screen.getByText('Smoke tests'))

  expect(actions.onSuiteView).toHaveBeenCalledTimes(1)
})

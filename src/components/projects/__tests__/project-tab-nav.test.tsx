/**
 * @jest-environment jsdom
 */
import React from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { Tabs } from '@/components/ui/tabs'
import { ProjectTabNav } from '../ProjectTabNav'

const tabs = [
  { id: 'overview', label: 'Overview' },
  { id: 'team', label: 'Team' },
  { id: 'settings', label: 'Settings' },
]

// jsdom lays nothing out, so say how wide the row is and how much the text tabs need
let available = 0
let needed = 0
let onResize: () => void = () => {}

beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => available })
  Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => needed })
  global.ResizeObserver = class {
    constructor(callback: () => void) { onResize = callback }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver
})

const renderNav = (width: number) => {
  available = width
  needed = 500
  render(
    <Tabs value="team">
      <ProjectTabNav tabs={tabs} activeTab="team" onChange={jest.fn()} />
    </Tabs>
  )
}
const tab = (name: string) => screen.getByRole('tab', { name })

it('writes the section names when they fit on one row', () => {
  renderNav(600)

  expect(tab('Team').textContent).toBe('Team')
  expect(tab('Team').querySelector('svg')).toBeNull()
})

it('switches to named icons when the text does not fit', () => {
  renderNav(300)

  for (const { label } of tabs) {
    expect(tab(label).textContent).toBe('')
    expect(tab(label).querySelector('svg')).toBeTruthy()
  }
})

it('keeps the current section marked as selected in the icon row', () => {
  renderNav(300)

  expect(tab('Team').getAttribute('data-state')).toBe('active')
  expect(tab('Overview').getAttribute('data-state')).toBe('inactive')
})

it('shows the section name in a tooltip on an icon', async () => {
  renderNav(300)
  expect(screen.queryByRole('tooltip')).toBeNull()

  await act(async () => { fireEvent.focus(tab('Settings')) })

  expect(screen.getByRole('tooltip').textContent).toBe('Settings')
})

it('follows the space as the window or sidebar changes', () => {
  renderNav(600)

  available = 300
  act(() => onResize())
  expect(tab('Team').textContent).toBe('')

  available = 600
  act(() => onResize())
  expect(tab('Team').textContent).toBe('Team')
})

it('never wraps onto a second row', () => {
  renderNav(300)

  const list = screen.getByRole('tablist').className.split(' ')
  expect(list).toContain('flex-nowrap')
  expect(list).not.toContain('flex-wrap')
})

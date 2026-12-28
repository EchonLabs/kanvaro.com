'use client'

import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { TabsList, TabsTrigger } from '@/components/ui/tabs'

interface ProjectTabNavProps {
  tabs: { id: string; label: string }[]
  activeTab: string
  onChange: (tabId: string) => void
}

/**
 * Section navigation for a project. Must be rendered inside `<Tabs>`.
 * Wide screens show every tab, wrapping onto more rows rather than squeezing;
 * narrow screens get a picker with previous and next.
 */
export function ProjectTabNav({ tabs, activeTab, onChange }: ProjectTabNavProps) {
  const current = tabs.findIndex((tab) => tab.id === activeTab)
  const previous = tabs[current - 1]
  const next = tabs[current + 1]

  return (
    <>
      <div className="mt-2 flex items-center gap-2 sm:hidden">
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-11 w-11 shrink-0"
          aria-label="Previous section"
          disabled={!previous}
          onClick={() => previous && onChange(previous.id)}
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <select
          aria-label="Project section"
          value={activeTab}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-base font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {tabs.map((tab) => (
            <option key={tab.id} value={tab.id}>
              {tab.label}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="h-11 w-11 shrink-0"
          aria-label="Next section"
          disabled={!next}
          onClick={() => next && onChange(next.id)}
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </Button>
      </div>

      <TabsList className="mt-2 hidden h-auto w-full flex-wrap justify-start gap-1 rounded-2xl border border-border/60 bg-muted/40 p-1 shadow-sm sm:flex">
        {tabs.map((tab) => (
          <TabsTrigger
            key={tab.id}
            value={tab.id}
            className="rounded-xl px-3 py-2 text-sm text-muted-foreground data-[state=active]:ring-1 data-[state=active]:ring-border/60"
          >
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
    </>
  )
}

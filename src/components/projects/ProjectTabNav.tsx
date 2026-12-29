'use client'

import { useEffect, useRef, useState } from 'react'
import {
  BarChart3,
  BookOpen,
  CalendarClock,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Check,
  Circle,
  FlaskConical,
  Kanban,
  LayoutDashboard,
  Lightbulb,
  ListTodo,
  Paperclip,
  Settings,
  Users,
  Wallet,
  type LucideIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/Button'
import { TabsList, TabsTrigger } from '@/components/ui/tabs'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'

const ICONS: Record<string, LucideIcon> = {
  overview: LayoutDashboard,
  team: Users,
  attachments: Paperclip,
  budget: Wallet,
  tasks: CheckSquare,
  kanban: Kanban,
  standups: CalendarClock,
  backlog: ListTodo,
  testing: FlaskConical,
  reports: BarChart3,
  insights: Lightbulb,
  learnings: BookOpen,
  settings: Settings,
}

const TRIGGER_CLASS =
  'h-9 rounded-xl px-2 text-sm text-muted-foreground transition-colors data-[state=active]:ring-1 data-[state=active]:ring-border/60'

interface ProjectTabNavProps {
  tabs: { id: string; label: string; icon?: LucideIcon; done?: boolean }[]
  activeTab: string
  onChange: (tabId: string) => void
  /** Names the phone picker */
  pickerLabel?: string
}

/**
 * Section navigation for a project. Must be rendered inside `<Tabs>`.
 * The tabs always sit on one row: named when the names fit, otherwise icons with
 * a tooltip. Phones get a picker with previous and next.
 */
export function ProjectTabNav({
  tabs,
  activeTab,
  onChange,
  pickerLabel = 'Project section',
}: ProjectTabNavProps) {
  const current = tabs.findIndex((tab) => tab.id === activeTab)
  const previous = tabs[current - 1]
  const next = tabs[current + 1]

  // Measured rather than tied to screen widths: the room also depends on the
  // sidebar, and the number of tabs on the user's role
  const rowRef = useRef<HTMLDivElement>(null)
  const namesRef = useRef<HTMLDivElement>(null)
  const [iconsOnly, setIconsOnly] = useState(false)

  useEffect(() => {
    const row = rowRef.current
    const names = namesRef.current
    if (!row || !names) return

    const fit = () => setIconsOnly(names.scrollWidth > row.clientWidth)
    fit()

    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    observer.observe(names)
    return () => observer.disconnect()
  }, [tabs.length])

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
          aria-label={pickerLabel}
          value={activeTab}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 min-w-0 flex-1 rounded-xl border border-border bg-background px-3 text-base font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {tabs.map((tab) => (
            <option key={tab.id} value={tab.id}>
              {tab.done ? `${tab.label} ✓` : tab.label}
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

      <div ref={rowRef} className="mt-2 hidden sm:block">
        {/* Never shown: tells how wide the row would be with every name written out */}
        <div className="h-0 overflow-hidden" aria-hidden="true">
          <div ref={namesRef} className="flex w-max gap-1 border p-1">
            {tabs.map((tab) => (
              <span key={tab.id} className="whitespace-nowrap px-2 text-sm font-medium">
                {tab.done && <Check className="mr-1.5 inline h-4 w-4" />}
                {tab.label}
              </span>
            ))}
          </div>
        </div>

        <TooltipProvider delayDuration={200}>
          <TabsList className="flex h-auto w-full flex-nowrap gap-1 rounded-2xl border border-border/60 bg-muted/40 p-1 shadow-sm">
            {tabs.map((tab) => {
              if (!iconsOnly) {
                return (
                  <TabsTrigger key={tab.id} value={tab.id} className={`${TRIGGER_CLASS} flex-auto`}>
                    {tab.done && <Check className="mr-1.5 h-4 w-4 shrink-0 text-green-600" aria-hidden="true" />}
                    {tab.label}
                    {tab.done && <span className="sr-only"> (completed)</span>}
                  </TabsTrigger>
                )
              }

              const Icon = tab.icon ?? ICONS[tab.id] ?? Circle
              const name = tab.done ? `${tab.label} (completed)` : tab.label
              return (
                <Tooltip key={tab.id}>
                  {/* The span carries the tooltip, so its state does not overwrite the tab's */}
                  <TooltipTrigger asChild>
                    <span className="flex min-w-0 flex-1">
                      <TabsTrigger value={tab.id} aria-label={name} className={`${TRIGGER_CLASS} w-full`}>
                        <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
                        {tab.done && <Check className="h-3 w-3 shrink-0 self-start text-green-600" aria-hidden="true" />}
                      </TabsTrigger>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{name}</TooltipContent>
                </Tooltip>
              )
            })}
          </TabsList>
        </TooltipProvider>
      </div>
    </>
  )
}

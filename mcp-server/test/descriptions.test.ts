/**
 * Task 4.2: every tool description follows the same format and stays short, refers only to
 * tools that exist, and its example input is valid for that tool.
 */
import { describe, expect, it } from 'vitest'
import type { ToolDescription } from '../src/tools/descriptions.js'
import { DESCRIPTIONS, descriptionOf, formatDescription } from '../src/tools/descriptions.js'
import { criticalTools, readTools, tools, writeTools } from '../src/tools/index.js'

const entries = Object.entries(DESCRIPTIONS) as [keyof typeof DESCRIPTIONS, ToolDescription][]
const reads = new Set(readTools.map(t => t.name))
const writes = new Set(writeTools.map(t => t.name))
const criticals = new Set(criticalTools.map(t => t.name))

describe('tool descriptions', () => {
  it('cover the 29 read tools (28 of 4.3, team_overview of Phase 6) and every write tool built so far, and nothing else', () => {
    expect(reads.size).toBe(29)
    expect(entries.map(([n]) => n).sort()).toEqual([...reads, ...writes, ...criticals].sort())
  })

  it.each(entries)('%s follows the format', (name, d) => {
    expect(name).toMatch(/^[a-z][a-z0-9_]{0,63}$/)
    const verbs = reads.has(name) ? 'Lists|Gets|Shows|Searches' : criticals.has(name) ? 'Deletes|Removes|Starts|Completes|Changes' : 'Creates|Changes|Records|Adds|Links'
    expect(d.does).toMatch(new RegExp(`^(${verbs}) .+\\.$`))
    expect(d.when).toMatch(/^Use it .+\.$/)
    expect(d.cannot).toMatch(/^It cannot .+\.$/)
    for (const part of [d.does, d.when, d.cannot]) expect(part.length).toBeLessThanOrEqual(220)
    const text = formatDescription(d)
    expect(text.split('\n')).toHaveLength(4)
    expect(text.length).toBeLessThanOrEqual(650)
    expect(descriptionOf(name)).toBe(text)
  })

  it.each(entries)('%s mentions only tools that exist', (_name, d) => {
    const mentioned = `${d.does} ${d.when} ${d.cannot}`.match(/\b[a-z]+_(?:list|get|tasks|events|standup|health|create|update|estimate|comment|link|save)\b/g) ?? []
    for (const m of mentioned) expect(Object.keys(DESCRIPTIONS)).toContain(m)
  })

  it('uses the shared input names, never Kanvaro\'s own or identity fields', () => {
    for (const [name, d] of entries) {
      // A period filter is from/to; a write sets the item's own startDate / endDate.
      const banned = ['project', 'sprint', 'story', 'epic', 'assignedTo', 'organizationId', 'userId', ...(reads.has(name) ? ['startDate', 'endDate'] : [])]
      for (const key of Object.keys(d.example)) expect(banned, `${name}.${key}`).not.toContain(key)
    }
  })
})

describe('built tools', () => {
  it('use their reviewed description, with an example valid for their schema', () => {
    for (const tool of tools) {
      const d = (DESCRIPTIONS as Record<string, ToolDescription | undefined>)[tool.name]
      expect(d, `no description for ${tool.name} in descriptions.ts`).toBeDefined()
      if (!d) continue
      expect(tool.description, tool.name).toBe(formatDescription(d))
      expect(tool.schema.safeParse(d.example).success, `${tool.name} example`).toBe(true)
    }
  })

  it('write tools are marked as writes for the client, critical ones as destructive', () => {
    for (const tool of writeTools) expect(tool.annotations.readOnlyHint, tool.name).toBe(false)
    for (const tool of criticalTools) expect(tool.annotations, tool.name).toMatchObject({ readOnlyHint: false, destructiveHint: true })
  })
})

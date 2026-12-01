import type { Tool } from './define.js'
import { ceremonyTools } from './ceremonies.js'
import { organisationTools } from './organisation.js'
import { overviewTools } from './overview.js'
import { peopleTools } from './people.js'
import { timeTools } from './time.js'
import { workWriteTools } from './work-writes.js'
import { ceremonyWriteTools } from './ceremony-writes.js'
import { otherWriteTools } from './other-writes.js'
import { workTools } from './work.js'

/** The 28 read tools of task 4.3, in catalogue order by group. */
export const readTools: readonly Tool[] = [...workTools, ...ceremonyTools, ...overviewTools, ...organisationTools, ...peopleTools, ...timeTools]

/** Everyday write tools (task 5a). */
export const writeTools: readonly Tool[] = [...workWriteTools, ...ceremonyWriteTools, ...otherWriteTools]

export const tools: readonly Tool[] = [...readTools, ...writeTools]

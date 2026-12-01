import type { Tool } from './define.js'
import { ceremonyTools } from './ceremonies.js'
import { organisationTools } from './organisation.js'
import { overviewTools } from './overview.js'
import { peopleTools } from './people.js'
import { timeTools } from './time.js'
import { workTools } from './work.js'

/** The 28 read tools of task 4.3, in catalogue order by group. */
export const tools: readonly Tool[] = [...workTools, ...ceremonyTools, ...overviewTools, ...organisationTools, ...peopleTools, ...timeTools]

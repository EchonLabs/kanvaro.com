import type { Tool } from './define.js'
import { ceremonyTools } from './ceremonies.js'
import { organisationTools } from './organisation.js'
import { overviewTools } from './overview.js'
import { peopleTools } from './people.js'
import { timeTools } from './time.js'
import { teamTools } from './team.js'
import { workWriteTools } from './work-writes.js'
import { ceremonyWriteTools } from './ceremony-writes.js'
import { otherWriteTools } from './other-writes.js'
import { criticalWorkTools } from './critical-work.js'
import { criticalBulkTools } from './critical-bulk.js'
import { criticalCeremonyTools } from './critical-ceremonies.js'
import { criticalProjectTools } from './critical-projects.js'
import { criticalFinanceTools } from './critical-finance.js'
import { criticalTimeTools } from './critical-time.js'
import { criticalPeopleTools } from './critical-people.js'
import { criticalOrgTools } from './critical-org.js'
import { workTools } from './work.js'

/** The 28 read tools of task 4.3, in catalogue order by group, and the team overview (Phase 6). */
export const readTools: readonly Tool[] = [...workTools, ...ceremonyTools, ...overviewTools, ...organisationTools, ...peopleTools, ...timeTools, ...teamTools]

/** Everyday write tools (task 5a). */
export const writeTools: readonly Tool[] = [...workWriteTools, ...ceremonyWriteTools, ...otherWriteTools]

/** Critical write tools (task 5b): each needs the user's confirmation in the client (D5). */
export const criticalTools: readonly Tool[] = [...criticalWorkTools, ...criticalBulkTools, ...criticalCeremonyTools, ...criticalProjectTools, ...criticalFinanceTools, ...criticalTimeTools, ...criticalPeopleTools, ...criticalOrgTools]

export const tools: readonly Tool[] = [...readTools, ...writeTools, ...criticalTools]

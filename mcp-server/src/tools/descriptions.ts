/**
 * Tool descriptions (task 4.2), all in one place so they are reviewed together.
 *
 * The AI client chooses tools from these texts alone, so each one says:
 *   does     what it does (starts with a verb, one or two sentences)
 *   when     when to use it, and which tool to use instead for nearby needs
 *   example  one realistic input (checked against the tool's schema in tests)
 *   cannot   what it cannot do
 * About five lines each.
 *
 * Wording rules, the same in every description and tool input:
 * - "you" is the signed-in Kanvaro user. Every tool sees only what you can see in Kanvaro;
 *   that is said once in the server instructions, not in every tool.
 * - Ids are Kanvaro ids (24 hexadecimal characters) and come from the list tools. Input
 *   names: `id` for the item itself; `projectId`, `sprintId`, `epicId`, `storyId`,
 *   `taskId`, `assigneeId` for filters.
 * - Dates are `from` / `to`, as YYYY-MM-DD.
 * - Free text is `search`. Extra sections of one item are `include: [...]`. Tools that read
 *   several kinds of thing take `part`.
 * - List tools also take `page` and `limit` (added by the wrapper; not repeated here).
 * - Tool names are snake_case: `<things>_list`, `<thing>_get`, otherwise a short noun.
 */

export interface ToolDescription {
  does: string
  when: string
  example: Record<string, unknown>
  cannot: string
}

// Example ids (valid format, not real records).
const PROJECT = '6650f1c2a9e4b3d2c1f00a11'
const SPRINT = '6650f1c2a9e4b3d2c1f00b22'
const TASK = '6650f1c2a9e4b3d2c1f00c33'
const STORY = '6650f1c2a9e4b3d2c1f00d44'
const EPIC = '6650f1c2a9e4b3d2c1f00e55'
const STANDUP = '6650f1c2a9e4b3d2c1f01077'
const POKER = '6650f1c2a9e4b3d2c1f01188'
const PERSON = '6650f1c2a9e4b3d2c1f01299'
const OTHER_TASK = '6650f1c2a9e4b3d2c1f013aa'

export const DESCRIPTIONS = {
  // --- Projects and work items --------------------------------------------------------
  projects_list: {
    does: 'Lists the Kanvaro projects you can see, with status, priority and dates.',
    when: 'Use it to find a project and its id, or to answer "which projects are active?". For one project in detail, use project_get.',
    example: { search: 'website', status: 'active' },
    cannot: 'It cannot show a project\'s tasks (use project_tasks or tasks_list) or change a project.',
  },
  project_get: {
    does: 'Gets one project. With include it adds the team, insights, statuses, task categories, versions, attachments, working calendar, working days, member capacity or stand-up settings.',
    when: 'Use it when you have a project id and need its details or configuration. Ask only for the sections you need.',
    example: { id: PROJECT, include: ['team', 'statuses'] },
    cannot: 'It cannot change the project. Budget figures are in finance_get; rates are never shown here.',
  },
  project_tasks: {
    does: 'Lists all tasks of one project, grouped as Kanvaro shows them on the project board.',
    when: 'Use it for a whole-board view of one project. To filter (by status, assignee, sprint, dates), use tasks_list instead.',
    example: { id: PROJECT },
    cannot: 'It cannot filter or sort, and it cannot change tasks.',
  },
  tasks_list: {
    does: 'Lists tasks with filters: project, sprint, story, status, priority, type, category, assignee, creator, due and created dates, backlog only, and text search.',
    when: 'Use it for questions like "my open tasks", "bugs due this week" or "the backlog of project X". For "my" tasks, use assigneeId "me". With view "backlog" it lists the backlog.',
    example: { projectId: PROJECT, status: 'in_progress', assigneeId: 'me' },
    cannot: 'It cannot show comments or history (use task_get) or change tasks.',
  },
  task_get: {
    does: 'Gets one task with its comments. With include it adds the change history (paged by cursor), dependencies and attachments.',
    when: 'Use it when you have a task id and need its full details, discussion or history.',
    example: { id: TASK, include: ['history'] },
    cannot: 'It cannot change the task, add comments or download attachments.',
  },
  stories_list: {
    does: 'Lists user stories, filtered by project, epic, sprint, status, priority or text.',
    when: 'Use it to find stories and their ids, or to see what an epic or sprint contains at story level.',
    example: { projectId: PROJECT, status: 'inprogress' },
    cannot: 'It cannot list a story\'s tasks (use tasks_list with storyId) or change stories.',
  },
  story_get: {
    does: 'Gets one user story with its acceptance criteria. With include it adds attachments.',
    when: 'Use it when you have a story id and need its full details.',
    example: { id: STORY },
    cannot: 'It cannot change the story.',
  },
  epics_list: {
    does: 'Lists epics, filtered by project, status, priority or text.',
    when: 'Use it to find epics and their ids, or to get an overview of large pieces of work in a project.',
    example: { projectId: PROJECT, status: 'todo' },
    cannot: 'It cannot list an epic\'s stories (use stories_list with epicId) or change epics.',
  },
  epic_get: {
    does: 'Gets one epic. With include it adds attachments.',
    when: 'Use it when you have an epic id and need its full details.',
    example: { id: EPIC },
    cannot: 'It cannot change the epic.',
  },

  // --- Sprints and stand-ups ----------------------------------------------------------
  sprints_list: {
    does: 'Lists sprints, filtered by project, status or text.',
    when: 'Use it to find the current or a past sprint and its id, e.g. "the active sprint of project X".',
    example: { projectId: PROJECT, status: 'active' },
    cannot: 'It cannot list a sprint\'s tasks (use tasks_list with sprintId) or start, close or change sprints.',
  },
  sprint_get: {
    does: 'Gets one sprint. With include it adds analytics, the planning session and checklist, stand-ups, planning-poker sessions and attachments.',
    when: 'Use it for sprint progress, goals and planning. Ask only for the sections you need.',
    example: { id: SPRINT, include: ['analytics'] },
    cannot: 'It cannot change the sprint or its planning.',
  },
  sprint_events: {
    does: 'Lists sprint events (planning, review, retrospective, daily stand-up, demo), or gets one by id.',
    when: 'Use it for "when is the next retro?" or to see the events of a sprint.',
    example: { sprintId: SPRINT, eventType: 'retrospective' },
    cannot: 'It cannot create, change or cancel events.',
  },
  standup_get: {
    does: 'Gets one stand-up. With include it adds allocations, blockers, carry-forward items, checks, debt, summary, variance, yesterday\'s view and the sprint-close view.',
    when: 'Use it when you have a stand-up id (from sprint_get or my_standup) and need its details.',
    example: { id: STANDUP, include: ['blockers', 'summary'] },
    cannot: 'It cannot submit or change a stand-up.',
  },
  my_standup: {
    does: 'Gets your own stand-up for today and the tasks Kanvaro suggests for it.',
    when: 'Use it for "what is on my stand-up today?".',
    example: {},
    cannot: 'It cannot submit your stand-up or show other people\'s.',
  },
  standup_health: {
    does: 'Shows stand-up health: participation and problems over a period, for a sprint or the whole organisation.',
    when: 'Use it for "how are stand-ups going in this sprint?" or an oversight view for managers.',
    example: { sprintId: SPRINT, from: '2026-11-01', to: '2026-11-21' },
    cannot: 'It cannot change stand-up settings.',
  },
  poker_get: {
    does: 'Gets planning-poker sessions: the ones open for you, one session, its results, or the reveal state of one task.',
    when: 'Use it to see which estimates are waiting for you or what a session decided.',
    example: { id: POKER },
    cannot: 'It cannot vote, reveal or finalise estimates.',
  },

  // --- Overview -------------------------------------------------------------------------
  dashboard: {
    does: 'Gets your Kanvaro dashboard: your summary of projects, tasks and deadlines.',
    when: 'Use it for a quick "what is going on?" overview before looking at details.',
    example: {},
    cannot: 'It cannot show other people\'s dashboards.',
  },
  activity_list: {
    does: 'Lists recent activity (who changed what), filtered by project, user, kind of item, action, period or text.',
    when: 'Use it for "what happened on project X this week?" or "what did this person change?".',
    example: { projectId: PROJECT, dateRange: 'week' },
    cannot: 'It cannot undo changes or show the content of each change.',
  },
  calendar: {
    does: 'Lists calendar entries between two dates: due dates, sprints, events and other dated items.',
    when: 'Use it for "what is due next week?" or to plan around deadlines.',
    example: { from: '2026-12-01', to: '2026-12-07' },
    cannot: 'It cannot add or move entries.',
  },
  notifications_list: {
    does: 'Lists your notifications, optionally only unread ones or of one type.',
    when: 'Use it for "what have I been notified about?".',
    example: { unreadOnly: true },
    cannot: 'It cannot mark notifications as read or show other people\'s.',
  },
  reports: {
    does: 'Gets a project report: overview, budget, burn rate, velocity, sprint or team performance; or the Gantt chart data.',
    when: 'Use it for summary numbers and trends on a project you can see. The budget and burn-rate reports show money figures.',
    example: { report: 'velocity', projectId: PROJECT },
    cannot: 'It cannot export files or build custom reports.',
  },

  // --- Organisation and other modules ---------------------------------------------------
  people_list: {
    does: 'Lists people in your organisation (id, name, email, role), or gets one person.',
    when: 'Use it to find someone\'s id before filtering by assignee, or to see who has which role.',
    example: { search: 'priya' },
    cannot: 'It cannot invite, change or remove people. Rates and personal details are never shown.',
  },
  organization_get: {
    does: 'Gets organisation information: profile, settings, holiday sets and holidays, roles, or time-tracking settings.',
    when: 'Use it for "which holidays apply?" or "what can this role do?".',
    example: { part: 'roles' },
    cannot: 'It cannot change organisation settings, roles or holidays. API keys are never shown.',
  },
  finance_get: {
    does: 'Gets financial data: budgets, burn rate, and project expenses and income.',
    when: 'Use it for "how much of the budget is left?" or "expenses this month". Income needs Kanvaro\'s income permission.',
    example: { part: 'budget', projectId: PROJECT },
    cannot: 'It cannot add or change budgets, expenses or income.',
  },
  testing_get: {
    does: 'Gets test management data: test cases and their history, test plans, test suites, test executions and test reports.',
    when: 'Use it for "which tests failed in this project?" or to find a test case.',
    example: { part: 'test_executions', projectId: PROJECT, status: 'failed' },
    cannot: 'It cannot create, run or change tests.',
  },
  docs_get: {
    does: 'Gets Kanvaro help documents, or document, project and task templates.',
    when: 'Use it for "how do I … in Kanvaro?" or to find a template.',
    example: { part: 'docs', search: 'sprint planning' },
    cannot: 'It cannot download template files or change templates.',
  },
  time_view: {
    does: 'Gets time tracking: time entries, totals, your running timer, and (with permission) team timers, per-employee views and time reports.',
    when: 'Use it for "how many hours did I log this week?" or "time spent on project X".',
    example: { part: 'entries', from: '2026-11-17', to: '2026-11-21' },
    cannot: 'It cannot start or stop timers or change entries.',
  },
  team_overview: {
    does: 'Shows a team overview from the tasks you can see (`view`): open work per person, overdue and blocked tasks, or progress per project.',
    when: 'Use it for "who is working on what?", "what is late or stuck?" or "how far along is each project?". For recent changes use activity_list; for stand-up blockers, standup_get.',
    example: { view: 'at_risk', projectId: PROJECT },
    cannot: 'It cannot change tasks or show people\'s time (time_view).',
  },
  search: {
    does: 'Searches projects, tasks, stories and other items by text, with optional filters.',
    when: 'Use it when you know words from an item but not where it is.',
    example: { search: 'login bug', type: 'task' },
    cannot: 'It cannot search inside attachments.',
  },

  // --- Everyday writes (5a, group A) ----------------------------------------------------
  project_create: {
    does: 'Creates a project with a name, dates, status, priority and tags.',
    when: 'Use it when asked to start a new project. Add tasks with task_create afterwards.',
    example: { name: 'Website redesign', startDate: '2026-12-01', endDate: '2027-02-28', priority: 'high' },
    cannot: 'It cannot set the team, budget, clients or settings (those are confirmed changes).',
  },
  project_update: {
    does: 'Changes a project\'s name, description, status, priority, dates, tags or links. Only the fields given change.',
    when: 'Use it to rename a project, move its dates or change its status. A links list (figma or documentation) replaces that list, so send every link to keep; the other list stays.',
    example: { id: PROJECT, status: 'on_hold' },
    cannot: 'It cannot change the team, budget, clients or settings, or delete the project.',
  },
  task_create: {
    does: 'Creates a task in a project, with its category, assignees, due date, estimate and links to a story, epic or parent task.',
    when: 'Use it for "add a task …". The category must be one of the project\'s (project_get with include task_categories).',
    example: { projectId: PROJECT, title: 'Fix login timeout', category: 'development', priority: 'high', assigneeIds: ['me'] },
    cannot: 'It cannot attach files or create several tasks in one call.',
  },
  task_update: {
    does: 'Changes a task: title, description, status, priority, type, category, assignees, dates, estimate, labels, story, epic, parent or sprint. Only the fields given change.',
    when: 'Use it for "move this to done", "assign it to me" or "push the due date". A due date moved later also moves the tasks that depend on it by as many days (Kanvaro does this).',
    example: { id: TASK, status: 'done' },
    cannot: 'It cannot move a task to another project, archive or delete it.',
  },
  task_estimate: {
    does: 'Records an estimate for a task, in story points or hours, with a reason.',
    when: 'Use it when someone gives or revises an estimate.',
    example: { id: TASK, value: 5, unit: 'story_points', reason: 'Needs a database change' },
    cannot: 'It cannot start a planning-poker vote (use poker).',
  },
  task_comment: {
    does: 'Adds a comment to a task (or a reply), with mentions, or edits your own comment.',
    when: 'Use it to post an update or answer a question on a task.',
    example: { id: TASK, content: 'Deployed to staging, please test.', mentionIds: [PERSON] },
    cannot: 'It cannot delete comments or attach files. Team members can comment only on tasks they are assigned to or created.',
  },
  task_link: {
    does: 'Links two tasks in the same project: one is blocked by the other.',
    when: 'Use it for "this can\'t start until that is done".',
    example: { id: TASK, targetTaskId: OTHER_TASK, relationship: 'blocked_by' },
    cannot: 'It cannot link tasks across projects, link finished tasks or remove a link.',
  },
  story_save: {
    does: 'Creates a story (without id) or updates one (with id): title, description, acceptance criteria, epic, sprint, assignee, status, points, dates.',
    when: 'Use it for user stories. To create, give projectId, title and storyPoints.',
    example: { projectId: PROJECT, title: 'As a user I can reset my password', storyPoints: 3 },
    cannot: 'It cannot move a story to another project or delete it.',
  },
  epic_save: {
    does: 'Creates an epic (without id) or updates one (with id): title, description, assignee, status, priority, estimate, due date, tags.',
    when: 'Use it for large pieces of work that group stories. To create, give projectId and title.',
    example: { id: EPIC, status: 'inprogress' },
    cannot: 'It cannot move an epic to another project or delete it.',
  },
  sprint_save: {
    does: 'Creates a sprint (without id) or updates one (with id): name, goal, dates, capacity, team.',
    when: 'Use it to plan a new sprint or change its dates or team. To create, give projectId, name, startDate and endDate.',
    example: { projectId: PROJECT, name: 'Sprint 14', startDate: '2026-12-01', endDate: '2026-12-14', goal: 'Password reset' },
    cannot: 'It cannot start, complete or cancel a sprint (those are confirmed changes).',
  },
  project_setup: {
    does: 'Adds a task status, task category, release version or working-calendar day off to a project, renames a category or updates a version (`action`).',
    when: 'Use it for "add a Review column", "add version 2.1", "the 25th is a holiday for this project". Needs project update rights (calendar: stand-up configure).',
    example: { id: PROJECT, action: 'add_version', name: 'Spring release', version: '2.1.0', releaseDate: '2027-03-15' },
    cannot: 'It cannot delete or reorder statuses, categories or versions, or change other project settings.',
  },
  sprint_planning: {
    does: 'Changes a sprint\'s planning session (`action`): open it, update the goal, notes, participants and accepted checks, or assign the sprint\'s tasks.',
    when: 'Use it while planning a sprint. Read the session and checklist first with sprint_get include planning_session, planning_checklist.',
    example: { id: SPRINT, action: 'assign', assignments: [{ taskId: TASK, assigneeId: PERSON }] },
    cannot: 'It cannot finish planning, waive checks or start the sprint (those are confirmed changes).',
  },
  sprint_event_save: {
    does: 'Creates a sprint event such as a review or retrospective (without id) or updates one (with id), including its status and outcomes.',
    when: 'Use it to schedule a ceremony or record what it decided. To create, give projectId, sprintId, eventType, title, scheduledDate and duration. Each outcomes part given replaces that part; the rest stays.',
    example: { projectId: PROJECT, sprintId: SPRINT, eventType: 'retrospective', title: 'Sprint 14 retro', scheduledDate: '2026-12-14', startTime: '15:00', duration: 60 },
    cannot: 'It cannot create recurring events, attach files or delete an event.',
  },
  standup_update: {
    does: 'Records a change in a stand-up (`action`): allocate work, change an allocation, mark attendance, raise or update a blocker, note a carried-forward item, update your yesterday rows or revise an estimate.',
    when: 'Use it during or before a stand-up; read it first with standup_get. Team members change only their own rows.',
    example: { id: STANDUP, action: 'raise_blocker', taskId: TASK, description: 'Waiting for the payment API keys', blockerType: 'external_party', severity: 'high' },
    cannot: 'It cannot start, complete or reopen a stand-up, backfill, or change someone else\'s yesterday rows.',
  },
  poker: {
    does: 'Creates a planning poker session for some of a sprint\'s tasks, or records your vote on a task (`action`).',
    when: 'Use it to estimate tasks together (create), or to vote as a participant (poker_get lists sessions open for you).',
    example: { action: 'vote', sessionId: POKER, taskId: TASK, card: 5 },
    cannot: 'It cannot reveal votes or set the final estimate (those are confirmed changes).',
  },
  testing_save: {
    does: 'Creates (without id) or updates (with id) a test suite, test case, test plan or test execution (`part`), or adds test cases to a plan.',
    when: 'Use it to write test cases, plan a test run or record a result. To create a case give projectId, testSuiteId, title and description; to record a result give testCaseId and result.',
    example: { part: 'test_execution', testCaseId: TASK, result: 'failed', actualResult: 'Login button does nothing', environment: 'staging' },
    cannot: 'It cannot delete test items, attach files or create a bug from a result (use task_create with type bug).',
  },
  docs_save: {
    does: 'Creates or updates a public help article (`action`) by its slug: title, summary, Markdown content, audiences and category.',
    when: 'Use it to write or correct the organisation\'s help articles. To create, give a summary and visibility "public": anyone can read them, signed in or not.',
    example: { action: 'create', slug: 'logging-time', title: 'Logging time', summary: 'How to log your time', visibility: 'public', category: 'how-to', content: '## Start a timer\n…' },
    cannot: 'It cannot write internal (private) articles, delete articles, or change document, project or task templates.',
  },
  notifications_mark: {
    does: 'Changes your notifications to read: one (`read`, with notificationId) or all (`read_all`).',
    when: 'Use it after going through your notifications (notifications_list).',
    example: { action: 'read_all' },
    cannot: 'It cannot delete notifications or mark them unread.',
  },
  time_log: {
    does: 'Records your own time (`action`): log a past period, edit your entry, or start, pause, resume or stop your timer.',
    when: 'Use it for "log 2 hours on the login task this morning" or "start my timer". Give start and end times; Kanvaro works out the duration.',
    example: { action: 'log', projectId: PROJECT, taskId: TASK, start: '2026-12-01T09:00:00+05:30', end: '2026-12-01T11:00:00+05:30', description: 'Fixed login timeout' },
    cannot: 'It cannot log or change anyone else\'s time, change approved entries, set rates, or approve time.',
  },
  delete_item: {
    does: 'Deletes one item for good (`type`): work items, comments and task links, project statuses, categories, versions and calendar days, sprint events, allocations, test items, articles, notifications.',
    when: 'Use it for "delete …" or "remove …". The user is shown what will go and must confirm in a form; nothing changes otherwise.',
    example: { type: 'comment', id: TASK, commentId: OTHER_TASK },
    cannot: 'It cannot delete a project, attachment or template, undo a delete, or delete several items in one call.',
  },
  tasks_bulk: {
    does: 'Changes many tasks at once (`action`): the same change to up to 50 tasks, up to 50 new tasks in a project, or the order of a column.',
    when: 'Use it for "move all these to done" or "add these 12 tasks". The user confirms in a form; each task is checked by Kanvaro. A later due date also moves dependent tasks; listed tasks go blockers first.',
    example: { action: 'update_many', taskIds: [TASK, OTHER_TASK], changes: { status: 'done' } },
    cannot: 'It cannot delete tasks (use delete_item), import a CSV file directly, or change more than 50 tasks in one call.',
  },
  sprint_lifecycle: {
    does: 'Starts or completes a sprint, finishes its planning, waives or restores planning checks, or generates its stand-ups (`action`).',
    when: 'Use it for "start sprint 14" or "close the sprint and move what\'s left to the next one". Read the sprint first with sprint_get.',
    example: { id: SPRINT, action: 'complete', moveToSprintId: OTHER_TASK },
    cannot: 'It cannot reopen a completed sprint, move tasks to another project\'s sprint, or repair a stand-up schedule.',
  },
  poker_reveal: {
    does: 'Changes a planning poker round you facilitate (`action`): reveal the votes on a task, set its agreed estimate, or start a new round.',
    when: 'Use it after everyone has voted (poker_get shows progress). The agreed estimate becomes the task\'s original estimate.',
    example: { sessionId: POKER, taskId: TASK, action: 'finalize', finalValue: 5 },
    cannot: 'It cannot vote for others, change an estimate frozen after planning, or act on a session someone else facilitates.',
  },
  standup_lifecycle: {
    does: 'Changes a stand-up\'s state (`action`): start, complete, reopen or backfill it, override a completion check, write off estimate debt, resolve carried-forward work, or decide a task at sprint close.',
    when: 'Use it to run the daily stand-up. Read it first with standup_get (include checks, carry_forward, sprint_close as needed).',
    example: { id: STANDUP, action: 'reopen', reason: 'Attendance was recorded for the wrong day.' },
    cannot: 'It cannot delete a stand-up, change its schedule, or repost variance on its own (completing does that).',
  },
  project_team: {
    does: 'Changes who works on a project or how it is set up (`action`): add or remove a team member, set its client, change its time and expense settings, or set a member\'s daily capacity.',
    when: 'Use it for "add Ana to Alpha as a tester" or "turn on approval of time for this project". Read the team first with project_get include team.',
    example: { id: PROJECT, action: 'add_member', memberId: PERSON, role: 'project_tester' },
    cannot: 'It cannot set rates or budgets (finance), remove the project\'s creator, or change organisation roles.',
  },
  project_config: {
    does: 'Changes a project\'s stand-up settings, its points-to-hours factor (reconverting estimates), or its working calendar: working days, hours a day, timezone, holiday sets (`action`).',
    when: 'Use it for "move the stand-up to 10:00" or "this project works Monday to Thursday". The user sees what changes and which stand-ups are affected.',
    example: { id: PROJECT, action: 'working_calendar', workingDays: ['mon', 'tue', 'wed', 'thu'] },
    cannot: 'It cannot add or remove single days off (project_setup, delete_item), or change the organisation\'s calendar.',
  },
  finance_write: {
    does: 'Changes a project\'s money (`action`): add, change or delete budget entries, expenses and income, record a burn rate, or set a team member\'s hourly rate.',
    when: 'Use it for "add a 5,000 budget for the design agency" or "log the 2 laptops we bought". Read the figures first with finance_get. The user sees the amounts before confirming.',
    example: { projectId: PROJECT, action: 'add_expense', name: 'Laptops', unitPrice: 1500, quantity: 2, expenseDate: '2026-12-01', category: 'materials' },
    cannot: 'It cannot attach receipts, change the organisation\'s currencies, or approve time (time_admin).',
  },
  time_admin: {
    does: 'Changes other people\'s time (`action`), for admins and HR: approve or reject entries, log or change time for someone, delete an entry, or change the organisation\'s time-tracking rules.',
    when: 'Use it for "approve Bo\'s time for last week" or "log 2 hours for Ana on Alpha yesterday". Find entries first with time_view. For your own time use time_log.',
    example: { action: 'approve', entryIds: [TASK, OTHER_TASK] },
    cannot: 'It cannot approve your own time, set rates (finance_write), stop someone else\'s timer, or upload time in bulk.',
  },
  people_admin: {
    does: 'Changes who is in the organisation (`action`): invite or cancel an invitation, change a member\'s name, employee code or role, deactivate or reactivate them, or give or take away a custom role.',
    when: 'Use it for "invite ana@example.com as a project manager" or "deactivate Bo, he has left". Find people first with people_list. The user sees what the person will be able to do.',
    example: { action: 'deactivate', memberId: PERSON },
    cannot: 'It cannot delete accounts (deactivate instead), change your own role or access, set rates, or grant more than you hold.',
  },
  roles_admin: {
    does: 'Changes the organisation\'s custom roles (`action`): create one with its permissions, rename it or add and remove permissions, or delete one nobody has.',
    when: 'Use it for "make a QA lead role that can manage test plans". See roles first with organization_get roles. The user sees every permission and who is affected.',
    example: { action: 'update', roleId: PERSON, addPermissions: ['test_plan:manage'] },
    cannot: 'It cannot change the built-in roles, give permissions you don\'t hold, or delete a role people still have.',
  },
  organization_admin: {
    does: 'Changes the organisation (`action`): its profile (name, timezone, currency, language and the like), or its holiday sets and holidays: create, make default, refresh, add, change, revoke.',
    when: 'Use it for "add next year\'s public holidays". Read the current values first with organization_get.',
    example: { action: 'add_holidays', holidaySetId: PERSON, holidays: [{ name: 'Pongal', date: '2027-01-14', type: 'public' }] },
    cannot: 'It cannot set API keys, logos or time-tracking rules (time_admin), or delete a holiday (revoke it).',
  },
} as const satisfies Record<string, ToolDescription>

export type DescribedTool = keyof typeof DESCRIPTIONS

/** The description text sent to clients for one tool. */
export function descriptionOf(name: DescribedTool): string {
  return formatDescription(DESCRIPTIONS[name])
}

export function formatDescription(d: ToolDescription): string {
  return `${d.does}\n${d.when}\nExample input: ${JSON.stringify(d.example)}\n${d.cannot}`
}

export type TaskCategory = { key: string; title: string; order: number }

// Default categories for new projects or projects with no categories.
export const DEFAULT_TASK_CATEGORIES: TaskCategory[] = [
  { key: 'dev', title: 'Dev', order: 0 },
  { key: 'qa', title: 'QA', order: 1 },
  { key: 'design', title: 'Design', order: 2 },
  { key: 'client-revisions', title: 'Client Revisions', order: 3 },
  { key: 'bug-fixing', title: 'Bug Fixing', order: 4 },
]

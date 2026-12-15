/** Budget entry categories (BudgetEntry.category). */
export const BUDGET_CATEGORIES = ['materials', 'overhead', 'external', 'other'] as const

/**
 * F29: budget amounts and categories were added to the project's budget as
 * sent. Returns an error message, or null when the values are fine.
 * `required`: both must be present (create); otherwise only sent values are checked.
 */
export function checkBudgetValues(
  values: { amount?: unknown; category?: unknown },
  required: boolean
): string | null {
  const { amount, category } = values
  if (required || amount !== undefined) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount < 0) {
      return 'Amount must be a number of 0 or more'
    }
  }
  if (required || category !== undefined) {
    if (typeof category !== 'string' || !(BUDGET_CATEGORIES as readonly string[]).includes(category)) {
      return `Category must be one of: ${BUDGET_CATEGORIES.join(', ')}`
    }
  }
  return null
}

/** A finite number greater than zero (unit price, quantity). */
export function isPositiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

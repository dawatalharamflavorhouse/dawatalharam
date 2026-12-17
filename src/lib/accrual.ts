// Period-end accrual entries (accrual accounting for recurring bills that
// arrive after the period they belong to, e.g. December utilities billed
// 5 January). An accrual is an `expenses` row dated the period-end carrying
// `accrual:v1:{json}`: its Category lines hit P&L in that period and the
// amount sits in Accrued Expenses (current liability) on the Balance Sheet.
// When the actual bill auto-creates, a matching reversal row dated the bill
// date negates the P&L lines and clears Accrued Expenses, while the bill
// itself carries Accounts Payable — expense counted exactly once, in the
// correct period. No cash/bank movement in either row.

import { cleanCategoryLines, type CategoryLine } from './categoryLines';

export const ACCRUAL_PREFIX = 'accrual:v1:';

export interface AccrualData {
  /** Idempotency key: `${templateId}:${occurrenceDate}`. */
  key: string;
  templateId: string;
  templateName: string;
  /** Schedule (bill) date this accrual belongs to, yyyy-mm-dd. */
  occurrenceDate: string;
  vendor: string;
  categoryLines: CategoryLine[];
  kind: 'accrual' | 'reversal';
  memo: string;
}

export const isAccrualExpense = (expense: { description?: string | null }): boolean =>
  typeof expense?.description === 'string' && expense.description.startsWith(ACCRUAL_PREFIX);

export const serializeAccrual = (data: AccrualData): string =>
  ACCRUAL_PREFIX + JSON.stringify(data);

export const parseAccrual = (description: unknown): AccrualData | null => {
  if (typeof description !== 'string' || !description.startsWith(ACCRUAL_PREFIX)) return null;
  try {
    const p = JSON.parse(description.slice(ACCRUAL_PREFIX.length));
    if (!p?.key) return null;
    return {
      key: String(p.key),
      templateId: String(p.templateId || ''),
      templateName: String(p.templateName || ''),
      occurrenceDate: String(p.occurrenceDate || ''),
      vendor: String(p.vendor || ''),
      categoryLines: cleanCategoryLines(p.categoryLines),
      kind: p.kind === 'reversal' ? 'reversal' : 'accrual',
      memo: String(p.memo || ''),
    };
  } catch {
    return null;
  }
};

/** Signed Accrued Expenses movement of one row (+accrual / -reversal). */
export const accrualSignedAmount = (expense: any): number => {
  const data = parseAccrual(expense?.description);
  if (!data) return 0;
  const total = data.categoryLines.reduce((a, l) => a + l.amount, 0);
  return Math.round((data.kind === 'reversal' ? -total : total) * 100) / 100;
};

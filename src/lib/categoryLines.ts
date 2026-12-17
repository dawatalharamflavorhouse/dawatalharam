// QBO/Xero-style "Category details" lines on an expense or bill: one
// transaction can split across several expense accounts (e.g. Rent 40,000 +
// Utilities 5,000) and also carry "Item details" inventory purchase lines.
// Storage stays one `expenses` row per transaction (amount = grand total,
// category = first category line) with the lines inside the existing JSON
// payload (bill:v1: / invpurchase:v1: / expense:v1:), so cash, AP, edit and
// delete reversals keep working on the whole transaction exactly as before,
// while P&L / COA / ledger split by line via expenseCategoryBreakdown().

export interface CategoryLine {
  /** Expense account name (Chart of Accounts). */
  category: string;
  description: string;
  amount: number;
}

export const cleanCategoryLines = (value: unknown): CategoryLine[] => {
  if (!Array.isArray(value)) return [];
  return value
    .map((row: any) => ({
      category: String(row?.category || '').trim(),
      description: String(row?.description || ''),
      amount: Math.round((Number(row?.amount) || 0) * 100) / 100,
    }))
    .filter(l => l.category && l.amount > 0);
};

export const categoryLinesTotal = (lines: CategoryLine[]): number =>
  Math.round(lines.reduce((acc, l) => acc + l.amount, 0) * 100) / 100;

/** Plain paid expense payload (payee/method/ref/memo + category lines). */
export const EXPENSE_PREFIX = 'expense:v1:';

export interface ExpenseTxnData {
  payee: string;
  paymentMethod: string;
  refNo: string;
  memo: string;
  categoryLines: CategoryLine[];
}

export const serializeExpenseTxn = (data: ExpenseTxnData): string =>
  EXPENSE_PREFIX + JSON.stringify(data);

export const parseExpenseTxn = (description: unknown): ExpenseTxnData | null => {
  if (typeof description !== 'string' || !description.startsWith(EXPENSE_PREFIX)) return null;
  try {
    const parsed = JSON.parse(description.slice(EXPENSE_PREFIX.length));
    return {
      payee: String(parsed?.payee || ''),
      paymentMethod: String(parsed?.paymentMethod || ''),
      refNo: String(parsed?.refNo || ''),
      memo: String(parsed?.memo || ''),
      categoryLines: cleanCategoryLines(parsed?.categoryLines),
    };
  } catch {
    return null;
  }
};

export const isExpenseTxn = (expense: { description?: string | null }): boolean =>
  typeof expense?.description === 'string' && expense.description.startsWith(EXPENSE_PREFIX);

// Bills = Accounts Payable (accrual): the expense hits P&L once, on the bill
// date. Payments only reduce the payable and cash/bank — never a second
// expense.
//
// Storage (interim, until dedicated bills/bill_payments tables can be
// migrated): a bill is an `expenses` row (amount = bill total, expenseDate =
// bill date, category = expense category, paidFromAccountId = null) whose
// description carries `bill:v1:{json}` with vendor, due date, human
// description and payment history. Expenses already sync across devices and
// already feed the P&L, so the bill expense is recognised exactly once.
// Each payment is a finance 'payout' transaction (supplierPayment) from a
// cash/bank account, so balances move through the existing ledger.

import {
  cleanPurchaseLines, isInventoryPurchaseExpense, parseInventoryPurchase,
  type InventoryPurchaseLine,
} from './inventory';
import {
  categoryLinesTotal, cleanCategoryLines, parseExpenseTxn,
  type CategoryLine,
} from './categoryLines';
import { parseAccrual } from './accrual';
import { STAFF_FOOD_CATEGORY, parseStaffFood, staffFoodMemo } from './staffFood';

export const BILL_PREFIX = 'bill:v1:';

export interface BillPayment {
  id: string;
  amount: number;
  accountId: string;
  accountName: string;
  /** yyyy-mm-dd */
  date: string;
  note: string;
  /** Finance transaction id of the payout, when known. */
  txId?: string;
}

export interface BillData {
  vendor: string;
  /** yyyy-mm-dd */
  dueDate: string;
  description: string;
  payments: BillPayment[];
  /** 'expense' (default): expense hits P&L on bill date.
   *  'inventory': purchase capitalised to inventory, NOT a P&L expense;
   *  payable still tracked and paid in parts. */
  kind?: 'expense' | 'inventory';
  /** Inventory purchase lines (kind === 'inventory'). */
  purchaseLines?: InventoryPurchaseLine[];
  /** QBO Category details lines (P&L expense split). A bill may carry both
   *  category lines and item lines; total = category + items. */
  categoryLines?: CategoryLine[];
  /** Supplier bill number / reference (QBO "Bill no."). */
  billNo?: string;
  /** Payment terms label, e.g. 'Net 30' (due date derived from bill date). */
  terms?: string;
  /** Set on bills auto-created by a recurring template (idempotency key). */
  recurring?: { templateId: string; templateName: string; occurrenceDate: string; key: string };
}

export interface Bill {
  id: string;
  shopId: string;
  category: string;
  total: number;
  /** ISO bill date (expense recognised in P&L on this date). */
  billDate: string;
  data: BillData;
  paid: number;
  balance: number;
  status: BillStatus;
}

export type BillStatus = 'Unpaid' | 'Partially Paid' | 'Paid' | 'Overdue';

export const isBillExpense = (expense: { description?: string | null }): boolean =>
  typeof expense?.description === 'string' && expense.description.startsWith(BILL_PREFIX);

export const serializeBill = (data: BillData): string => BILL_PREFIX + JSON.stringify(data);

export const parseBillData = (description: unknown): BillData | null => {
  if (typeof description !== 'string' || !description.startsWith(BILL_PREFIX)) return null;
  try {
    const parsed = JSON.parse(description.slice(BILL_PREFIX.length));
    const payments: BillPayment[] = Array.isArray(parsed?.payments)
      ? parsed.payments
          .filter((p: any) => p && Number(p.amount) > 0)
          .map((p: any) => ({
            id: String(p.id || ''),
            amount: Number(p.amount) || 0,
            accountId: String(p.accountId || ''),
            accountName: String(p.accountName || ''),
            date: String(p.date || ''),
            note: String(p.note || ''),
            txId: p.txId ? String(p.txId) : undefined,
          }))
      : [];
    const purchaseLines = cleanPurchaseLines(parsed?.purchaseLines);
    const categoryLines = cleanCategoryLines(parsed?.categoryLines);
    return {
      vendor: String(parsed?.vendor || ''),
      dueDate: String(parsed?.dueDate || ''),
      description: String(parsed?.description || ''),
      payments,
      ...(parsed?.kind === 'inventory' ? { kind: 'inventory' as const } : {}),
      ...(purchaseLines.length ? { purchaseLines } : {}),
      ...(categoryLines.length ? { categoryLines } : {}),
      ...(parsed?.billNo ? { billNo: String(parsed.billNo) } : {}),
      ...(parsed?.terms ? { terms: String(parsed.terms) } : {}),
      ...(parsed?.recurring?.key ? {
        recurring: {
          templateId: String(parsed.recurring.templateId || ''),
          templateName: String(parsed.recurring.templateName || ''),
          occurrenceDate: String(parsed.recurring.occurrenceDate || ''),
          key: String(parsed.recurring.key),
        },
      } : {}),
    };
  } catch {
    return null;
  }
};

export const billPaidTotal = (data: BillData): number =>
  Math.round(data.payments.reduce((acc, p) => acc + (Number(p.amount) || 0), 0) * 100) / 100;

export const billBalance = (total: number, data: BillData): number =>
  Math.round(((Number(total) || 0) - billPaidTotal(data)) * 100) / 100;

export const billStatus = (
  total: number,
  data: BillData,
  today: Date = new Date(),
): BillStatus => {
  const balance = billBalance(total, data);
  if (balance <= 0) return 'Paid';
  const due = data.dueDate ? new Date(`${data.dueDate}T23:59:59`) : null;
  if (due && !Number.isNaN(due.getTime()) && due.getTime() < today.getTime()) return 'Overdue';
  return billPaidTotal(data) > 0 ? 'Partially Paid' : 'Unpaid';
};

export const toBill = (expense: any, today: Date = new Date()): Bill | null => {
  const data = parseBillData(expense?.description);
  if (!data) return null;
  const total = Number(expense.amount) || 0;
  return {
    id: expense.id,
    shopId: expense.shopId,
    category: expense.category || 'Miscellaneous',
    total,
    billDate: expense.expenseDate || expense.createdAt || '',
    data,
    paid: billPaidTotal(data),
    balance: billBalance(total, data),
    status: billStatus(total, data, today),
  };
};

/** QBO ageing bucket by days past due date (or bill date when no due date). */
export const ageingBucket = (
  dateIso: string,
  today: Date = new Date(),
): 'Current' | '1 - 30' | '31 - 60' | '61 - 90' | '91 and over' => {
  const d = new Date(dateIso.length === 10 ? `${dateIso}T00:00:00` : dateIso);
  if (Number.isNaN(d.getTime())) return 'Current';
  const days = Math.floor((today.getTime() - d.getTime()) / 86400000);
  if (days <= 0) return 'Current';
  if (days <= 30) return '1 - 30';
  if (days <= 60) return '31 - 60';
  if (days <= 90) return '61 - 90';
  return '91 and over';
};

/** True for expense rows that are inventory purchases (paid-now or bill):
 *  capitalised to inventory, excluded from P&L expenses. */
export const isInventoryPurchaseRow = (expense: { description?: string | null }): boolean => {
  if (isInventoryPurchaseExpense(expense)) return true;
  const data = parseBillData(expense?.description);
  return data?.kind === 'inventory';
};

/**
 * P&L expense split for one expenses-table row, by category account.
 * - Bill / expense with Category details lines: those lines exactly.
 * - Inventory purchase (item lines only): [] — capitalised, never P&L.
 * - Mixed transaction: only the category lines hit P&L.
 * - Legacy single-category row: one line for the full amount.
 */
export const expenseCategoryBreakdown = (expense: any): CategoryLine[] => {
  const staffFood = parseStaffFood(expense?.description);
  if (staffFood) {
    // Staff meal: recipe cost to the Staff Food expense account (no cash,
    // no revenue). Amount on the row is the cost snapshot.
    return [{
      category: STAFF_FOOD_CATEGORY,
      description: staffFoodMemo(staffFood),
      amount: Number(expense.amount) || 0,
    }];
  }
  const accrual = parseAccrual(expense?.description);
  if (accrual) {
    // Period-end accrual: expense in the accrual period; its reversal on the
    // bill date negates it so the bill's own lines count exactly once.
    return accrual.categoryLines.map(l => ({
      ...l, amount: accrual.kind === 'reversal' ? -l.amount : l.amount,
    }));
  }
  const bill = parseBillData(expense?.description);
  if (bill) {
    if (bill.categoryLines?.length) return bill.categoryLines;
    if (bill.kind === 'inventory') return [];
    return [{
      category: expense.category || 'Miscellaneous',
      description: bill.description || '',
      amount: Number(expense.amount) || 0,
    }];
  }
  const purchase = parseInventoryPurchase(expense?.description);
  if (purchase) return purchase.categoryLines || [];
  const txn = parseExpenseTxn(expense?.description);
  if (txn?.categoryLines.length) return txn.categoryLines;
  return [{
    category: expense?.category || 'Miscellaneous',
    description: txn ? txn.memo : String(expense?.description || ''),
    amount: Number(expense?.amount) || 0,
  }];
};

/** Human memo/description for display (never raw JSON). */
export const expenseMemo = (expense: any): string => {
  const staffFood = parseStaffFood(expense?.description);
  if (staffFood) return staffFoodMemo(staffFood);
  const accrual = parseAccrual(expense?.description);
  if (accrual) return accrual.memo || '';
  const bill = parseBillData(expense?.description);
  if (bill) return bill.description || '';
  const purchase = parseInventoryPurchase(expense?.description);
  if (purchase) return purchase.description || '';
  const txn = parseExpenseTxn(expense?.description);
  if (txn) return txn.memo || '';
  return String(expense?.description || '');
};

/** Payee/vendor for display. */
export const expensePayee = (expense: any): string => {
  // Staff food has no vendor/payee (staff name must not be adopted as one).
  if (parseStaffFood(expense?.description)) return '';
  const accrual = parseAccrual(expense?.description);
  if (accrual) return accrual.vendor || '';
  const bill = parseBillData(expense?.description);
  if (bill) return bill.vendor || '';
  const purchase = parseInventoryPurchase(expense?.description);
  if (purchase) return purchase.vendor || '';
  const txn = parseExpenseTxn(expense?.description);
  return txn?.payee || '';
};

/** Category label for lists: single account, or "Split (n accounts)". */
export const expenseCategoryLabel = (expense: any): string => {
  const lines = expenseCategoryBreakdown(expense);
  const cats = [...new Set(lines.map(l => l.category))];
  if (cats.length === 0) return 'Inventory Purchase';
  if (cats.length === 1) {
    const hasItems = isInventoryPurchaseRow(expense);
    return hasItems ? `${cats[0]} + Inventory` : cats[0];
  }
  return `Split (${cats.length} accounts)`;
};

export { categoryLinesTotal };

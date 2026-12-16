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
  cleanPurchaseLines, isInventoryPurchaseExpense,
  type InventoryPurchaseLine,
} from './inventory';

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
    return {
      vendor: String(parsed?.vendor || ''),
      dueDate: String(parsed?.dueDate || ''),
      description: String(parsed?.description || ''),
      payments,
      ...(parsed?.kind === 'inventory' ? { kind: 'inventory' as const } : {}),
      ...(purchaseLines.length ? { purchaseLines } : {}),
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

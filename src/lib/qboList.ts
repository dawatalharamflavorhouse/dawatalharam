// Pure helpers for the QBO/Xero-style Expenses list: payment terms,
// summary cards and status filters. Totals tie to Accounts Payable
// (open bill balances) by construction — same Bill objects as Reports.

import type { Bill } from './bills';

export const BILL_TERMS = ['Due on receipt', 'Net 15', 'Net 30', 'Net 60'] as const;
export type BillTerms = typeof BILL_TERMS[number];

/** Due date (yyyy-mm-dd) from bill date + terms. */
export const dueDateForTerms = (billDate: string, terms: string): string => {
  const days = terms === 'Net 15' ? 15 : terms === 'Net 30' ? 30 : terms === 'Net 60' ? 60 : 0;
  const d = new Date(`${billDate}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return billDate;
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

export type BillFilter = 'all' | 'awaiting' | 'overdue' | 'paid';

export const billMatchesFilter = (bill: Bill, filter: BillFilter): boolean => {
  switch (filter) {
    case 'awaiting': return bill.balance > 0 && bill.status !== 'Overdue';
    case 'overdue': return bill.status === 'Overdue';
    case 'paid': return bill.status === 'Paid';
    default: return true;
  }
};

export interface ExpensesSummary {
  /** Open payable across all bills (= Balance Sheet Accounts Payable). */
  unpaidTotal: number;
  unpaidCount: number;
  overdueTotal: number;
  overdueCount: number;
  /** Bill payments + paid expenses in the last 30 days. */
  paidLast30Total: number;
}

export const expensesSummary = (
  bills: Bill[],
  paidExpenses: Array<{ amount?: number; expenseDate?: string; createdAt?: string }>,
  today: Date = new Date(),
): ExpensesSummary => {
  const cutoff = today.getTime() - 30 * 86400000;
  const inLast30 = (dateStr: string) => {
    const t = new Date(dateStr.length === 10 ? `${dateStr}T00:00:00` : dateStr).getTime();
    return !Number.isNaN(t) && t >= cutoff && t <= today.getTime() + 86400000;
  };
  let paidLast30Total = 0;
  for (const bill of bills) {
    for (const payment of bill.data.payments) {
      if (inLast30(payment.date)) paidLast30Total += Number(payment.amount) || 0;
    }
  }
  for (const expense of paidExpenses) {
    if (inLast30(String(expense.expenseDate || expense.createdAt || ''))) {
      paidLast30Total += Number(expense.amount) || 0;
    }
  }
  const open = bills.filter(b => b.balance > 0);
  const overdue = bills.filter(b => b.status === 'Overdue');
  return {
    unpaidTotal: Math.round(open.reduce((a, b) => a + b.balance, 0) * 100) / 100,
    unpaidCount: open.length,
    overdueTotal: Math.round(overdue.reduce((a, b) => a + b.balance, 0) * 100) / 100,
    overdueCount: overdue.length,
    paidLast30Total: Math.round(paidLast30Total * 100) / 100,
  };
};

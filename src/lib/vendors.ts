// Vendors master + vendor ledger (QBO/Xero style). Master stored as a hidden
// config row in `products` (shop-access RLS, member writable, syncs — same
// pattern as COA/recurring config). Transactions keep storing the vendor
// NAME (existing data), so the ledger is derived by name and existing
// free-text vendors are adopted into the master idempotently on load.
// Balance owed = open bills (AP) for that vendor; paid expenses show in
// history with zero balance effect. Sum of vendor balances = AP total.

import { expenseCategoryLabel, expenseMemo, expensePayee, toBill } from './bills';
import { parseAccrual } from './accrual';
import { parseInventoryPurchase, purchaseLineSearchText } from './inventory';

export interface Vendor {
  id: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  terms: string;
  notes: string;
  active: boolean;
  createdAt: string;
}

export const VENDORS_CONFIG_NAME = '__VENDORS_CONFIG__';
const BRAND_PREFIX = 'vendors:v1:';
export const vendorsConfigId = (shopId: string): string => `vendors-config-${shopId}`;

export const serializeVendors = (vendors: Vendor[]): string =>
  BRAND_PREFIX + JSON.stringify({ kind: 'vendors', version: 1, vendors });

export const cleanVendor = (row: any): Vendor | null => {
  if (!row?.id || !String(row?.name || '').trim()) return null;
  return {
    id: String(row.id), name: String(row.name).trim(),
    phone: String(row.phone || ''), email: String(row.email || ''),
    address: String(row.address || ''), terms: String(row.terms || 'Net 30'),
    notes: String(row.notes || ''), active: row.active !== false,
    createdAt: String(row.createdAt || ''),
  };
};

export const parseVendors = (brand: unknown): Vendor[] => {
  if (typeof brand !== 'string' || !brand.startsWith(BRAND_PREFIX)) return [];
  try {
    const parsed = JSON.parse(brand.slice(BRAND_PREFIX.length));
    return (Array.isArray(parsed?.vendors) ? parsed.vendors : [])
      .map(cleanVendor).filter((v: Vendor | null): v is Vendor => !!v);
  } catch { return []; }
};

const nameKey = (name: string) => name.trim().toLowerCase();

/** Vendor names appearing on existing bills/expenses/accruals. */
export const vendorNamesFromExpenses = (expenses: any[]): string[] => {
  const names = new Map<string, string>();
  for (const expense of expenses || []) {
    const name = expensePayee(expense).trim();
    if (name && !names.has(nameKey(name))) names.set(nameKey(name), name);
  }
  return [...names.values()];
};

/**
 * Adopt existing free-text vendor names into the master (idempotent,
 * case-insensitive unique, names preserved). Returns merged list + whether
 * anything was added.
 */
export const adoptVendors = (
  vendors: Vendor[], expenses: any[], now = new Date().toISOString(),
): { vendors: Vendor[]; added: number } => {
  const merged = [...vendors];
  const known = new Set(merged.map(v => nameKey(v.name)));
  let added = 0;
  for (const name of vendorNamesFromExpenses(expenses)) {
    if (known.has(nameKey(name))) continue;
    merged.push({
      id: `vendor-${nameKey(name).replace(/[^a-z0-9]+/g, '-')}`,
      name, phone: '', email: '', address: '', terms: 'Net 30',
      notes: '', active: true, createdAt: now,
    });
    known.add(nameKey(name));
    added += 1;
  }
  return { vendors: merged.sort((a, b) => a.name.localeCompare(b.name)), added };
};

export interface VendorSummary {
  vendor: Vendor;
  openBalance: number;
  overdue: number;
  totalBilled: number;
  totalPaid: number;
  lastBillDate: string;
  lastPaymentDate: string;
  transactionCount: number;
}

export const vendorSummaries = (
  vendors: Vendor[], expenses: any[], today = new Date(),
): VendorSummary[] => vendors.map(vendor => {
  let openBalance = 0; let overdue = 0; let totalBilled = 0; let totalPaid = 0;
  let lastBillDate = ''; let lastPaymentDate = ''; let transactionCount = 0;
  for (const expense of expenses || []) {
    if (nameKey(expensePayee(expense)) !== nameKey(vendor.name)) continue;
    transactionCount += 1;
    const bill = toBill(expense, today);
    if (bill) {
      totalBilled += bill.total;
      totalPaid += bill.paid;
      openBalance += Math.max(0, bill.balance);
      if (bill.status === 'Overdue') overdue += Math.max(0, bill.balance);
      const date = bill.billDate.slice(0, 10);
      if (date > lastBillDate) lastBillDate = date;
      for (const p of bill.data.payments) {
        if (p.date > lastPaymentDate) lastPaymentDate = p.date;
      }
    }
  }
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    vendor, openBalance: r(openBalance), overdue: r(overdue),
    totalBilled: r(totalBilled), totalPaid: r(totalPaid),
    lastBillDate, lastPaymentDate, transactionCount,
  };
});

export interface VendorLedgerEntry {
  date: string;
  type: 'Bill' | 'Recurring Bill' | 'Bill Payment' | 'Expense' | 'Accrual' | 'Accrual Reversal';
  reference: string;
  summary: string;
  /** Increases amount owed to vendor. */
  credit: number;
  /** Decreases amount owed (payments / accrual reversal). */
  debit: number;
  runningBalance: number;
  expenseId: string;
}

/**
 * Vendor register: bills credit AP owed, payments debit it; paid expenses
 * appear for history with no balance effect; accruals show as memo lines
 * (liability sits in Accrued Expenses until the bill arrives, so they do
 * not move the AP running balance — balance ties to AP exactly).
 */
export const vendorLedger = (
  vendorName: string, expenses: any[],
  range?: { from?: string; to?: string },
): VendorLedgerEntry[] => {
  const entries: Array<Omit<VendorLedgerEntry, 'runningBalance'>> = [];
  for (const expense of expenses || []) {
    if (nameKey(expensePayee(expense)) !== nameKey(vendorName)) continue;
    const date = String(expense.expenseDate || expense.createdAt || '').slice(0, 10);
    const ref = String(expense.id).slice(-6).toUpperCase();
    const bill = toBill(expense);
    const accrual = parseAccrual(expense.description);
    if (bill) {
      entries.push({
        date, type: bill.data.recurring ? 'Recurring Bill' : 'Bill',
        reference: bill.data.billNo || ref,
        summary: `${expenseCategoryLabel(expense)}${bill.data.description ? ` — ${bill.data.description}` : ''}`
          + `${purchaseLineSearchText(bill.data.purchaseLines).trim() ? ` · ${purchaseLineSearchText(bill.data.purchaseLines).trim()}` : ''}`,
        credit: bill.total, debit: 0, expenseId: expense.id,
      });
      for (const p of bill.data.payments) {
        entries.push({
          date: p.date, type: 'Bill Payment', reference: ref,
          summary: `Paid from ${p.accountName}${p.note ? ` — ${p.note}` : ''}`,
          credit: 0, debit: p.amount, expenseId: expense.id,
        });
      }
    } else if (accrual) {
      entries.push({
        date, type: accrual.kind === 'reversal' ? 'Accrual Reversal' : 'Accrual',
        reference: ref,
        summary: `${accrual.memo || 'Period-end accrual'} (Accrued Expenses, bill ${accrual.occurrenceDate})`,
        credit: 0, debit: 0, expenseId: expense.id,
      });
    } else {
      entries.push({
        date, type: 'Expense', reference: ref,
        summary: `${expenseCategoryLabel(expense)}${expenseMemo(expense) ? ` — ${expenseMemo(expense)}` : ''}`
          + `${purchaseLineSearchText(parseInventoryPurchase(expense.description)?.lines).trim() ? ` · ${purchaseLineSearchText(parseInventoryPurchase(expense.description)?.lines).trim()}` : ''} (paid)`,
        credit: 0, debit: 0, expenseId: expense.id,
      });
    }
  }
  // Running balance always from the beginning so a filtered view still ties.
  let balance = 0;
  return entries
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(e => {
      balance = Math.round((balance + e.credit - e.debit) * 100) / 100;
      return { ...e, runningBalance: balance };
    })
    .filter(e => (!range?.from || e.date >= range.from) && (!range?.to || e.date <= range.to));
};

/** Delete guard: vendors with transactions must be deactivated instead. */
export const vendorDeleteBlockReason = (
  vendor: Vendor, expenses: any[],
): string | null => {
  const count = (expenses || [])
    .filter(e => nameKey(expensePayee(e)) === nameKey(vendor.name)).length;
  return count > 0
    ? `"${vendor.name}" has ${count} transaction(s) and cannot be deleted. Deactivate it instead — history and ledger stay intact.`
    : null;
};

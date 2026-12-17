// QBO/Xero-style Reports centre catalogue + extra summary reports.
// Presentation/aggregation only: every total comes from lib/accounting.ts
// (profitAndLoss / receivables / payables / balanceSheet) unchanged, so
// centre reports tie to the QBO-format statements exactly.

import { profitAndLoss, type AccountingData } from './accounting';

export type ReportKey =
  | 'pl' | 'bs' | 'cf'
  | 'ar' | 'custBal'
  | 'ap' | 'vendBal'
  | 'inventory' | 'invDetail'
  | 'salesCat' | 'salesDish';

export interface ReportDef {
  key: ReportKey;
  name: string;
  description: string;
}

export interface ReportGroup {
  title: string;
  reports: ReportDef[];
}

/** QBO Reports centre grouping (Business overview / Who owes you / ...). */
export const REPORT_GROUPS: ReportGroup[] = [
  {
    title: 'Business overview',
    reports: [
      { key: 'pl', name: 'Profit and Loss', description: 'Income, cost of goods sold and expenses for the period (accrual).' },
      { key: 'bs', name: 'Balance Sheet', description: 'Assets, liabilities and equity as of the selected date.' },
      { key: 'cf', name: 'Statement of Cash Flows', description: 'Cash in and out: operating, investing and financing activities.' },
    ],
  },
  {
    title: 'Who owes you',
    reports: [
      { key: 'ar', name: 'A/R Aging Summary', description: 'Customer balances by how long they have been outstanding.' },
      { key: 'custBal', name: 'Customer Balance Summary', description: 'Total amount each customer owes you.' },
    ],
  },
  {
    title: 'What you owe',
    reports: [
      { key: 'ap', name: 'A/P Aging Summary', description: 'Vendor bills by due-date aging bucket.' },
      { key: 'vendBal', name: 'Vendor Balance Summary', description: 'Total amount you owe each vendor.' },
    ],
  },
  {
    title: 'Inventory',
    reports: [
      { key: 'inventory', name: 'Inventory Valuation Summary', description: 'Qty, weighted-average rate and asset value per item.' },
      { key: 'invDetail', name: 'Inventory Items Detail', description: 'Every inventory item with qty on hand, WAC and value; click for history.' },
    ],
  },
  {
    title: 'Sales',
    reports: [
      { key: 'salesCat', name: 'Sales by Category', description: 'Revenue per menu category for the period.' },
      { key: 'salesDish', name: 'Sales by Dish', description: 'Qty sold and revenue per dish for the period.' },
    ],
  },
];

export const ALL_REPORTS: ReportDef[] = REPORT_GROUPS.flatMap(g => g.reports);

export const reportName = (key: ReportKey): string =>
  ALL_REPORTS.find(r => r.key === key)?.name || key;

/** Centre search: matches report name, description or group title. */
export const filterReportGroups = (query: string): ReportGroup[] => {
  const q = query.trim().toLowerCase();
  if (!q) return REPORT_GROUPS;
  return REPORT_GROUPS
    .map(g => ({
      title: g.title,
      reports: g.title.toLowerCase().includes(q)
        ? g.reports
        : g.reports.filter(r =>
            r.name.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)),
    }))
    .filter(g => g.reports.length > 0);
};

const num = (v: unknown): number => Number(v) || 0;
const money = (n: number): number => Math.round(n * 100) / 100;

export interface SalesByDishRow { dish: string; qty: number; amount: number }

/**
 * Sales by Dish for the period, from sale line items. Dish name strips the
 * size suffix billing adds ("Chicken White Handi — 2kg" -> dish), qty is
 * line quantity. Total amount ties to item revenue in Profit and Loss
 * (sales without line items are excluded, same as category split).
 */
export const salesByDish = (
  data: AccountingData, start: Date, end: Date,
): { rows: SalesByDishRow[]; totalQty: number; totalAmount: number } => {
  const map = new Map<string, SalesByDishRow>();
  for (const sale of data.sales) {
    const d = sale?.saleDate ? new Date(sale.saleDate) : null;
    if (!d || Number.isNaN(d.getTime()) || d < start || d > end) continue;
    const items = Array.isArray(sale.items) ? sale.items : [];
    for (const item of items) {
      const raw = String(item?.productName || item?.name || 'Unnamed dish');
      const dish = raw.split(' — ')[0].trim() || raw;
      const amount = item?.totalPrice != null
        ? num(item.totalPrice) : num(item?.unitPrice) * num(item?.quantity);
      const row = map.get(dish) || { dish, qty: 0, amount: 0 };
      row.qty += num(item?.quantity);
      row.amount += amount;
      map.set(dish, row);
    }
  }
  const rows = [...map.values()]
    .map(r => ({ dish: r.dish, qty: money(r.qty), amount: money(r.amount) }))
    .sort((a, b) => b.amount - a.amount);
  return {
    rows,
    totalQty: money(rows.reduce((a, r) => a + r.qty, 0)),
    totalAmount: money(rows.reduce((a, r) => a + r.amount, 0)),
  };
};

/** Sales by Category = the P&L revenue split (single calculation source). */
export const salesByCategory = (data: AccountingData, start: Date, end: Date) => {
  const pl = profitAndLoss(data, start, end);
  return { rows: pl.revenueByCategory, total: pl.totalRevenue };
};

/** Customize toggle: hide zero-amount lines (totals/sections always stay). */
export const visibleReportRows = <T extends { amount?: number; kind: string }>(
  rows: T[], showZeroRows: boolean,
): T[] => (showZeroRows
  ? rows
  : rows.filter(r => r.kind !== 'line' || (r.amount ?? 0) !== 0));

// Inventory purchases (ingredients + ready-made/purchased dishes) flowing
// through Bills & Expenses (Talha, 2026-12-17).
//
// Accounting (accrual): a purchase is capitalised to inventory on the
// purchase/bill date — never a P&L expense. Paid-now purchases move cash/bank;
// bill purchases create Accounts Payable paid later in parts. COGS hits P&L
// only when the item is sold/consumed, at weighted average cost.
//
// Storage: paid-now purchase = `expenses` row, category 'Inventory Purchase',
// description `invpurchase:v1:{json}` (paidFromAccountId set, cash deducted
// through the existing expense ledger). Bill purchase = bill row (bill:v1:)
// with kind 'inventory' + purchase lines. Both sync across devices; P&L
// excludes them (see lib/accounting.ts).

import { roundMoney, weightedAverageCost } from './recipes';
import { cleanCategoryLines, type CategoryLine } from './categoryLines';

export const INVENTORY_PURCHASE_PREFIX = 'invpurchase:v1:';
export const INVENTORY_PURCHASE_CATEGORY = 'Inventory Purchase';

export type InventoryItemKind = 'ingredient' | 'readyMade';

export interface InventoryPurchaseLine {
  productId: string;
  name: string;
  /** Optional free-text line description (QBO/Xero Item details column).
   *  Absent on lines recorded before 2026-12-18 — loads as blank. */
  description?: string;
  itemKind: InventoryItemKind;
  unit: string;
  qty: number;
  rate: number;
  amount: number;
  /** Stock/WAC before this purchase (effective stock for ready-made). */
  prevQty: number;
  prevWac: number;
  newQty: number;
  newWac: number;
}

export interface InventoryPurchaseData {
  vendor: string;
  description: string;
  lines: InventoryPurchaseLine[];
  /** QBO Category details lines on the same transaction (P&L expense);
   *  item lines stay capitalised. Total = items + category lines. */
  categoryLines?: CategoryLine[];
  paymentMethod?: string;
  refNo?: string;
}

const cleanLine = (row: any): InventoryPurchaseLine | null => {
  const qty = Number(row?.qty) || 0;
  const rate = Number(row?.rate) || 0;
  if (!row?.productId || qty <= 0) return null;
  const description = String(row.description || '').trim();
  return {
    productId: String(row.productId),
    name: String(row.name || 'Item'),
    ...(description ? { description } : {}),
    itemKind: row.itemKind === 'readyMade' ? 'readyMade' : 'ingredient',
    unit: String(row.unit || 'piece'),
    qty,
    rate,
    amount: roundMoney(Number(row.amount) || qty * rate),
    prevQty: Number(row.prevQty) || 0,
    prevWac: Number(row.prevWac) || 0,
    newQty: Number(row.newQty) || 0,
    newWac: Number(row.newWac) || 0,
  };
};

export const cleanPurchaseLines = (value: unknown): InventoryPurchaseLine[] =>
  Array.isArray(value)
    ? value.map(cleanLine).filter((l): l is InventoryPurchaseLine => !!l)
    : [];

export const isInventoryPurchaseExpense = (expense: { description?: string | null }): boolean =>
  typeof expense?.description === 'string'
  && expense.description.startsWith(INVENTORY_PURCHASE_PREFIX);

export const serializeInventoryPurchase = (data: InventoryPurchaseData): string =>
  INVENTORY_PURCHASE_PREFIX + JSON.stringify(data);

export const parseInventoryPurchase = (description: unknown): InventoryPurchaseData | null => {
  if (typeof description !== 'string' || !description.startsWith(INVENTORY_PURCHASE_PREFIX)) return null;
  try {
    const parsed = JSON.parse(description.slice(INVENTORY_PURCHASE_PREFIX.length));
    const categoryLines = cleanCategoryLines(parsed?.categoryLines);
    return {
      vendor: String(parsed?.vendor || ''),
      description: String(parsed?.description || ''),
      lines: cleanPurchaseLines(parsed?.lines),
      ...(categoryLines.length ? { categoryLines } : {}),
      ...(parsed?.paymentMethod ? { paymentMethod: String(parsed.paymentMethod) } : {}),
      ...(parsed?.refNo ? { refNo: String(parsed.refNo) } : {}),
    };
  } catch {
    return null;
  }
};

export const purchaseLinesTotal = (lines: InventoryPurchaseLine[]): number =>
  roundMoney(lines.reduce((acc, l) => acc + l.amount, 0));

/**
 * Apply a purchase to an item's stock/WAC (weighted average).
 * baseQty/baseWac are the EFFECTIVE stock before (0 for a ready-made dish
 * whose opening stock was never set, ignoring the seeded 9999 placeholder).
 */
export const applyPurchase = (
  baseQty: number,
  baseWac: number,
  qty: number,
  rate: number,
): { newQty: number; newWac: number; amount: number } => ({
  newQty: Math.round(((Number(baseQty) || 0) + qty) * 1e6) / 1e6,
  newWac: weightedAverageCost(baseQty, baseWac, qty, rate),
  amount: roundMoney(qty * rate),
});

/**
 * Reverse a purchase line (delete of an unpaid bill / paid purchase).
 * Blocked when current stock is below the purchased qty (already consumed).
 * WAC is recomputed from remaining inventory value.
 */
export const reversePurchase = (
  currentQty: number,
  currentWac: number,
  line: InventoryPurchaseLine,
): { ok: boolean; newQty: number; newWac: number; reason?: string } => {
  const qty = Number(currentQty) || 0;
  if (qty + 1e-9 < line.qty) {
    return {
      ok: false, newQty: qty, newWac: Number(currentWac) || 0,
      reason: `${line.name}: only ${qty} ${line.unit} in stock, purchase was ${line.qty} ${line.unit} — stock already consumed, cannot reverse. Adjust stock first or keep the purchase.`,
    };
  }
  const newQty = Math.round((qty - line.qty) * 1e6) / 1e6;
  const remainingValue = roundMoney(qty * (Number(currentWac) || 0) - line.amount);
  const newWac = newQty > 0 ? roundMoney(Math.max(0, remainingValue) / newQty) : 0;
  return { ok: true, newQty, newWac };
};

/** Human summary, e.g. "Sada Naan 100 piece @ Rs 10; Chicken 50 kg @ Rs 700 — Fresh". */
export const purchaseSummary = (lines: InventoryPurchaseLine[]): string =>
  lines.map(l => `${l.name} ${l.qty} ${l.unit} @ Rs ${l.rate}`
    + (l.description ? ` — ${l.description}` : '')).join('; ');

/** Item names + line descriptions, for list search matching. */
export const purchaseLineSearchText = (lines: InventoryPurchaseLine[] | undefined): string =>
  (lines || []).map(l => `${l.name} ${l.description || ''}`).join(' ');

// Account registers / ledgers (QBO account-register style), derived from
// recorded data — no separate ledger table to drift out of sync.
//
// Inventory item ledger (e.g. Inventory - Rice):
//   Debit  : purchases (Bill / paid Expense inventory-purchase lines)
//   Credit : sale COGS (ingredientConsumption snapshots on sales)
//   Adjustments/opening stock: inventory_logs entries.
// Any remaining difference to the item's current qty x WAC (opening stock
// entered before ledger records, unpaid-no-bill purchases, old data) is
// shown as one explicit "Opening / prior balance" line, so the ledger
// balance ALWAYS equals the COA balance and the Inventory report value.

import type { AccountingData } from './accounting';
import { expenseCategoryBreakdown, expenseMemo, expensePayee, parseBillData, toBill } from './bills';
import { parseInventoryPurchase } from './inventory';
import { accrualSignedAmount, parseAccrual } from './accrual';
import { ingredientValue, isIngredient, purchasedStock, purchasedValue, roundMoney } from './recipes';
import { linkForItem, type CoaAccount, type CoaDocument } from './coa';
import { parseStaffFood } from './staffFood';

export interface LedgerEntry {
  date: string;
  type: string;
  description: string;
  qtyIn: number;
  qtyOut: number;
  rate: number;
  debit: number;
  credit: number;
  runningQty: number;
  runningBalance: number;
  /** Vendor / customer name (QBO register "Name" column). */
  name?: string;
  /** Inventory item name, for parent-inventory detail. */
  itemName?: string;
  /** Bill / expense / sale reference. */
  reference?: string;
  /** True for the explicit opening/prior reconciling line. */
  isPlug?: boolean;
}

type RawEntry = Omit<LedgerEntry, 'runningQty' | 'runningBalance'>;

const finish = (entries: RawEntry[]): LedgerEntry[] => {
  const sorted = [...entries].sort((a, b) => a.date.localeCompare(b.date));
  let qty = 0;
  let balance = 0;
  return sorted.map(entry => {
    qty = Math.round((qty + entry.qtyIn - entry.qtyOut) * 1e6) / 1e6;
    balance = roundMoney(balance + entry.debit - entry.credit);
    return { ...entry, runningQty: qty, runningBalance: balance };
  });
};

export interface LedgerData extends AccountingData {
  inventoryLogs?: any[];
}

const dateStr = (value: unknown): string => {
  const d = value ? new Date(value as any) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
};

/** Ledger for one inventory item's own account (Inventory - Rice etc.). */
export const itemLedger = (
  data: LedgerData, product: any, kind: 'ingredient' | 'readyMade',
): LedgerEntry[] => {
  const entries: RawEntry[] = [];
  for (const expense of data.expenses || []) {
    const bill = parseBillData(expense.description);
    const paid = parseInventoryPurchase(expense.description);
    const lines = bill?.kind === 'inventory' ? (bill.purchaseLines || [])
      : paid ? paid.lines : [];
    const vendor = bill?.vendor || paid?.vendor || '';
    for (const line of lines) {
      if (line.productId !== product.id) continue;
      entries.push({
        date: dateStr(expense.expenseDate || expense.createdAt),
        type: bill ? 'Bill' : 'Expense Purchase',
        description: `${vendor || 'Supplier'} — ${line.qty} ${line.unit} @ Rs ${line.rate}`
          + `${line.description ? ` — ${line.description}` : ''} (ref ${String(expense.id).slice(-6).toUpperCase()})`,
        qtyIn: line.qty, qtyOut: 0, rate: line.rate,
        debit: line.amount, credit: 0,
        name: vendor || 'Supplier', itemName: product.name,
        reference: String(expense.id).slice(-6).toUpperCase(),
      });
    }
  }
  for (const sale of data.sales || []) {
    for (const item of Array.isArray(sale.items) ? sale.items : []) {
      for (const line of Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : []) {
        if (line.ingredientId !== product.id) continue;
        entries.push({
          date: dateStr(sale.saleDate || sale.createdAt),
          type: 'Sale COGS',
          description: `${item.productName || item.dishName || 'Sale'} — COGS at WAC`,
          qtyIn: 0, qtyOut: Number(line.qty) || 0, rate: Number(line.unitCost) || 0,
          debit: 0, credit: Number(line.totalCost) || 0,
          name: sale.customerName || '', itemName: product.name,
          reference: String(sale.id || '').slice(-6).toUpperCase(),
        });
      }
    }
  }
  for (const expense of data.expenses || []) {
    const staffFood = parseStaffFood(expense.description);
    if (!staffFood) continue;
    for (const line of staffFood.consumption) {
      if (line.ingredientId !== product.id) continue;
      entries.push({
        date: dateStr(expense.expenseDate || expense.createdAt),
        type: 'Staff Food',
        description: `${staffFood.dishName} (${staffFood.sizeLabel}) — staff meal for ${staffFood.staffName} at WAC`,
        qtyIn: 0, qtyOut: Number(line.qty) || 0, rate: Number(line.unitCost) || 0,
        debit: 0, credit: Number(line.totalCost) || 0,
        name: staffFood.staffName, itemName: product.name,
        reference: String(expense.id || '').slice(-6).toUpperCase(),
      });
    }
  }
  const wac = kind === 'ingredient'
    ? (Number(product.costPrice) || 0) : purchasedStock(product).wac;
  for (const log of data.inventoryLogs || []) {
    if (log.productId !== product.id) continue;
    const reason = String(log.reason || '');
    const isAdjustment = reason.startsWith('Stock adjustment');
    const isOpening = reason.startsWith('Opening stock');
    if (!isAdjustment && !isOpening) continue;
    const change = Number(log.change ?? log.quantityChange) || 0;
    if (change === 0) continue;
    const amount = roundMoney(Math.abs(change) * wac);
    entries.push({
      date: dateStr(log.createdAt),
      type: isOpening ? 'Opening' : 'Adjustment',
      description: reason,
      qtyIn: change > 0 ? change : 0, qtyOut: change < 0 ? -change : 0,
      rate: wac,
      debit: change > 0 ? amount : 0, credit: change < 0 ? amount : 0,
    });
  }
  // Reconcile to current stock value with an explicit opening/prior line.
  const currentQty = kind === 'ingredient'
    ? (Number(product.stockQuantity) || 0) : purchasedStock(product).qty;
  const currentValue = kind === 'ingredient' ? ingredientValue(product) : purchasedValue(product);
  const derivedQty = entries.reduce((acc, e) => acc + e.qtyIn - e.qtyOut, 0);
  const derivedValue = roundMoney(entries.reduce((acc, e) => acc + e.debit - e.credit, 0));
  const qtyDiff = Math.round((currentQty - derivedQty) * 1e6) / 1e6;
  const valueDiff = roundMoney(currentValue - derivedValue);
  if (qtyDiff !== 0 || valueDiff !== 0) {
    entries.push({
      date: '0000-01-01',
      type: 'Opening',
      description: 'Opening / prior balance (stock before ledger records)', isPlug: true,
      qtyIn: qtyDiff > 0 ? qtyDiff : 0, qtyOut: qtyDiff < 0 ? -qtyDiff : 0,
      rate: qtyDiff !== 0 ? roundMoney(Math.abs(valueDiff / qtyDiff)) : wac,
      debit: valueDiff > 0 ? valueDiff : 0, credit: valueDiff < 0 ? -valueDiff : 0,
    });
  }
  return finish(entries);
};

/** Register for any COA account where underlying data exists. */
export const accountLedger = (
  data: LedgerData, coa: CoaDocument, account: CoaAccount,
  items: Array<{ product: any; kind: 'ingredient' | 'readyMade' }>,
): LedgerEntry[] => {
  if (account.type === 'Inventory') {
    const descendantIds = new Set<string>([account.id]);
    let grew = true;
    while (grew) {
      grew = false;
      for (const a of coa.accounts) {
        if (a.parentId && descendantIds.has(a.parentId) && !descendantIds.has(a.id)) {
          descendantIds.add(a.id); grew = true;
        }
      }
    }
    const merged: LedgerEntry[] = [];
    for (const { product, kind } of items) {
      if (!descendantIds.has(linkForItem(coa, product.id, kind).inventoryAccountId)) continue;
      for (const entry of itemLedger(data, product, kind)) {
        merged.push({ ...entry, itemName: product.name, description: `${product.name}: ${entry.description}` });
      }
    }
    return finish(merged);
  }
  const entries: RawEntry[] = [];
  if (account.type === 'Expense' || account.type === 'Other Expense' || account.type === 'Other Income') {
    for (const expense of data.expenses || []) {
      const bill = parseBillData(expense.description);
      for (const line of expenseCategoryBreakdown(expense)) {
        if (line.category.toLowerCase() !== account.name.toLowerCase()) continue;
        const accrual = parseAccrual(expense.description);
        entries.push({
          date: dateStr(expense.expenseDate || expense.createdAt),
          type: accrual ? (accrual.kind === 'reversal' ? 'Accrual Reversal' : 'Accrual')
            : bill ? 'Bill' : 'Expense',
          description: `${expensePayee(expense) ? `${expensePayee(expense)} — ` : ''}${line.description || expenseMemo(expense) || account.name}`,
          qtyIn: 0, qtyOut: 0, rate: 0,
          debit: Math.max(0, Number(line.amount) || 0),
          credit: Math.max(0, -(Number(line.amount) || 0)),
          name: expensePayee(expense) || expense.vendor || '',
          reference: String(expense.id).slice(-6).toUpperCase(),
        });
      }
    }
  } else if (account.type === 'Accounts Payable') {
    for (const expense of data.expenses || []) {
      const bill = toBill(expense);
      if (!bill) continue;
      entries.push({
        date: dateStr(expense.expenseDate || expense.createdAt), type: 'Bill',
        description: `${bill.data.vendor} — ${bill.data.description || expense.category}`,
        qtyIn: 0, qtyOut: 0, rate: 0, debit: 0, credit: bill.total,
      });
      for (const payment of bill.data.payments) {
        entries.push({
          date: payment.date, type: 'Bill Payment',
          description: `${bill.data.vendor} — paid from ${payment.accountName}`,
          qtyIn: 0, qtyOut: 0, rate: 0, debit: payment.amount, credit: 0,
          name: bill.data.vendor, reference: String(expense.id).slice(-6).toUpperCase(),
        });
      }
    }
  } else if (account.id === 'accrued-expenses' || account.type === 'Other Current Liability') {
    for (const expense of data.expenses || []) {
      const accrual = parseAccrual(expense.description);
      if (!accrual) continue;
      const signed = accrualSignedAmount(expense);
      entries.push({
        date: dateStr(expense.expenseDate || expense.createdAt),
        type: accrual.kind === 'reversal' ? 'Accrual Reversal' : 'Accrual',
        description: `${accrual.vendor || accrual.templateName} — ${accrual.memo || 'Period-end accrual'} (bill ${accrual.occurrenceDate})`,
        qtyIn: 0, qtyOut: 0, rate: 0,
        debit: Math.max(0, -signed), credit: Math.max(0, signed),
        name: accrual.vendor, reference: String(expense.id).slice(-6).toUpperCase(),
      });
    }
  } else if (account.type === 'Cash' || account.type === 'Bank') {
    const financeIds = new Set((data.accounts || [])
      .filter((a: any) => !a.isArchived
        && (account.type === 'Cash' ? a.type === 'shopCash' : a.type !== 'shopCash'))
      .map((a: any) => a.id));
    for (const tx of data.financeTxs || []) {
      if (!financeIds.has(tx.accountId)) continue;
      entries.push({
        date: dateStr(tx.occurredAt), type: String(tx.type || 'Transaction'),
        description: String(tx.description || ''),
        qtyIn: 0, qtyOut: 0, rate: 0,
        debit: tx.direction === 'in' ? (Number(tx.amount) || 0) : 0,
        credit: tx.direction === 'out' ? (Number(tx.amount) || 0) : 0,
      });
    }
  } else if (account.type === 'Income') {
    for (const sale of data.sales || []) {
      entries.push({
        date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale',
        description: `Sale (${sale.paymentMethod || 'cash'})`,
        qtyIn: 0, qtyOut: 0, rate: 0, debit: 0, credit: Number(sale.totalAmount) || 0,
        name: sale.customerName || '', reference: String(sale.id || '').slice(-6).toUpperCase(),
      });
    }
  } else if (account.type === 'Cost of Goods Sold') {
    for (const sale of data.sales || []) {
      for (const item of Array.isArray(sale.items) ? sale.items : []) {
        for (const line of Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : []) {
          const kind = isIngredient((data.products || []).find((p: any) => p.id === line.ingredientId))
            ? 'ingredient' : 'readyMade';
          if (linkForItem(coa, line.ingredientId, kind).cogsAccountId !== account.id) continue;
          entries.push({
            date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale COGS',
            description: `${item.productName || 'Sale'} — ${line.name} ${line.qty} ${line.unit}`,
            qtyIn: 0, qtyOut: 0, rate: Number(line.unitCost) || 0,
            debit: Number(line.totalCost) || 0, credit: 0,
          });
        }
      }
    }
  } else if (account.type === 'Accounts Receivable') {
    for (const sale of data.sales || []) {
      const credit = sale.paymentMethod === 'credit' ? Number(sale.totalAmount) || 0
        : sale.paymentMethod === 'split' ? Number(sale.splitAmounts?.credit) || 0 : 0;
      if (credit <= 0) continue;
      entries.push({
        date: dateStr(sale.saleDate || sale.createdAt), type: 'Credit Sale',
        description: 'Credit sale (udhaar)',
        qtyIn: 0, qtyOut: 0, rate: 0, debit: credit, credit: 0,
        name: sale.customerName || '',
        reference: String(sale.id || '').slice(-6).toUpperCase(),
      });
    }
    for (const tx of data.financeTxs || []) {
      if (tx.type !== 'creditPayment') continue;
      entries.push({
        date: dateStr(tx.occurredAt), type: 'Payment Received',
        description: String(tx.description || 'Udhaar payment'),
        qtyIn: 0, qtyOut: 0, rate: 0, debit: 0, credit: Number(tx.amount) || 0,
      });
    }
  }
  return finish(entries);
};

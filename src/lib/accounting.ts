// Accrual-basis, QBO-style reports for Dawat Al-Haram – Flavour House.
//
// Rules (Talha, 2026-12-17): revenue on sale date (credit sales -> Accounts
// Receivable), COGS (recipe cost at weighted average) on sale date, expenses
// on bill/expense date (bills recognised once; payments never re-expensed),
// ingredient purchases capitalised to inventory (not expense), receipts and
// payments only move cash/bank and AR/AP.

import { ageingBucket, expenseCategoryBreakdown, parseBillData, toBill } from './bills';
import { READY_MADE_CATEGORY, dishModeOf, ingredientValue, isIngredient, purchasedValue } from './recipes';
import { MENU_DISHES } from './menuData';
import { INVENTORY_PURCHASE_CATEGORY, INVENTORY_PURCHASE_PREFIX, parseInventoryPurchase, purchaseLinesTotal } from './inventory';
import { categoryLinesTotal } from './categoryLines';
import { accrualSignedAmount, parseAccrual } from './accrual';

const MENU_DISH_CATEGORY = new Map(MENU_DISHES.map(d => [d.name, d.category]));

/** Ready-made (purchased-mode) dish rows with real, initialized stock. */
export const readyMadeProducts = (products: any[]): any[] =>
  products.filter(p => p?.category === READY_MADE_CATEGORY
    || (MENU_DISH_CATEGORY.has(p?.name)
      && dishModeOf(MENU_DISH_CATEGORY.get(p.name), p.brand) === 'purchased'));

export interface AccountingData {
  sales: any[];
  expenses: any[];
  customers: any[];
  products: any[];
  accounts: any[];
  financeTxs: any[];
}

const num = (v: unknown): number => Number(v) || 0;
const money = (n: number): number => Math.round(n * 100) / 100;
const dateOf = (v: unknown): Date | null => {
  if (!v) return null;
  const d = new Date(v as string);
  return Number.isNaN(d.getTime()) ? null : d;
};
const inRange = (d: Date | null, start: Date, end: Date): boolean =>
  !!d && d.getTime() >= start.getTime() && d.getTime() <= end.getTime();

export const saleCogs = (sale: any): number => {
  if (sale?.totalCOGS != null) return num(sale.totalCOGS);
  const items = Array.isArray(sale?.items) ? sale.items : [];
  return money(items.reduce((acc: number, i: any) =>
    acc + (i?.totalCost != null ? num(i.totalCost) : num(i?.costPrice) * num(i?.quantity)), 0));
};

export interface ProfitAndLoss {
  revenueByCategory: Array<{ category: string; amount: number }>;
  totalRevenue: number;
  cogs: number;
  grossProfit: number;
  expensesByCategory: Array<{ category: string; amount: number }>;
  totalExpenses: number;
  netProfit: number;
  salesCount: number;
}

export const profitAndLoss = (
  data: AccountingData, start: Date, end: Date,
): ProfitAndLoss => {
  const productCategory = new Map(data.products.map(p => [p.id, p.category]));
  const revenueMap = new Map<string, number>();
  let totalRevenue = 0;
  let cogs = 0;
  let salesCount = 0;
  for (const sale of data.sales) {
    if (!inRange(dateOf(sale.saleDate), start, end)) continue;
    salesCount += 1;
    totalRevenue += num(sale.totalAmount);
    cogs += saleCogs(sale);
    const items = Array.isArray(sale.items) ? sale.items : [];
    if (items.length === 0) {
      revenueMap.set('Uncategorised', (revenueMap.get('Uncategorised') || 0) + num(sale.totalAmount));
    }
    for (const item of items) {
      const category = item?.category || productCategory.get(item?.productId) || 'Uncategorised';
      const amount = item?.totalPrice != null
        ? num(item.totalPrice) : num(item?.unitPrice) * num(item?.quantity);
      revenueMap.set(category, (revenueMap.get(category) || 0) + amount);
    }
  }
  const expenseMap = new Map<string, number>();
  let totalExpenses = 0;
  for (const expense of data.expenses) {
    // Bills and immediate expenses both live here; each row is recognised
    // once on its date. Bill payments are finance payouts, not expenses.
    // Item (inventory purchase) lines are capitalised, never P&L expense;
    // Category details lines split across expense accounts.
    if (!inRange(dateOf(expense.expenseDate), start, end)) continue;
    for (const line of expenseCategoryBreakdown(expense)) {
      totalExpenses += num(line.amount);
      expenseMap.set(line.category, (expenseMap.get(line.category) || 0) + num(line.amount));
    }
  }
  const byAmountDesc = (m: Map<string, number>) =>
    [...m.entries()].map(([category, amount]) => ({ category, amount: money(amount) }))
      .sort((a, b) => b.amount - a.amount);
  totalRevenue = money(totalRevenue);
  cogs = money(cogs);
  totalExpenses = money(totalExpenses);
  return {
    revenueByCategory: byAmountDesc(revenueMap),
    totalRevenue,
    cogs,
    grossProfit: money(totalRevenue - cogs),
    expensesByCategory: byAmountDesc(expenseMap),
    totalExpenses,
    netProfit: money(totalRevenue - cogs - totalExpenses),
    salesCount,
  };
};

export interface BalanceSheet {
  cashAndBank: Array<{ name: string; type: string; balance: number }>;
  totalCashAndBank: number;
  accountsReceivable: number;
  inventory: number;
  inventoryIngredients: number;
  inventoryReadyMade: number;
  totalAssets: number;
  accountsPayable: number;
  /** Period-end accruals not yet reversed by their bill (Accrued Expenses). */
  accruedExpenses: number;
  totalLiabilities: number;
  retainedEarnings: number;
  /** Balancing opening equity: Assets - Liabilities - Retained Earnings. */
  openingBalanceEquity: number;
  totalEquity: number;
  totalLiabilitiesAndEquity: number;
  difference: number;
}

/**
 * Balance sheet as of a date. Cash/bank from the finance ledger up to the
 * date; AP from open bills (bill date - payments to date); AR and inventory
 * are current balances (no historical snapshot exists, labelled in the UI).
 * Opening balance equity is shown transparently as the balancing figure so
 * Assets = Liabilities + Equity without forcing any other number.
 */
export const balanceSheet = (data: AccountingData, asOf: Date): BalanceSheet => {
  const cashAndBank = data.accounts
    .filter(a => !a.isArchived)
    .map(account => {
      const balance = data.financeTxs
        .filter(tx => tx.accountId === account.id)
        .filter(tx => {
          const d = dateOf(tx.occurredAt);
          return d && d.getTime() <= asOf.getTime();
        })
        .reduce((acc, tx) => acc + (tx.direction === 'in' ? num(tx.amount) : -num(tx.amount)), 0);
      return { name: account.name, type: account.type, balance: money(balance) };
    });
  const totalCashAndBank = money(cashAndBank.reduce((a, r) => a + r.balance, 0));
  const accountsReceivable = money(
    data.customers.reduce((acc, c) => acc + Math.max(0, num(c.creditBalance)), 0),
  );
  const inventoryIngredients = money(
    data.products.filter(isIngredient).reduce((acc, p) => acc + ingredientValue(p), 0),
  );
  const inventoryReadyMade = money(
    readyMadeProducts(data.products).reduce((acc, p) => acc + purchasedValue(p), 0),
  );
  const inventory = money(inventoryIngredients + inventoryReadyMade);
  const totalAssets = money(totalCashAndBank + accountsReceivable + inventory);

  let accountsPayable = 0;
  for (const expense of data.expenses) {
    const billData = parseBillData(expense.description);
    if (!billData) continue;
    const billDate = dateOf(expense.expenseDate);
    if (!billDate || billDate.getTime() > asOf.getTime()) continue;
    const paidToDate = billData.payments
      .filter(p => {
        const d = dateOf(p.date.length === 10 ? `${p.date}T23:59:59` : p.date);
        return d && d.getTime() <= asOf.getTime();
      })
      .reduce((acc, p) => acc + num(p.amount), 0);
    accountsPayable += Math.max(0, num(expense.amount) - paidToDate);
  }
  accountsPayable = money(accountsPayable);

  let accruedExpenses = 0;
  for (const expense of data.expenses) {
    if (!parseAccrual(expense.description)) continue;
    const d = dateOf(expense.expenseDate);
    if (!d || d.getTime() > asOf.getTime()) continue;
    accruedExpenses += accrualSignedAmount(expense);
  }
  accruedExpenses = money(accruedExpenses);
  const totalLiabilities = money(accountsPayable + accruedExpenses);

  const epoch = new Date('2000-01-01T00:00:00');
  const retainedEarnings = profitAndLoss(data, epoch, asOf).netProfit;
  const openingBalanceEquity = money(totalAssets - totalLiabilities - retainedEarnings);
  const totalEquity = money(openingBalanceEquity + retainedEarnings);
  const totalLiabilitiesAndEquity = money(totalLiabilities + totalEquity);
  return {
    cashAndBank,
    totalCashAndBank,
    accountsReceivable,
    inventory,
    inventoryIngredients,
    inventoryReadyMade,
    totalAssets,
    accountsPayable,
    accruedExpenses,
    totalLiabilities,
    retainedEarnings,
    openingBalanceEquity,
    totalEquity,
    totalLiabilitiesAndEquity,
    difference: money(totalAssets - totalLiabilitiesAndEquity),
  };
};

export interface CashFlow {
  receiptsFromCustomers: number;
  creditPaymentsReceived: number;
  expensesPaid: number;
  billPayments: number;
  ingredientPurchasesPaid: number;
  /** All inventory purchases paid (ingredients + ready-made, paid-now + bill payments). */
  inventoryPurchasesPaid: number;
  otherPayouts: number;
  openingBalancesIn: number;
  reversalsNet: number;
  netChange: number;
  openingCash: number;
  closingCash: number;
}

/** Direct-method cash flow from the finance ledger. Transfers net to zero. */
export const cashFlow = (data: AccountingData, start: Date, end: Date): CashFlow => {
  let receiptsFromCustomers = 0;
  let creditPaymentsReceived = 0;
  let expensesPaid = 0;
  let billPayments = 0;
  let ingredientPurchasesPaid = 0;
  let otherPayouts = 0;
  let openingBalancesIn = 0;
  let reversalsNet = 0;
  let openingCash = 0;

  for (const tx of data.financeTxs) {
    const d = dateOf(tx.occurredAt);
    if (!d) continue;
    const signed = tx.direction === 'in' ? num(tx.amount) : -num(tx.amount);
    if (d.getTime() < start.getTime()) { openingCash += signed; continue; }
    if (d.getTime() > end.getTime()) continue;
    const description = String(tx.description || '');
    if (tx.type === 'sale') receiptsFromCustomers += signed;
    else if (tx.type === 'creditPayment') creditPaymentsReceived += signed;
    else if (tx.type === 'expense'
      && (tx.category === INVENTORY_PURCHASE_CATEGORY || description.startsWith(INVENTORY_PURCHASE_PREFIX))) {
      // Mixed transaction: item portion = inventory purchases paid,
      // category portion = expenses paid. Pure purchase: all inventory.
      const purchase = parseInventoryPurchase(description);
      const itemPart = purchase ? purchaseLinesTotal(purchase.lines) : -signed;
      const categoryPart = purchase?.categoryLines ? categoryLinesTotal(purchase.categoryLines) : 0;
      ingredientPurchasesPaid += Math.min(-signed, itemPart);
      expensesPaid += Math.max(0, Math.min(-signed - itemPart, categoryPart));
    }
    else if (tx.type === 'expense') expensesPaid += -signed;
    else if (tx.type === 'payout' && description.startsWith('Inventory purchase')) ingredientPurchasesPaid += -signed;
    else if (tx.type === 'payout' && description.startsWith('Bill payment:')) billPayments += -signed;
    else if (tx.type === 'payout' && description.startsWith('Ingredient purchase:')) ingredientPurchasesPaid += -signed;
    else if (tx.type === 'payout') otherPayouts += -signed;
    else if (tx.type === 'opening') openingBalancesIn += signed;
    else if (tx.type === 'transferIn' || tx.type === 'transferOut') { /* internal */ }
    else reversalsNet += signed;
  }
  const netChange = money(
    receiptsFromCustomers + creditPaymentsReceived + openingBalancesIn + reversalsNet
    - expensesPaid - billPayments - ingredientPurchasesPaid - otherPayouts,
  );
  openingCash = money(openingCash);
  return {
    receiptsFromCustomers: money(receiptsFromCustomers),
    creditPaymentsReceived: money(creditPaymentsReceived),
    expensesPaid: money(expensesPaid),
    billPayments: money(billPayments),
    ingredientPurchasesPaid: money(ingredientPurchasesPaid),
    inventoryPurchasesPaid: money(ingredientPurchasesPaid),
    otherPayouts: money(otherPayouts),
    openingBalancesIn: money(openingBalancesIn),
    reversalsNet: money(reversalsNet),
    netChange,
    openingCash,
    closingCash: money(openingCash + netChange),
  };
};

export interface ReceivableRow {
  customerId: string;
  name: string;
  phone: string;
  balance: number;
  ageing: Record<string, number>;
}

/**
 * Customer AR with FIFO ageing: credit portions of sales oldest-first,
 * allocated against total credit payments received for that customer.
 * Falls back to the customer's creditBalance as the control total.
 */
export const receivables = (data: AccountingData, today: Date = new Date()): ReceivableRow[] => {
  const rows: ReceivableRow[] = [];
  for (const customer of data.customers) {
    const balance = Math.max(0, num(customer.creditBalance));
    if (balance <= 0) continue;
    const creditSales = data.sales
      .filter(s => s.customerId === customer.id)
      .map(s => ({
        date: dateOf(s.saleDate) || today,
        credit: s.paymentMethod === 'credit' ? num(s.totalAmount)
          : s.paymentMethod === 'split' ? num(s.splitAmounts?.credit) : 0,
      }))
      .filter(s => s.credit > 0)
      .sort((a, b) => a.date.getTime() - b.date.getTime());
    const totalCredit = creditSales.reduce((a, s) => a + s.credit, 0);
    let paidAllocation = Math.max(0, totalCredit - balance);
    const ageing: Record<string, number> = {
      'Current': 0, '1 - 30': 0, '31 - 60': 0, '61 - 90': 0, '91 and over': 0,
    };
    let allocated = 0;
    for (const sale of creditSales) {
      const unpaid = Math.max(0, sale.credit - Math.min(paidAllocation, sale.credit));
      paidAllocation = Math.max(0, paidAllocation - sale.credit);
      if (unpaid > 0) {
        ageing[ageingBucket(sale.date.toISOString(), today)] += unpaid;
        allocated += unpaid;
      }
    }
    if (allocated < balance) ageing['Current'] += balance - allocated;
    rows.push({
      customerId: customer.id,
      name: customer.name || 'Customer',
      phone: customer.phone || '',
      balance: money(balance),
      ageing: Object.fromEntries(Object.entries(ageing).map(([k, v]) => [k, money(v)])),
    });
  }
  return rows.sort((a, b) => b.balance - a.balance);
};

export interface PayableRow {
  vendor: string;
  balance: number;
  bills: number;
  oldestDue: string;
  ageing: Record<string, number>;
}

export const payables = (data: AccountingData, today: Date = new Date()): PayableRow[] => {
  const byVendor = new Map<string, PayableRow>();
  for (const expense of data.expenses) {
    const bill = toBill(expense, today);
    if (!bill || bill.balance <= 0) continue;
    const vendor = bill.data.vendor || 'Vendor';
    const row = byVendor.get(vendor) || {
      vendor, balance: 0, bills: 0, oldestDue: bill.data.dueDate || '',
      ageing: { 'Current': 0, '1 - 30': 0, '31 - 60': 0, '61 - 90': 0, '91 and over': 0 },
    };
    row.balance = money(row.balance + bill.balance);
    row.bills += 1;
    if (bill.data.dueDate && (!row.oldestDue || bill.data.dueDate < row.oldestDue)) {
      row.oldestDue = bill.data.dueDate;
    }
    row.ageing[ageingBucket(bill.data.dueDate || bill.billDate, today)] =
      money(row.ageing[ageingBucket(bill.data.dueDate || bill.billDate, today)] + bill.balance);
    byVendor.set(vendor, row);
  }
  return [...byVendor.values()].sort((a, b) => b.balance - a.balance);
};

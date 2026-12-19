// QBO-style drill-down: clicking a statement line opens the transaction
// detail behind it. Detail totals tie EXACTLY to the clicked report line:
// entries before the period collapse into an Opening Balance, and any
// remaining difference (opening stock before records, customer balance
// control total, unattributed COGS, Opening Balance Equity plug) is shown
// as one explicit, flagged reconciling line — never hidden.

import { accountLedger, itemLedger, type LedgerData, type LedgerEntry } from './ledger';
import { accountById, linkForItem, type CoaDocument } from './coa';
import { expenseCategoryBreakdown, expenseMemo, expensePayee, parseBillData, toBill } from './bills';
import { INVENTORY_PURCHASE_CATEGORY, INVENTORY_PURCHASE_PREFIX, parseInventoryPurchase, purchaseLinesTotal } from './inventory';
import { categoryLinesTotal } from './categoryLines';
import { isIngredient, roundMoney } from './recipes';
import { readyMadeProducts, saleCogs } from './accounting';
import { parseStaffFood } from './staffFood';

export type DrillTarget =
  | { kind: 'account'; accountId: string }
  | { kind: 'revenueCategory'; category: string }
  | { kind: 'revenueAll' }
  | { kind: 'cashBankAll' }
  | { kind: 'expenseCategory'; category: string }
  | { kind: 'cogs' }
  | { kind: 'bankAccount'; accountId: string; name: string }
  | { kind: 'inventoryGroup'; group: 'ingredients' | 'readyMade' | 'all' }
  | { kind: 'item'; productId: string }
  | { kind: 'cashflow'; line: string }
  | { kind: 'customer'; customerId: string; name: string }
  | { kind: 'vendor'; vendor: string }
  | { kind: 'equity'; part: 'ownerCapital' | 'opening' | 'retained' | 'netIncome' };

export interface ReportDetail {
  title: string;
  subtitle: string;
  /** 'debit' accounts grow with debits; 'credit' with credits. */
  normal: 'debit' | 'credit';
  showQty: boolean;
  openingBalance: number;
  openingQty: number;
  entries: LedgerEntry[];
  /** Sum of detail entries in report-line sign. */
  periodTotal: number;
  closingBalance: number;
  /** The report line amount this detail reconciles to. */
  expected: number;
  hasPlug: boolean;
}

type Raw = Omit<LedgerEntry, 'runningQty' | 'runningBalance'>;
const raw = (e: Partial<Raw> & { date: string; type: string; description: string }): Raw => ({
  qtyIn: 0, qtyOut: 0, rate: 0, debit: 0, credit: 0, ...e,
});
const dateStr = (v: unknown): string => {
  const d = v ? new Date(v as any) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString().slice(0, 10) : '';
};
const ref = (id: unknown): string => String(id || '').slice(-6).toUpperCase();
const signed = (e: Raw, normal: 'debit' | 'credit'): number =>
  roundMoney(normal === 'debit' ? e.debit - e.credit : e.credit - e.debit);

export const inventoryItemsOf = (data: LedgerData) => [
  ...(data.products || []).filter(isIngredient)
    .map((p: any) => ({ product: p, kind: 'ingredient' as const })),
  ...readyMadeProducts(data.products || [])
    .map((p: any) => ({ product: p, kind: 'readyMade' as const })),
];

const CREDIT_NORMAL = new Set([
  'Accounts Payable', 'Credit Card', 'Other Current Liability',
  'Long-term Liability', 'Equity', 'Income', 'Other Income',
]);

/** Net-income transaction detail (sales, COGS, expenses) for equity lines. */
const netIncomeEntries = (data: LedgerData): Raw[] => {
  const entries: Raw[] = [];
  for (const sale of data.sales || []) {
    entries.push(raw({
      date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale',
      description: 'Sales income', credit: Number(sale.totalAmount) || 0,
      name: sale.customerName || '', reference: ref(sale.id),
    }));
    const cogs = saleCogs(sale);
    if (cogs) entries.push(raw({
      date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale COGS',
      description: 'Cost of goods sold', debit: cogs, reference: ref(sale.id),
    }));
  }
  for (const expense of data.expenses || []) {
    const bill = parseBillData(expense.description);
    for (const line of expenseCategoryBreakdown(expense)) {
      entries.push(raw({
        date: dateStr(expense.expenseDate || expense.createdAt),
        type: bill ? 'Bill' : 'Expense',
        description: `${line.category}${expensePayee(expense) ? ` — ${expensePayee(expense)}` : ''}`,
        debit: Number(line.amount) || 0,
        name: expensePayee(expense), reference: ref(expense.id),
      }));
    }
  }
  return entries;
};

const cashflowEntries = (data: LedgerData, line: string): Raw[] => {
  const entries: Raw[] = [];
  for (const tx of data.financeTxs || []) {
    const description = String(tx.description || '');
    const amount = Number(tx.amount) || 0;
    const isInvPurchase = (tx.type === 'expense'
      && (tx.category === INVENTORY_PURCHASE_CATEGORY || description.startsWith(INVENTORY_PURCHASE_PREFIX)))
      || (tx.type === 'payout' && (description.startsWith('Inventory purchase')
        || description.startsWith('Ingredient purchase:')));
    let bucket = '';
    if (tx.type === 'sale') bucket = 'receipts';
    else if (tx.type === 'creditPayment') bucket = 'creditPayments';
    else if (isInvPurchase) bucket = 'inventoryPurchases';
    else if (tx.type === 'expense') bucket = 'expensesPaid';
    else if (tx.type === 'payout' && description.startsWith('Bill payment:')) bucket = 'billPayments';
    else if (tx.type === 'payout') bucket = 'otherPayouts';
    else if (tx.type === 'opening') bucket = 'openingIn';
    else if (tx.type === 'transferIn' || tx.type === 'transferOut') bucket = '';
    else bucket = 'reversals';
    // Mixed paid expense splits across inventoryPurchases / expensesPaid
    // exactly as in accounting.cashFlow, so detail ties to the line.
    const purchase = tx.type === 'expense' ? parseInventoryPurchase(description) : null;
    if (purchase?.categoryLines?.length) {
      const itemPart = Math.min(amount, purchaseLinesTotal(purchase.lines));
      const categoryPart = Math.max(0, Math.min(amount - itemPart, categoryLinesTotal(purchase.categoryLines)));
      const parts: Array<[string, number, string]> = [
        ['inventoryPurchases', itemPart, `Inventory purchase — ${purchase.vendor}`],
        ['expensesPaid', categoryPart, `Expense — ${purchase.vendor}`],
      ];
      for (const [partBucket, partAmount, partDesc] of parts) {
        if (partBucket !== line || partAmount <= 0) continue;
        entries.push(raw({
          date: dateStr(tx.occurredAt), type: 'Expense',
          description: partDesc, debit: 0, credit: partAmount,
          name: purchase.vendor, reference: ref(tx.id),
        }));
      }
      continue;
    }
    if (bucket !== line) continue;
    // Cash-flow lines are shown signed (in positive, out negative) in the
    // statement; detail keeps debit = cash in, credit = cash out.
    entries.push(raw({
      date: dateStr(tx.occurredAt), type: String(tx.type || 'Transaction'),
      description: description.startsWith(INVENTORY_PURCHASE_PREFIX)
        ? `Inventory purchase — ${parseInventoryPurchase(description)?.vendor || ''}`
        : (description || line),
      debit: tx.direction === 'in' ? amount : 0,
      credit: tx.direction === 'out' ? amount : 0,
      reference: ref(tx.id),
    }));
  }
  return entries;
};

export interface DetailOptions {
  /** Period start (inclusive). Omit/epoch for as-of (balance sheet) detail. */
  start?: Date;
  end: Date;
  /** Report line amount the detail must tie to (report sign). */
  expected: number;
  /** 'period' ties entry sum to expected; 'closing' ties opening+entries. */
  tie: 'period' | 'closing';
}

export const reportDetail = (
  data: LedgerData, coa: CoaDocument, target: DrillTarget, opts: DetailOptions,
): ReportDetail => {
  const startStr = opts.start ? dateStr(opts.start) : '0000-01-01';
  const endStr = dateStr(opts.end);
  let title = '';
  let subtitle = '';
  let normal: 'debit' | 'credit' = 'debit';
  let showQty = false;
  let all: Raw[] = [];

  const items = inventoryItemsOf(data);

  switch (target.kind) {
    case 'account': {
      const account = accountById(coa, target.accountId);
      title = account?.name || target.accountId;
      subtitle = account ? `${account.type} · ${account.detailType}` : '';
      normal = account && CREDIT_NORMAL.has(account.type) ? 'credit' : 'debit';
      showQty = account?.type === 'Inventory';
      if (account) {
        if (account.id === 'opening-balance-equity') {
          all = [raw({
            date: endStr, type: 'Opening',
            description: 'Opening Balance Equity (balancing figure: opening cash/bank, stock and capital brought in)',
            credit: opts.expected, isPlug: true,
          })];
        } else if (account.id === 'retained-earnings') {
          all = netIncomeEntries(data);
        } else if (account.type === 'Equity') {
          all = [];
        } else {
          all = accountLedger(data, coa, account, items);
        }
      }
      break;
    }
    case 'revenueCategory': {
      title = target.category;
      subtitle = 'Income';
      normal = 'credit';
      const productCategory = new Map((data.products || []).map((p: any) => [p.id, p.category]));
      for (const sale of data.sales || []) {
        const saleItems = Array.isArray(sale.items) ? sale.items : [];
        if (saleItems.length === 0) {
          if (target.category === 'Uncategorised') {
            all.push(raw({
              date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale',
              description: 'Sale (no item detail)', credit: Number(sale.totalAmount) || 0,
              name: sale.customerName || '', reference: ref(sale.id),
            }));
          }
          continue;
        }
        for (const item of saleItems) {
          const category = item?.category || productCategory.get(item?.productId) || 'Uncategorised';
          if (category !== target.category) continue;
          all.push(raw({
            date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale',
            description: `${item.productName || item.dishName || 'Item'} x ${item.quantity || 1}`,
            credit: item?.totalPrice != null
              ? Number(item.totalPrice) || 0
              : (Number(item?.unitPrice) || 0) * (Number(item?.quantity) || 0),
            name: sale.customerName || '', reference: ref(sale.id),
          }));
        }
      }
      break;
    }
    case 'revenueAll': {
      title = 'Total Income';
      subtitle = 'Income — all sales';
      normal = 'credit';
      for (const sale of data.sales || []) {
        all.push(raw({
          date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale',
          description: `Sale (${sale.paymentMethod || 'cash'})`,
          credit: Number(sale.totalAmount) || 0,
          name: sale.customerName || '', reference: ref(sale.id),
        }));
      }
      break;
    }
    case 'cashBankAll': {
      title = 'Total Bank Accounts';
      subtitle = 'Cash and bank registers combined';
      const accountName = new Map((data.accounts || []).map((a: any) => [a.id, a.name]));
      for (const tx of data.financeTxs || []) {
        if (!accountName.has(tx.accountId)) continue;
        all.push(raw({
          date: dateStr(tx.occurredAt), type: String(tx.type || 'Transaction'),
          description: `${accountName.get(tx.accountId)} — ${tx.description || ''}`,
          debit: tx.direction === 'in' ? Number(tx.amount) || 0 : 0,
          credit: tx.direction === 'out' ? Number(tx.amount) || 0 : 0,
          reference: ref(tx.id),
        }));
      }
      break;
    }
    case 'expenseCategory': {
      title = target.category;
      subtitle = 'Expenses (accrual: bill/expense date)';
      for (const expense of data.expenses || []) {
        const bill = parseBillData(expense.description);
        for (const line of expenseCategoryBreakdown(expense)) {
          if (line.category !== target.category) continue;
          all.push(raw({
            date: dateStr(expense.expenseDate || expense.createdAt),
            type: bill ? 'Bill' : parseStaffFood(expense.description) ? 'Staff Food' : 'Expense',
            description: line.description || expenseMemo(expense) || target.category,
            debit: Math.max(0, Number(line.amount) || 0),
            credit: Math.max(0, -(Number(line.amount) || 0)),
            name: parseStaffFood(expense.description)?.staffName
              || expensePayee(expense) || expense.vendor || '', reference: ref(expense.id),
          }));
        }
      }
      break;
    }
    case 'cogs': {
      title = 'COGS - Food';
      subtitle = 'Cost of Goods Sold';
      showQty = true;
      let attributed = 0;
      for (const sale of data.sales || []) {
        for (const item of Array.isArray(sale.items) ? sale.items : []) {
          for (const line of Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : []) {
            attributed += Number(line.totalCost) || 0;
            all.push(raw({
              date: dateStr(sale.saleDate || sale.createdAt), type: 'Sale COGS',
              description: `${item.productName || 'Sale'} — ${line.name}`,
              qtyOut: Number(line.qty) || 0, rate: Number(line.unitCost) || 0,
              debit: Number(line.totalCost) || 0,
              itemName: line.name, name: sale.customerName || '', reference: ref(sale.id),
            }));
          }
        }
      }
      // COGS recorded on sales without consumption snapshots (old data).
      const inPeriodCogs = (data.sales || [])
        .filter((s: any) => {
          const d = dateStr(s.saleDate || s.createdAt);
          return d >= startStr && d <= endStr;
        })
        .reduce((acc: number, s: any) => acc + saleCogs(s), 0);
      const inPeriodAttributed = all
        .filter(e => e.date >= startStr && e.date <= endStr)
        .reduce((acc, e) => acc + e.debit, 0);
      const unattributed = roundMoney(inPeriodCogs - inPeriodAttributed);
      if (unattributed !== 0) {
        all.push(raw({
          date: endStr, type: 'Sale COGS',
          description: 'COGS on sales without recipe consumption detail (prior records)',
          debit: unattributed > 0 ? unattributed : 0,
          credit: unattributed < 0 ? -unattributed : 0,
          isPlug: true,
        }));
      }
      void attributed;
      break;
    }
    case 'bankAccount': {
      title = target.name;
      subtitle = 'Bank / Cash account register';
      for (const tx of data.financeTxs || []) {
        if (tx.accountId !== target.accountId) continue;
        all.push(raw({
          date: dateStr(tx.occurredAt), type: String(tx.type || 'Transaction'),
          description: String(tx.description || ''),
          debit: tx.direction === 'in' ? Number(tx.amount) || 0 : 0,
          credit: tx.direction === 'out' ? Number(tx.amount) || 0 : 0,
          reference: ref(tx.id),
        }));
      }
      break;
    }
    case 'inventoryGroup': {
      title = target.group === 'all' ? 'Inventory'
        : target.group === 'ingredients' ? 'Inventory - Ingredients' : 'Inventory - Ready-made Products';
      subtitle = 'All inventory transactions by item';
      showQty = true;
      const groupItems = items.filter(i =>
        target.group === 'all'
        || (target.group === 'ingredients' ? i.kind === 'ingredient' : i.kind === 'readyMade'));
      for (const { product, kind } of groupItems) {
        for (const entry of itemLedger(data, product, kind)) {
          all.push({ ...entry, itemName: product.name });
        }
      }
      break;
    }
    case 'item': {
      const found = items.find(i => i.product.id === target.productId);
      title = found ? `Inventory - ${found.product.name}` : 'Inventory item';
      subtitle = found ? `${found.kind === 'ingredient' ? 'Ingredient' : 'Ready-made'} · ${found.product.unit || ''}` : '';
      showQty = true;
      if (found) all = itemLedger(data, found.product, found.kind)
        .map(e => ({ ...e, itemName: found.product.name }));
      break;
    }
    case 'cashflow': {
      const labels: Record<string, string> = {
        receipts: 'Receipts from customers', creditPayments: 'Credit payments received',
        expensesPaid: 'Expenses paid', billPayments: 'Bill payments',
        inventoryPurchases: 'Inventory purchases paid', otherPayouts: 'Other payouts',
        openingIn: 'Opening balances / capital in', reversals: 'Reversals / adjustments (net)',
      };
      title = labels[target.line] || target.line;
      subtitle = 'Statement of Cash Flows detail (debit = cash in, credit = cash out)';
      all = cashflowEntries(data, target.line);
      break;
    }
    case 'customer': {
      title = target.name;
      subtitle = 'Accounts Receivable — customer detail';
      for (const sale of data.sales || []) {
        if (sale.customerId !== target.customerId) continue;
        const credit = sale.paymentMethod === 'credit' ? Number(sale.totalAmount) || 0
          : sale.paymentMethod === 'split' ? Number(sale.splitAmounts?.credit) || 0 : 0;
        if (credit > 0) {
          all.push(raw({
            date: dateStr(sale.saleDate || sale.createdAt), type: 'Credit Sale',
            description: 'Credit sale (udhaar)', debit: credit,
            name: target.name, reference: ref(sale.id),
          }));
        }
      }
      for (const tx of data.financeTxs || []) {
        if (tx.type !== 'creditPayment') continue;
        const desc = String(tx.description || '');
        if (tx.customerId && tx.customerId !== target.customerId) continue;
        if (!tx.customerId && target.name && !desc.toLowerCase().includes(target.name.toLowerCase())) continue;
        all.push(raw({
          date: dateStr(tx.occurredAt), type: 'Payment Received',
          description: desc || 'Udhaar payment', credit: Number(tx.amount) || 0,
          name: target.name, reference: ref(tx.id),
        }));
      }
      break;
    }
    case 'vendor': {
      title = target.vendor;
      subtitle = 'Accounts Payable — vendor detail';
      normal = 'credit';
      for (const expense of data.expenses || []) {
        const bill = toBill(expense);
        if (!bill || bill.data.vendor !== target.vendor) continue;
        all.push(raw({
          date: dateStr(expense.expenseDate || expense.createdAt), type: 'Bill',
          description: bill.data.description || expense.category || 'Bill',
          credit: bill.total, name: target.vendor, reference: ref(expense.id),
        }));
        for (const payment of bill.data.payments) {
          all.push(raw({
            date: payment.date, type: 'Bill Payment',
            description: `Paid from ${payment.accountName}`,
            debit: payment.amount, name: target.vendor, reference: ref(expense.id),
          }));
        }
      }
      break;
    }
    case 'equity': {
      normal = 'credit';
      if (target.part === 'opening') {
        title = 'Opening Balance Equity';
        subtitle = 'Equity';
        all = [raw({
          date: endStr, type: 'Opening',
          description: 'Opening Balance Equity (balancing figure: opening cash/bank, stock and capital brought in)',
          credit: opts.expected, isPlug: true,
        })];
      } else if (target.part === 'ownerCapital') {
        title = 'Owner Capital';
        subtitle = 'Equity';
        all = [];
      } else {
        title = target.part === 'retained' ? 'Retained Earnings' : 'Net Income';
        subtitle = target.part === 'retained'
          ? 'Equity — cumulative net income before current year'
          : 'Equity — net income, current year';
        all = netIncomeEntries(data);
      }
      break;
    }
  }

  // Period slice + opening balance (entries before the period).
  const sorted = [...all].sort((a, b) => a.date.localeCompare(b.date));
  const before = sorted.filter(e => e.date < startStr && e.date !== '0000-01-01');
  const inPeriod = sorted.filter(e =>
    (e.date >= startStr && e.date <= endStr) || e.date === '0000-01-01');
  let openingBalance = roundMoney(before.reduce((acc, e) => acc + signed(e, normal), 0));
  let openingQty = Math.round(before.reduce((acc, e) => acc + e.qtyIn - e.qtyOut, 0) * 1e6) / 1e6;
  // An opening/prior plug dated 0000-01-01 belongs to opening, not the period.
  // As-of detail (epoch start) keeps opening/prior lines visible per item;
  // period detail folds them into the Opening Balance.
  const foldPlugs = startStr > '2000-01-01';
  const plugBefore = foldPlugs ? inPeriod.filter(e => e.date === '0000-01-01') : [];
  const periodEntries = foldPlugs
    ? inPeriod.filter(e => e.date !== '0000-01-01')
    : inPeriod;
  if (plugBefore.length) {
    openingBalance = roundMoney(openingBalance
      + plugBefore.reduce((acc, e) => acc + signed(e, normal), 0));
    openingQty = Math.round((openingQty
      + plugBefore.reduce((acc, e) => acc + e.qtyIn - e.qtyOut, 0)) * 1e6) / 1e6;
  }

  let periodTotal = roundMoney(periodEntries.reduce((acc, e) => acc + signed(e, normal), 0));
  // Reconcile exactly to the clicked report line with a flagged line.
  const targetTotal = opts.tie === 'period'
    ? opts.expected
    : roundMoney(opts.expected - openingBalance);
  const diff = roundMoney(targetTotal - periodTotal);
  let hasPlug = periodEntries.some(e => e.isPlug) || plugBefore.length > 0;
  if (diff !== 0) {
    hasPlug = true;
    periodEntries.push(raw({
      date: endStr, type: 'Opening',
      description: opts.tie === 'closing'
        ? 'Opening / prior balance (reconciling to report balance)'
        : 'Prior records / reconciling amount (detail before these records)',
      debit: (normal === 'debit') === (diff > 0) ? Math.abs(diff) : 0,
      credit: (normal === 'debit') === (diff > 0) ? 0 : Math.abs(diff),
      isPlug: true,
    }));
    periodTotal = roundMoney(periodTotal + diff);
  }

  let qty = openingQty;
  let balance = openingBalance;
  const entries: LedgerEntry[] = periodEntries
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(e => {
      qty = Math.round((qty + e.qtyIn - e.qtyOut) * 1e6) / 1e6;
      balance = roundMoney(balance + signed(e, normal));
      return { ...e, runningQty: qty, runningBalance: balance };
    });

  return {
    title, subtitle, normal, showQty,
    openingBalance, openingQty, entries,
    periodTotal,
    closingBalance: roundMoney(openingBalance + periodTotal),
    expected: opts.expected,
    hasPlug,
  };
};

export { linkForItem };

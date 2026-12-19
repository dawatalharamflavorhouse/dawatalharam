// Chart of Accounts (QBO-style) for Dawat Al-Haram POS.
//
// Model: account DEFINITIONS (name/type/detail/parent/active) + inventory
// item -> account links are stored as one JSON document (see coaStore.ts).
// Balances are always COMPUTED from the underlying records (finance ledger,
// customers, bills, inventory qty x WAC, sales, expenses) — never stored —
// so the COA, P&L, Balance Sheet and Cash Flow always tie to the same source.
//
// Expense/bill rows keep storing the account NAME in `category` (existing
// data compatibility); a COA Expense account named "Rent" is the Rent
// category. Inventory items link to an Inventory account (parent
// Inventory - Ingredients / Inventory - Ready-made, or a sub-account the
// user creates) and a COGS account; purchases debit the inventory account
// (stock/WAC up), sales credit it through COGS at WAC.

import { balanceSheet, profitAndLoss, readyMadeProducts, type AccountingData } from './accounting';
import { expenseCategoryBreakdown } from './bills';
import { ingredientValue, isIngredient, purchasedValue, roundMoney } from './recipes';

export const ACCOUNT_TYPES = [
  'Bank', 'Cash', 'Accounts Receivable', 'Inventory', 'Other Current Asset',
  'Fixed Asset', 'Accounts Payable', 'Credit Card', 'Other Current Liability',
  'Long-term Liability', 'Equity', 'Income', 'Cost of Goods Sold', 'Expense',
  'Other Income', 'Other Expense',
] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export interface CoaAccount {
  id: string;
  name: string;
  type: AccountType;
  detailType: string;
  parentId?: string;
  active: boolean;
  /** Seeded system account: cannot be deactivated/deleted. */
  system?: boolean;
}

export interface ItemAccountLink {
  inventoryAccountId: string;
  cogsAccountId: string;
}
export type ItemLinks = Record<string, ItemAccountLink>;

export interface CoaDocument {
  kind: 'chart_of_accounts';
  version: 1;
  accounts: CoaAccount[];
  itemLinks: ItemLinks;
}

const sys = (id: string, name: string, type: AccountType, detailType: string, parentId?: string): CoaAccount =>
  ({ id, name, type, detailType, ...(parentId ? { parentId } : {}), active: true, system: true });

/** Standard restaurant chart of accounts, seeded idempotently by stable id. */
export const DEFAULT_COA: CoaAccount[] = [
  sys('cash-in-hand', 'Cash in Hand', 'Cash', 'Cash on hand'),
  sys('bank', 'Bank', 'Bank', 'Checking'),
  sys('accounts-receivable', 'Accounts Receivable', 'Accounts Receivable', 'Accounts Receivable (A/R)'),
  sys('inventory', 'Inventory', 'Inventory', 'Inventory'),
  sys('inventory-ingredients', 'Inventory - Ingredients', 'Inventory', 'Inventory', 'inventory'),
  sys('inventory-ready-made', 'Inventory - Ready-made', 'Inventory', 'Inventory', 'inventory'),
  sys('accounts-payable', 'Accounts Payable', 'Accounts Payable', 'Accounts Payable (A/P)'),
  sys('accrued-expenses', 'Accrued Expenses', 'Other Current Liability', 'Accrued Liabilities'),
  sys('owner-capital', 'Owner Capital', 'Equity', "Owner's Equity"),
  sys('opening-balance-equity', 'Opening Balance Equity', 'Equity', 'Opening Balance Equity'),
  sys('retained-earnings', 'Retained Earnings', 'Equity', 'Retained Earnings'),
  sys('sales-food', 'Sales - Food', 'Income', 'Sales of Product Income'),
  sys('cogs-food', 'COGS - Food', 'Cost of Goods Sold', 'Cost of Goods Sold'),
  // Expense accounts matching the existing expense categories exactly, so
  // historical bills/expenses map without changing report totals.
  sys('exp-rent', 'Rent', 'Expense', 'Rent or Lease of Buildings'),
  sys('exp-electricity', 'Electricity', 'Expense', 'Utilities'),
  sys('exp-gas', 'Gas', 'Expense', 'Utilities'),
  sys('exp-water', 'Water', 'Expense', 'Utilities'),
  sys('exp-salary', 'Salary', 'Expense', 'Payroll Expenses'),
  sys('exp-staff-food', 'Staff Food', 'Expense', 'Payroll Expenses'),
  sys('exp-utilities', 'Utilities', 'Expense', 'Utilities'),
  sys('exp-maintenance', 'Maintenance', 'Expense', 'Repairs & Maintenance'),
  sys('exp-packaging', 'Packaging', 'Expense', 'Supplies & Materials'),
  sys('exp-delivery', 'Delivery', 'Expense', 'Delivery Expense'),
  sys('exp-marketing', 'Marketing', 'Expense', 'Advertising & Marketing'),
  sys('exp-internet-phone', 'Internet & Phone', 'Expense', 'Office Expenses'),
  sys('exp-repairs', 'Repairs', 'Expense', 'Repairs & Maintenance'),
  sys('exp-miscellaneous', 'Miscellaneous', 'Expense', 'Other Miscellaneous Service Cost'),
];

export const DEFAULT_INVENTORY_ACCOUNT = { ingredient: 'inventory-ingredients', readyMade: 'inventory-ready-made' };
export const DEFAULT_COGS_ACCOUNT = 'cogs-food';

const cleanAccount = (row: any): CoaAccount | null => {
  if (!row?.id || !row?.name || !ACCOUNT_TYPES.includes(row?.type)) return null;
  return {
    id: String(row.id),
    name: String(row.name),
    type: row.type,
    detailType: String(row.detailType || row.type),
    ...(row.parentId ? { parentId: String(row.parentId) } : {}),
    active: row.active !== false,
    ...(row.system ? { system: true } : {}),
  };
};

/**
 * Merge stored COA with the seed: stored rows win by id (renames/deactivate
 * of system accounts respected except system accounts stay active), missing
 * seed accounts are added, and any existing expense category with no COA
 * account gets one auto-created (type Expense) so old data maps cleanly.
 */
export const mergeCoa = (
  stored: Partial<CoaDocument> | null | undefined,
  existingExpenseCategories: string[] = [],
): CoaDocument => {
  const byId = new Map<string, CoaAccount>();
  for (const seed of DEFAULT_COA) byId.set(seed.id, { ...seed });
  for (const row of Array.isArray(stored?.accounts) ? stored!.accounts : []) {
    const account = cleanAccount(row);
    if (!account) continue;
    const seed = byId.get(account.id);
    byId.set(account.id, seed?.system ? { ...account, active: true, system: true } : account);
  }
  const names = new Set([...byId.values()].map(a => a.name.toLowerCase()));
  for (const category of existingExpenseCategories) {
    const name = String(category || '').trim();
    if (!name || name === 'Inventory Purchase' || names.has(name.toLowerCase())) continue;
    const id = `exp-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
    if (!byId.has(id)) {
      byId.set(id, { id, name, type: 'Expense', detailType: 'Other Miscellaneous Service Cost', active: true });
      names.add(name.toLowerCase());
    }
  }
  const itemLinks: ItemLinks = {};
  for (const [productId, link] of Object.entries(stored?.itemLinks || {})) {
    if (link?.inventoryAccountId && link?.cogsAccountId) {
      itemLinks[productId] = {
        inventoryAccountId: String(link.inventoryAccountId),
        cogsAccountId: String(link.cogsAccountId),
      };
    }
  }
  return { kind: 'chart_of_accounts', version: 1, accounts: [...byId.values()], itemLinks };
};

export const accountById = (coa: CoaDocument, id: string): CoaAccount | undefined =>
  coa.accounts.find(a => a.id === id);

export const expenseAccounts = (coa: CoaDocument): CoaAccount[] =>
  coa.accounts.filter(a => a.active && (a.type === 'Expense' || a.type === 'Other Expense'))
    .sort((a, b) => a.name.localeCompare(b.name));

export const inventoryAccounts = (coa: CoaDocument): CoaAccount[] =>
  coa.accounts.filter(a => a.active && a.type === 'Inventory');

export const cogsAccounts = (coa: CoaDocument): CoaAccount[] =>
  coa.accounts.filter(a => a.active && a.type === 'Cost of Goods Sold');

/** Link for an inventory item, defaulting by kind when not assigned. */
export const linkForItem = (
  coa: CoaDocument, productId: string, kind: 'ingredient' | 'readyMade',
): ItemAccountLink => coa.itemLinks[productId] || {
  inventoryAccountId: DEFAULT_INVENTORY_ACCOUNT[kind],
  cogsAccountId: DEFAULT_COGS_ACCOUNT,
};

const inRange = (value: unknown, start: Date, end: Date): boolean => {
  const d = value ? new Date(value as any) : null;
  return !!d && !Number.isNaN(d.getTime()) && d >= start && d <= end;
};

/**
 * Computed balance per account id. Balance-sheet accounts are as of `end`;
 * income/COGS/expense accounts are for the start..end period.
 */
export const accountBalances = (
  data: AccountingData, coa: CoaDocument, start: Date, end: Date,
): Record<string, number> => {
  const bs = balanceSheet(data, end);
  const pl = profitAndLoss(data, start, end);
  const balances: Record<string, number> = {};
  const set = (id: string, amount: number) => { balances[id] = roundMoney((balances[id] || 0) + amount); };

  // Cash & bank from the finance ledger (shopCash -> Cash in Hand,
  // online/bank accounts -> Bank).
  for (const row of bs.cashAndBank) {
    const account = (data.accounts || []).find((a: any) => a.name === row.name && !a.isArchived);
    set(account?.type === 'shopCash' ? 'cash-in-hand' : 'bank', row.balance);
  }
  set('accounts-receivable', bs.accountsReceivable);
  set('accounts-payable', bs.accountsPayable);
  set('accrued-expenses', bs.accruedExpenses);
  set('opening-balance-equity', bs.openingBalanceEquity);
  set('retained-earnings', bs.retainedEarnings);
  set('sales-food', pl.totalRevenue);

  // Inventory value per linked account (item detail in Inventory report).
  for (const product of data.products || []) {
    if (isIngredient(product)) {
      set(linkForItem(coa, product.id, 'ingredient').inventoryAccountId, ingredientValue(product));
    }
  }
  for (const product of readyMadeProducts(data.products || [])) {
    set(linkForItem(coa, product.id, 'readyMade').inventoryAccountId, purchasedValue(product));
  }
  // Parent accounts roll up sub-accounts, deepest first.
  const depth = (account: CoaAccount): number => {
    let d = 0; let current: CoaAccount | undefined = account;
    while (current?.parentId && d < 10) {
      d += 1;
      current = coa.accounts.find(a => a.id === current!.parentId);
    }
    return d;
  };
  for (const account of [...coa.accounts].sort((a, b) => depth(b) - depth(a))) {
    if (account.parentId) set(account.parentId, balances[account.id] || 0);
  }

  // COGS per linked COGS account, attributed from sale consumption lines;
  // any COGS not attributable to an item falls to COGS - Food.
  let attributed = 0;
  for (const sale of data.sales || []) {
    if (!inRange(sale.saleDate || sale.createdAt, start, end)) continue;
    for (const item of Array.isArray(sale.items) ? sale.items : []) {
      for (const line of Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : []) {
        const kind = isIngredient((data.products || []).find((p: any) => p.id === line.ingredientId))
          ? 'ingredient' : 'readyMade';
        set(linkForItem(coa, line.ingredientId, kind).cogsAccountId, Number(line.totalCost) || 0);
        attributed += Number(line.totalCost) || 0;
      }
    }
  }
  set(DEFAULT_COGS_ACCOUNT, roundMoney(pl.cogs - attributed));

  // Expenses by account name, accrual, split by Category details lines;
  // inventory item lines are capitalised and never land here.
  const byName = new Map(coa.accounts.map(a => [a.name.toLowerCase(), a]));
  for (const expense of data.expenses || []) {
    if (!inRange(expense.expenseDate || expense.createdAt, start, end)) continue;
    for (const line of expenseCategoryBreakdown(expense)) {
      const account = byName.get(line.category.toLowerCase());
      if (account && (account.type === 'Expense' || account.type === 'Other Expense' || account.type === 'Other Income')) {
        set(account.id, Number(line.amount) || 0);
      }
    }
  }
  for (const account of coa.accounts) {
    if (balances[account.id] === undefined) balances[account.id] = 0;
  }
  return balances;
};

/** QBO report section for an account type. */
export const reportSection = (type: AccountType): string => {
  switch (type) {
    case 'Bank': case 'Cash': case 'Accounts Receivable': case 'Inventory':
    case 'Other Current Asset': return 'Current Assets';
    case 'Fixed Asset': return 'Fixed Assets';
    case 'Accounts Payable': case 'Credit Card': case 'Other Current Liability':
      return 'Current Liabilities';
    case 'Long-term Liability': return 'Long-term Liabilities';
    case 'Equity': return 'Equity';
    case 'Income': case 'Other Income': return 'Income';
    case 'Cost of Goods Sold': return 'Cost of Goods Sold';
    default: return 'Expenses';
  }
};

/** Own ledger account id for an inventory item, e.g. Inventory - Rice. */
export const itemAccountId = (productId: string): string => `inv-item-${productId}`;

/**
 * Every inventory item gets its OWN ledger account under Inventory -
 * Ingredients / Inventory - Ready-made (Talha: "we purchase rice, we create
 * COA for Rice... Rice should go to its own ledger"). Idempotent: existing
 * item accounts/links are kept; items linked only to a parent group (or not
 * linked) get their own account created and linked.
 */
export const ensureItemAccounts = (
  coa: CoaDocument,
  items: Array<{ id: string; name: string; kind: 'ingredient' | 'readyMade' }>,
): { coa: CoaDocument; changed: boolean } => {
  const accounts = [...coa.accounts];
  const itemLinks = { ...coa.itemLinks };
  let changed = false;
  for (const item of items) {
    const ownId = itemAccountId(item.id);
    const link = itemLinks[item.id];
    const linkedAccount = link ? accounts.find(a => a.id === link.inventoryAccountId) : undefined;
    const hasOwnLedger = !!linkedAccount && linkedAccount.id !== 'inventory'
      && linkedAccount.id !== DEFAULT_INVENTORY_ACCOUNT.ingredient
      && linkedAccount.id !== DEFAULT_INVENTORY_ACCOUNT.readyMade;
    if (!accounts.some(a => a.id === ownId) && !hasOwnLedger) {
      accounts.push({
        id: ownId, name: `Inventory - ${item.name}`, type: 'Inventory',
        detailType: 'Inventory', parentId: DEFAULT_INVENTORY_ACCOUNT[item.kind], active: true,
      });
      changed = true;
    }
    if (!hasOwnLedger) {
      itemLinks[item.id] = {
        inventoryAccountId: ownId,
        cogsAccountId: link?.cogsAccountId || DEFAULT_COGS_ACCOUNT,
      };
      changed = true;
    }
  }
  return { coa: { ...coa, accounts, itemLinks }, changed };
};

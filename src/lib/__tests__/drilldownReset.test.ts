import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureItemAccounts, mergeCoa } from '../coa';
import { balanceSheet, profitAndLoss } from '../accounting';
import { reportDetail } from '../reportDetail';
import { applyResetToCoa, planInventoryReset } from '../inventoryReset';
import { serializeBill } from '../bills';
import { serializeInventoryPurchase } from '../inventory';
import { serializeRecipe } from '../recipes';
import { MENU_DISHES } from '../menuData';
import type { LedgerData } from '../ledger';

// Worked example: Rice bought 100kg@200 on bill + 50kg@230 paid, Chicken
// opening 3kg@600, pulao sale uses 2kg rice (COGS 420), rent bill 10,000
// part-paid 4,000. Drill-down detail must tie to every report line.
const buildData = (): LedgerData => {
  const rice = {
    id: 'rice1', name: 'Rice', category: 'Ingredient', unit: 'kg',
    stockQuantity: 148, costPrice: 210,
  };
  const chicken = {
    id: 'chicken1', name: 'Chicken', category: 'Ingredient', unit: 'kg',
    stockQuantity: 3, costPrice: 600,
  };
  const naan = {
    id: 'naan1', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece',
    stockQuantity: 90, costPrice: 10, sellingPrice: 30,
    brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true }),
  };
  const pulao = {
    id: 'pulao1', name: 'Special Chicken Murgh Pulao', category: 'Rice / Pulao',
    unit: 'portion', stockQuantity: 9999, costPrice: 0, sellingPrice: 440,
    brand: serializeRecipe({
      half: [{ ingredientId: 'rice1', qty: 0.1 }, { ingredientId: 'chicken1', qty: 0.2 }],
      full: [{ ingredientId: 'rice1', qty: 0.2 }],
      regular: [], mode: 'cooked',
    }),
  };
  return {
    sales: [{
      id: 's1', totalAmount: 5000, totalCOGS: 420, paymentMethod: 'cash',
      customerName: 'Walk-in', saleDate: '2026-12-12T12:00:00.000Z',
      items: [{
        productId: 'pulao1', productName: 'Special Chicken Murgh Pulao — Full',
        category: 'Rice / Pulao', quantity: 1, totalPrice: 5000, totalCost: 420,
        ingredientConsumption: [{
          ingredientId: 'rice1', name: 'Rice', unit: 'kg', qty: 2,
          unitCost: 210, totalCost: 420, stockInHand: 150, shortfall: 0,
        }],
      }],
    }],
    expenses: [
      {
        id: 'bill1', category: 'Inventory Purchase', amount: 20000,
        expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: null,
        description: serializeBill({
          vendor: 'Rice Supplier', dueDate: '2026-12-20', description: '', payments: [],
          kind: 'inventory',
          purchaseLines: [{
            productId: 'rice1', name: 'Rice', itemKind: 'ingredient', unit: 'kg',
            qty: 100, rate: 200, amount: 20000, prevQty: 0, prevWac: 0, newQty: 100, newWac: 200,
          }],
        }),
      },
      {
        id: 'exp1', category: 'Inventory Purchase', amount: 11500,
        expenseDate: '2026-12-11T00:00:00.000Z', paidFromAccountId: 'cash',
        description: serializeInventoryPurchase({
          vendor: 'Rice Supplier', description: '',
          lines: [{
            productId: 'rice1', name: 'Rice', itemKind: 'ingredient', unit: 'kg',
            qty: 50, rate: 230, amount: 11500, prevQty: 100, prevWac: 200, newQty: 150, newWac: 210,
          }],
        }),
      },
      {
        id: 'rent1', category: 'Rent', amount: 10000,
        expenseDate: '2026-12-05T00:00:00.000Z', paidFromAccountId: null,
        description: serializeBill({
          vendor: 'Landlord', dueDate: '2026-12-15', description: 'December rent',
          payments: [{
            id: 'pay1', date: '2026-12-06', amount: 4000,
            accountId: 'cash', accountName: 'Shop Cash', note: '',
          }],
        }),
      },
    ],
    customers: [],
    products: [rice, chicken, naan, pulao],
    accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', isArchived: false }],
    financeTxs: [
      { id: 'f1', accountId: 'cash', type: 'sale', direction: 'in', amount: 5000, occurredAt: '2026-12-12T12:00:00.000Z', description: 'Sale' },
      { id: 'f2', accountId: 'cash', type: 'payout', direction: 'out', amount: 11500, occurredAt: '2026-12-11T00:00:00.000Z', description: 'Inventory purchase: Rice' },
      { id: 'f3', accountId: 'cash', type: 'payout', direction: 'out', amount: 4000, occurredAt: '2026-12-06T00:00:00.000Z', description: 'Bill payment: Landlord' },
    ],
    inventoryLogs: [],
  };
};

const coaFor = (data: LedgerData) => ensureItemAccounts(mergeCoa(null), [
  { id: 'rice1', name: 'Rice', kind: 'ingredient' },
  { id: 'chicken1', name: 'Chicken', kind: 'ingredient' },
  { id: 'naan1', name: 'Sada Naan', kind: 'readyMade' },
]).coa;

const START = new Date('2026-12-01T00:00:00');
const END = new Date('2026-12-31T23:59:59');
const EPOCH = new Date('2000-01-01T00:00:00');

test('drill-down detail ties to P&L lines (revenue category, COGS, expense)', () => {
  const data = buildData();
  const coa = coaFor(data);
  const pl = profitAndLoss(data, START, END);
  assert.equal(pl.totalRevenue, 5000);
  assert.equal(pl.cogs, 420);
  assert.equal(pl.totalExpenses, 10000);

  const revenue = reportDetail(data, coa,
    { kind: 'revenueCategory', category: 'Rice / Pulao' },
    { start: START, end: END, expected: 5000, tie: 'period' });
  assert.equal(revenue.periodTotal, 5000);
  assert.equal(revenue.entries.length, 1);
  assert.equal(revenue.entries[0].name, 'Walk-in');

  const cogs = reportDetail(data, coa, { kind: 'cogs' },
    { start: START, end: END, expected: pl.cogs, tie: 'period' });
  assert.equal(cogs.periodTotal, 420);
  assert.equal(cogs.entries[0].itemName, 'Rice');
  assert.equal(cogs.entries[0].qtyOut, 2);

  const rent = reportDetail(data, coa,
    { kind: 'expenseCategory', category: 'Rent' },
    { start: START, end: END, expected: 10000, tie: 'period' });
  assert.equal(rent.periodTotal, 10000);
  assert.equal(rent.entries[0].type, 'Bill');
  assert.equal(rent.entries[0].name, 'Landlord');
});

test('inventory parent detail sums to Balance Sheet inventory; item detail running qty/balance tie', () => {
  const data = buildData();
  const coa = coaFor(data);
  const bs = balanceSheet(data, END);
  // Rice 148x210=31,080 + Chicken 3x600=1,800 + Naan 90x10=900.
  assert.equal(bs.inventory, 33780);
  assert.equal(bs.inventoryIngredients, 32880);
  assert.equal(bs.inventoryReadyMade, 900);

  const parent = reportDetail(data, coa, { kind: 'inventoryGroup', group: 'all' },
    { start: EPOCH, end: END, expected: bs.inventory, tie: 'closing' });
  assert.equal(parent.closingBalance, bs.inventory);
  assert.ok(parent.entries.some(e => e.itemName === 'Rice' && e.type === 'Bill'));
  assert.ok(parent.entries.some(e => e.itemName === 'Chicken'));

  const ingredients = reportDetail(data, coa, { kind: 'inventoryGroup', group: 'ingredients' },
    { start: EPOCH, end: END, expected: bs.inventoryIngredients, tie: 'closing' });
  assert.equal(ingredients.closingBalance, 32880);

  const rice = reportDetail(data, coa, { kind: 'item', productId: 'rice1' },
    { start: EPOCH, end: END, expected: 31080, tie: 'closing' });
  assert.equal(rice.closingBalance, 31080);
  const last = rice.entries[rice.entries.length - 1];
  assert.equal(last.runningQty, 148);
  assert.equal(last.runningBalance, 31080);
  // Purchase history shows when qty was purchased and at what rate.
  assert.deepEqual(
    rice.entries.filter(e => e.qtyIn > 0).map(e => [e.date, e.qtyIn, e.rate]),
    [['2026-12-10', 100, 200], ['2026-12-11', 50, 230]],
  );
});

test('AP, bank and cash-flow drill-downs tie to report lines', () => {
  const data = buildData();
  const coa = coaFor(data);
  const bs = balanceSheet(data, END);
  // AP: rice bill 20,000 unpaid + rent 10,000 - 4,000 paid = 26,000.
  assert.equal(bs.accountsPayable, 26000);
  const ap = reportDetail(data, coa, { kind: 'account', accountId: 'accounts-payable' },
    { start: EPOCH, end: END, expected: bs.accountsPayable, tie: 'closing' });
  assert.equal(ap.closingBalance, 26000);
  assert.ok(ap.entries.some(e => e.type === 'Bill Payment' && e.debit === 4000));

  const bank = reportDetail(data, coa,
    { kind: 'bankAccount', accountId: 'cash', name: 'Shop Cash' },
    { start: EPOCH, end: END, expected: bs.totalCashAndBank, tie: 'closing' });
  assert.equal(bank.closingBalance, -10500);

  const cf = reportDetail(data, coa, { kind: 'cashflow', line: 'inventoryPurchases' },
    { start: START, end: END, expected: -11500, tie: 'period' });
  assert.equal(cf.periodTotal, -11500);
});

test('reset removes inventory items + ledgers, keeps menu dishes and transactions', () => {
  const data = buildData();
  // Add the full 40-dish menu as loaded rows (naan already present).
  const menuRows = MENU_DISHES
    .filter(d => d.name !== 'Sada Naan' && d.name !== 'Special Chicken Murgh Pulao')
    .map((d, i) => ({
      id: `dish${i}`, name: d.name, category: d.category, unit: 'portion',
      stockQuantity: 9999, costPrice: 0, sellingPrice: 100, brand: null,
    }));
  const products = [...data.products, ...menuRows];
  const coa = coaFor(data);
  const plan = planInventoryReset(products, coa, data.expenses, data.sales);

  assert.deepEqual(plan.deleteProducts.map(p => p.name).sort(), ['Chicken', 'Rice']);
  assert.deepEqual(plan.resetDishes.map(d => d.name), ['Sada Naan']);
  assert.equal(plan.menuDishesKept, 40);
  assert.equal(plan.referencingBillsExpenses, 2);
  assert.equal(plan.referencingSales, 1);
  // Pulao recipe loses rice + chicken lines.
  assert.equal(plan.recipeChanges.length, 1);
  assert.equal(plan.recipeChanges[0].removedLines, 3);

  const nextCoa = applyResetToCoa(coa, plan);
  assert.ok(!nextCoa.accounts.some(a => a.id.startsWith('inv-item-')));
  assert.ok(nextCoa.accounts.some(a => a.id === 'inventory-ingredients'));
  assert.deepEqual(Object.keys(nextCoa.itemLinks), []);

  // Idempotent: after applying (items gone, dish reset), plan is empty.
  const afterProducts = products
    .filter(p => !plan.deleteProducts.some(d => d.id === p.id))
    .map(p => p.id === 'naan1'
      ? { ...p, brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased' }) }
      : p);
  const second = planInventoryReset(afterProducts, nextCoa, data.expenses, data.sales);
  assert.equal(second.isEmpty, true);
});

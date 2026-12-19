import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceSheet, cashFlow, profitAndLoss, type AccountingData } from '../accounting';
import { serializeBill, parseBillData, isInventoryPurchaseRow } from '../bills';
import {
  applyPurchase, parseInventoryPurchase, purchaseLineSearchText,
  purchaseLinesTotal, purchaseSummary, reversePurchase,
  serializeInventoryPurchase, type InventoryPurchaseLine,
} from '../inventory';
import {
  defaultDishMode, dishModeOf, purchasedStock, purchasedValue, serializeRecipe,
} from '../recipes';

// Ready-made naan: buy 100 @ Rs.10, buy 50 @ Rs.13 -> WAC 11.
// Sell 10 @ Rs.30 -> COGS 110, stock 140, inventory value 1,540.
test('naan purchases: WAC, COGS, stock, value', () => {
  const first = applyPurchase(0, 0, 100, 10);
  assert.equal(first.newQty, 100);
  assert.equal(first.newWac, 10);
  const second = applyPurchase(first.newQty, first.newWac, 50, 13);
  assert.equal(second.newQty, 150);
  assert.equal(second.newWac, 11);
  const cogs = 10 * second.newWac;
  assert.equal(cogs, 110);
  assert.equal(10 * 30 - cogs, 190); // gross profit on 10 naan
  const stockAfterSale = second.newQty - 10;
  assert.equal(stockAfterSale, 140);
  assert.equal(stockAfterSale * second.newWac, 1540);
});

test('purchased mode defaults: Naan/Roti purchased, others cooked', () => {
  assert.equal(defaultDishMode('Naan / Roti'), 'purchased');
  assert.equal(defaultDishMode('Chicken Handi'), 'cooked');
  assert.equal(dishModeOf('Naan / Roti', null), 'purchased');
  const cookedBrand = serializeRecipe({ half: [], full: [], regular: [], mode: 'cooked' });
  assert.equal(dishModeOf('Naan / Roti', cookedBrand), 'cooked');
});

test('seeded 9999 placeholder ignored until opening stock/purchase', () => {
  const legacy = { id: 'naan', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece', stockQuantity: 9995, costPrice: 0, brand: null };
  assert.deepEqual(purchasedStock(legacy), { qty: 0, wac: 0, initialized: false });
  assert.equal(purchasedValue(legacy), 0);
  const opened = {
    ...legacy, stockQuantity: 140, costPrice: 11,
    brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true }),
  };
  assert.deepEqual(purchasedStock(opened), { qty: 140, wac: 11, initialized: true });
  assert.equal(purchasedValue(opened), 1540);
});

test('reversePurchase blocked when stock consumed, exact otherwise', () => {
  const line: InventoryPurchaseLine = {
    productId: 'naan', name: 'Sada Naan', itemKind: 'readyMade', unit: 'piece',
    qty: 50, rate: 13, amount: 650, prevQty: 100, prevWac: 10, newQty: 150, newWac: 11,
  };
  assert.equal(reversePurchase(40, 11, line).ok, false);
  const reversed = reversePurchase(150, 11, line);
  assert.equal(reversed.ok, true);
  assert.equal(reversed.newQty, 100);
  assert.equal(reversed.newWac, 10);
});

const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');
const chickenLine: InventoryPurchaseLine = {
  productId: 'ing1', name: 'Chicken', itemKind: 'ingredient', unit: 'kg',
  qty: 50, rate: 700, amount: 35000, prevQty: 0, prevWac: 0, newQty: 50, newWac: 700,
};

// Bill purchase chicken 50kg @700 unpaid -> inventory +50kg, AP 35,000,
// P&L expense 0. Pay 20,000 -> AP 15,000, cash -20,000.
test('inventory bill purchase: capitalised, AP, partial payment, BS tie', () => {
  const billExpense = {
    id: 'bill1', shopId: 'shop', category: 'Inventory Purchase', amount: 35000,
    expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill({
      vendor: 'Chicken Supplier', dueDate: '2026-12-20', description: '',
      payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-12', note: '' }],
      kind: 'inventory', purchaseLines: [chickenLine],
    }),
  };
  assert.equal(isInventoryPurchaseRow(billExpense), true);
  const data: AccountingData = {
    sales: [], expenses: [billExpense], customers: [],
    products: [
      { id: 'ing1', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 50, costPrice: 700 },
      {
        id: 'naan', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece',
        stockQuantity: 140, costPrice: 11,
        brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true }),
      },
    ],
    accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 80000, isArchived: false }],
    financeTxs: [
      { id: 't0', accountId: 'cash', type: 'opening', direction: 'in', amount: 100000, description: 'Opening balance: Shop Cash', occurredAt: '2026-12-01T00:00:00.000Z' },
      { id: 't1', accountId: 'cash', type: 'payout', direction: 'out', amount: 20000, description: 'Inventory purchase payment: Chicken Supplier — Chicken 50 kg @ Rs 700 (bill BILL1)', occurredAt: '2026-12-12T00:00:00.000Z' },
    ],
  };
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalExpenses, 0);
  assert.equal(pl.netProfit, 0);
  const bs = balanceSheet(data, end);
  assert.equal(bs.inventoryIngredients, 35000);
  assert.equal(bs.inventoryReadyMade, 1540);
  assert.equal(bs.inventory, 36540);
  assert.equal(bs.accountsPayable, 15000);
  assert.equal(bs.totalCashAndBank, 80000);
  assert.equal(bs.difference, 0);
  const cf = cashFlow(data, start, end);
  assert.equal(cf.inventoryPurchasesPaid, 20000);
  assert.equal(cf.billPayments, 0);
  assert.equal(cf.expensesPaid, 0);
  assert.equal(cf.closingCash, 80000);
});

// Expense-tab purchase paid now: cash down, inventory up, P&L expense 0.
test('paid-now inventory purchase: cash down, no P&L expense', () => {
  const expense = {
    id: 'exp1', shopId: 'shop', category: 'Inventory Purchase', amount: 1000,
    expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: 'cash',
    description: serializeInventoryPurchase({
      vendor: 'Naan Shop', description: '',
      lines: [{
        productId: 'naan', name: 'Sada Naan', itemKind: 'readyMade', unit: 'piece',
        qty: 100, rate: 10, amount: 1000, prevQty: 0, prevWac: 0, newQty: 100, newWac: 10,
      }],
    }),
  };
  assert.equal(isInventoryPurchaseRow(expense), true);
  const data: AccountingData = {
    sales: [], expenses: [expense], customers: [],
    products: [{
      id: 'naan', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece',
      stockQuantity: 100, costPrice: 10,
      brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true }),
    }],
    accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 9000, isArchived: false }],
    financeTxs: [
      { id: 't0', accountId: 'cash', type: 'opening', direction: 'in', amount: 10000, description: 'Opening balance: Shop Cash', occurredAt: '2026-12-01T00:00:00.000Z' },
      { id: 't1', accountId: 'cash', type: 'expense', direction: 'out', amount: 1000, category: 'Inventory Purchase', description: expense.description, occurredAt: '2026-12-10T00:00:00.000Z' },
    ],
  };
  assert.equal(profitAndLoss(data, start, end).totalExpenses, 0);
  const bs = balanceSheet(data, end);
  assert.equal(bs.inventoryReadyMade, 1000);
  assert.equal(bs.totalCashAndBank, 9000);
  assert.equal(bs.difference, 0);
  const cf = cashFlow(data, start, end);
  assert.equal(cf.inventoryPurchasesPaid, 1000);
  assert.equal(cf.expensesPaid, 0);
  assert.equal(cf.closingCash, 9000);
});

// Item details Description column (Talha, 2026-12-18): per-line free text on
// BOTH expense and bill purchases; old lines without it load blank.
test('item line description: expense + bill round-trip, old payload compat, totals unchanged', () => {
  const line: InventoryPurchaseLine = {
    productId: 'chicken', name: 'Chicken', description: 'Fresh whole, skin off',
    itemKind: 'ingredient', unit: 'kg', qty: 50, rate: 700, amount: 35000,
    prevQty: 0, prevWac: 0, newQty: 50, newWac: 700,
  };
  // Paid expense payload.
  const expensePayload = serializeInventoryPurchase({
    vendor: 'Meat Supplier', description: '', lines: [line],
  });
  const parsedExpense = parseInventoryPurchase(expensePayload);
  assert.equal(parsedExpense?.lines[0].description, 'Fresh whole, skin off');
  assert.equal(purchaseLinesTotal(parsedExpense!.lines), 35000);
  // Bill payload.
  const billPayload = serializeBill({
    vendor: 'Meat Supplier', dueDate: '2027-01-17', description: '',
    payments: [], kind: 'inventory', purchaseLines: [line],
  });
  const parsedBill = parseBillData(billPayload);
  assert.equal(parsedBill?.purchaseLines?.[0].description, 'Fresh whole, skin off');
  assert.equal(purchaseLinesTotal(parsedBill!.purchaseLines!), 35000);
  // Summary + search text carry the description.
  assert.match(purchaseSummary([line]), /Chicken 50 kg @ Rs 700 — Fresh whole, skin off/);
  assert.match(purchaseLineSearchText([line]), /skin off/);
  // Old payload (no description field) still loads, blank description.
  const { description: _dropped, ...oldLine } = line;
  const oldParsed = parseInventoryPurchase(serializeInventoryPurchase({
    vendor: 'Meat Supplier', description: '',
    lines: [oldLine as InventoryPurchaseLine],
  }));
  assert.equal(oldParsed?.lines[0].description, undefined);
  assert.equal(purchaseLinesTotal(oldParsed!.lines), 35000);
  assert.equal(purchaseSummary(oldParsed!.lines), 'Chicken 50 kg @ Rs 700');
});

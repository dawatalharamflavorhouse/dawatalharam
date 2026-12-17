import test from 'node:test';
import assert from 'node:assert/strict';
import {
  coaDeleteBlockReason, customerDeleteBlockReason,
  inventoryItemDeleteBlockReason, validateBillEdit,
} from '../editDelete';
import { balanceSheet, cashFlow, payables, profitAndLoss, receivables, type AccountingData } from '../accounting';
import { serializeBill } from '../bills';

test('bill edit: total below amount paid is blocked', () => {
  assert.equal(validateBillEdit(60000, 20000), null);
  assert.equal(validateBillEdit(20000, 20000), null);
  assert.match(validateBillEdit(15000, 20000)!, /already paid/);
  assert.match(validateBillEdit(0, 0)!, /above 0/);
});

test('COA delete guards: system / in-use blocked, unused allowed', () => {
  const base = { balance: 0, childCount: 0, linkedItemCount: 0, transactionCount: 0 };
  assert.equal(coaDeleteBlockReason(base), null);
  assert.match(coaDeleteBlockReason({ ...base, system: true })!, /system account/);
  assert.match(coaDeleteBlockReason({ ...base, balance: 1800 })!, /balance/);
  assert.match(coaDeleteBlockReason({ ...base, linkedItemCount: 1 })!, /ledger/);
  assert.match(coaDeleteBlockReason({ ...base, transactionCount: 3 })!, /used by 3/);
  assert.match(coaDeleteBlockReason({ ...base, childCount: 2 })!, /sub-account/);
});

test('inventory item / customer delete guards', () => {
  assert.equal(inventoryItemDeleteBlockReason(0, 0, []), null);
  assert.match(inventoryItemDeleteBlockReason(3, 1800, [])!, /still has stock/);
  assert.match(inventoryItemDeleteBlockReason(0, 0, ['Chicken Handi'])!, /recipe/);
  assert.equal(customerDeleteBlockReason(0), null);
  assert.match(customerDeleteBlockReason(12000)!, /outstanding/);
});

// Accounting-effect simulations: the same data transformations the UI
// performs on edit/delete must keep P&L / BS / CF / AR / AP exact.
const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');
const baseData = (): AccountingData => ({
  sales: [{
    id: 's1', customerId: 'cust1', totalAmount: 20000, totalCOGS: 7000,
    paymentMethod: 'credit', saleDate: '2026-12-10T12:00:00.000Z',
    items: [{ productId: 'dish1', category: 'Chicken Handi', quantity: 1, unitPrice: 20000, totalPrice: 20000, totalCost: 7000 }],
  }],
  expenses: [
    {
      id: 'bill1', category: 'Utilities', amount: 50000,
      expenseDate: '2026-12-11T00:00:00.000Z', paidFromAccountId: null,
      description: serializeBill({
        vendor: 'City Gas Co', dueDate: '2026-12-31', description: 'Gas bill',
        payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-12', note: '' }],
      }),
    },
    {
      id: 'exp1', category: 'Rent', amount: 10000,
      expenseDate: '2026-12-05T00:00:00.000Z', paidFromAccountId: 'cash',
      description: 'Shop rent',
    },
  ],
  customers: [{ id: 'cust1', name: 'Ahmed', phone: '', creditBalance: 20000 }],
  products: [
    { id: 'ing1', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 40, costPrice: 700 },
  ],
  accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 0, isArchived: false }],
  financeTxs: [
    { id: 't0', accountId: 'cash', type: 'opening', direction: 'in', amount: 100000, description: 'Opening', occurredAt: '2026-12-01T00:00:00.000Z' },
    { id: 't1', accountId: 'cash', type: 'payout', direction: 'out', amount: 20000, description: 'Bill payment: City Gas Co (bill BILL1)', occurredAt: '2026-12-12T00:00:00.000Z' },
    { id: 't2', accountId: 'cash', type: 'expense', direction: 'out', amount: 10000, description: 'Shop rent', occurredAt: '2026-12-05T00:00:00.000Z' },
  ],
});

test('edit expense amount/account: P&L and cash follow exactly', () => {
  const data = baseData();
  // Edit rent 10,000 -> 12,000 (finance tx updated by updateExpenseWithAccount).
  data.expenses[1] = { ...data.expenses[1], amount: 12000, category: 'Utilities' };
  data.financeTxs[2] = { ...data.financeTxs[2], amount: 12000 };
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalExpenses, 62000);
  assert.equal(pl.expensesByCategory.find(r => r.category === 'Utilities')?.amount, 62000);
  assert.equal(cashFlow(data, start, end).closingCash, 100000 - 20000 - 12000);
});

test('edit partially-paid bill total up/down: AP follows, expense counted once', () => {
  const data = baseData();
  data.expenses[0] = { ...data.expenses[0], amount: 60000 };
  assert.equal(payables(data, end)[0].balance, 40000);
  assert.equal(profitAndLoss(data, start, end).totalExpenses, 70000);
  data.expenses[0] = { ...data.expenses[0], amount: 20000 };
  assert.equal(payables(data, end).length, 0, 'paid in full after edit down to paid amount');
  assert.equal(balanceSheet(data, end).accountsPayable, 0);
});

test('delete bill with payments: payments reversed, AP zero, cash restored', () => {
  const data = baseData();
  // UI reverses each payment (adjustment tx in) then deletes the bill row.
  data.financeTxs.push({
    id: 'rev1', accountId: 'cash', type: 'adjustment', direction: 'in', amount: 20000,
    description: 'Adjustment (reversal of payout): Bill payment: City Gas Co',
    occurredAt: '2026-12-20T00:00:00.000Z',
  });
  data.expenses = data.expenses.filter(e => e.id !== 'bill1');
  assert.equal(payables(data, end).length, 0);
  assert.equal(balanceSheet(data, end).accountsPayable, 0);
  assert.equal(cashFlow(data, start, end).closingCash, 100000 - 10000);
  assert.equal(profitAndLoss(data, start, end).totalExpenses, 10000, 'gas expense leaves P&L');
});

test('delete credit sale: revenue/COGS/AR removed, inventory restored', () => {
  const data = baseData();
  // UI reversal restores recipe ingredients and decrements customer credit.
  data.sales = [];
  data.customers[0] = { ...data.customers[0], creditBalance: 0 };
  data.products[0] = { ...data.products[0], stockQuantity: 50 };
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalRevenue, 0);
  assert.equal(pl.cogs, 0);
  assert.equal(receivables(data, end).length, 0);
  assert.equal(balanceSheet(data, end).inventory, 35000);
});

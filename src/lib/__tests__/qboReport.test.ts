import test from 'node:test';
import assert from 'node:assert/strict';
import { formatQboAmount, presetRange, qboPeriodLabel } from '../qboReport';
import { ageingBucket } from '../bills';
import { balanceSheet, cashFlow, payables, profitAndLoss, receivables, type AccountingData } from '../accounting';
import { serializeBill } from '../bills';

test('QBO amount format: commas, parentheses negatives, dash zero', () => {
  assert.equal(formatQboAmount(1234567.5), '1,234,567.50');
  assert.equal(formatQboAmount(-1234), '(1,234.00)');
  assert.equal(formatQboAmount(0), '—');
  assert.equal(formatQboAmount(0.001), '—');
});

test('QBO period labels', () => {
  assert.equal(
    qboPeriodLabel(new Date(2026, 11, 1), new Date(2026, 11, 17)),
    'December 1-17, 2026',
  );
  assert.equal(
    qboPeriodLabel(new Date(2026, 10, 1), new Date(2026, 11, 17)),
    'November 1 - December 17, 2026',
  );
  assert.equal(
    qboPeriodLabel(new Date(2025, 11, 1), new Date(2026, 0, 31)),
    'December 1, 2025 - January 31, 2026',
  );
});

test('QBO date presets', () => {
  const today = new Date(2026, 11, 17); // Thursday
  assert.deepEqual(presetRange('today', today), { start: '2026-12-17', end: '2026-12-17' });
  assert.deepEqual(presetRange('thisWeek', today), { start: '2026-12-13', end: '2026-12-19' });
  assert.deepEqual(presetRange('thisMonth', today), { start: '2026-12-01', end: '2026-12-31' });
  assert.deepEqual(presetRange('lastMonth', today), { start: '2026-11-01', end: '2026-11-30' });
  assert.deepEqual(presetRange('thisQuarter', today), { start: '2026-10-01', end: '2026-12-31' });
  assert.deepEqual(presetRange('thisYear', today), { start: '2026-01-01', end: '2026-12-31' });
  assert.equal(presetRange('custom', today), null);
});

test('QBO ageing buckets', () => {
  const today = new Date('2026-12-17T00:00:00');
  assert.equal(ageingBucket('2026-12-20', today), 'Current');
  assert.equal(ageingBucket('2026-12-01', today), '1 - 30');
  assert.equal(ageingBucket('2026-11-01', today), '31 - 60');
  assert.equal(ageingBucket('2026-10-01', today), '61 - 90');
  assert.equal(ageingBucket('2026-08-01', today), '91 and over');
});

// Same worked example as accounting.test.ts — presentation rework must not
// change any total, and ageing must still tie to the balance sheet.
const data: AccountingData = {
  sales: [{
    id: 's1', customerId: 'cust1', totalAmount: 20000, totalCOGS: 7000,
    paymentMethod: 'credit', saleDate: '2026-12-10T12:00:00.000Z',
    items: [{ productId: 'dish1', category: 'Chicken Handi', quantity: 1, unitPrice: 20000, totalPrice: 20000, totalCost: 7000 }],
  }],
  expenses: [{
    id: 'bill1', shopId: 'shop', category: 'Utilities', amount: 50000,
    expenseDate: '2026-08-01T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill({
      vendor: 'City Gas Co', dueDate: '2026-08-15', description: 'Gas bill',
      payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-12', note: '' }],
    }),
  }],
  customers: [{ id: 'cust1', name: 'Ahmed', phone: '0300', creditBalance: 12000 }],
  products: [
    { id: 'ing1', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 40, costPrice: 700 },
  ],
  accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 53000, isArchived: false }],
  financeTxs: [
    { id: 't0', accountId: 'cash', type: 'opening', direction: 'in', amount: 100000, description: 'Opening balance: Shop Cash', occurredAt: '2026-12-01T00:00:00.000Z' },
    { id: 't1', accountId: 'cash', type: 'payout', direction: 'out', amount: 35000, description: 'Ingredient purchase: Chicken 50 kg', occurredAt: '2026-12-09T00:00:00.000Z' },
    { id: 't2', accountId: 'cash', type: 'creditPayment', direction: 'in', amount: 8000, description: 'Udhaar payment (cash): Ahmed', occurredAt: '2026-12-13T00:00:00.000Z' },
    { id: 't3', accountId: 'cash', type: 'payout', direction: 'out', amount: 20000, description: 'Bill payment: City Gas Co — Gas bill (bill BILL1)', occurredAt: '2026-12-12T00:00:00.000Z' },
  ],
};

test('report totals unchanged; QBO ageing ties to balance sheet', () => {
  const start = new Date('2026-01-01T00:00:00');
  const end = new Date('2026-12-31T23:59:59');
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalRevenue, 20000);
  assert.equal(pl.grossProfit, 13000);
  assert.equal(pl.netProfit, -37000);
  const bs = balanceSheet(data, end);
  assert.equal(bs.totalAssets, 93000);
  assert.equal(bs.difference, 0);
  const cf = cashFlow(data, start, end);
  assert.equal(cf.closingCash, 53000);
  const ar = receivables(data, end);
  assert.equal(Object.values(ar[0].ageing).reduce((a, b) => a + b, 0), bs.accountsReceivable);
  const ap = payables(data, end);
  assert.equal(ap[0].ageing['91 and over'], 30000);
  assert.equal(ap.reduce((a, r) => a + r.balance, 0), bs.accountsPayable);
});

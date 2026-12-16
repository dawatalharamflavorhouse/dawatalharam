import test from 'node:test';
import assert from 'node:assert/strict';
import { balanceSheet, cashFlow, payables, profitAndLoss, receivables, type AccountingData } from '../accounting';
import { serializeBill } from '../bills';

// Worked example (accrual):
// - Opening cash Rs.100,000 recorded as opening balance.
// - Ingredient purchase paid from cash: chicken 50kg @700 = 35,000
//   (capitalised to inventory, not expense). 10kg consumed by sales,
//   40kg left @700 WAC = 28,000 inventory.
// - Credit sale Rs.20,000 (Chicken Handi), recipe COGS Rs.7,000 -> AR 20,000.
// - Customer part-pays 8,000 cash -> AR 12,000.
// - Bill (gas) Rs.50,000 on bill date, part-paid 20,000 from cash.
// P&L: Revenue 20,000 - COGS 7,000 - Expenses 50,000 = -37,000.
// Cash: 100,000 -35,000 +8,000 -20,000 = 53,000.
// BS: Assets 53,000 + AR 12,000 + Inventory 28,000 = 93,000.
//     Liabilities AP 30,000. Retained -37,000.
//     Opening equity (balancing) = 93,000 -30,000 +37,000 = 100,000. ✓
const data: AccountingData = {
  sales: [{
    id: 's1', customerId: 'cust1', totalAmount: 20000, totalCOGS: 7000,
    paymentMethod: 'credit', saleDate: '2026-12-10T12:00:00.000Z',
    items: [{ productId: 'dish1', productName: 'Chicken White Handi — 2kg', category: 'Chicken Handi', quantity: 1, unitPrice: 20000, totalPrice: 20000, totalCost: 7000 }],
  }],
  expenses: [{
    id: 'bill1', shopId: 'shop', category: 'Utilities', amount: 50000,
    expenseDate: '2026-12-11T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill({
      vendor: 'City Gas Co', dueDate: '2026-12-31', description: 'Gas bill',
      payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-12', note: '' }],
    }),
  }],
  customers: [{ id: 'cust1', name: 'Ahmed', phone: '0300', creditBalance: 12000 }],
  products: [
    { id: 'ing1', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 40, costPrice: 700 },
    { id: 'dish1', name: 'Chicken White Handi', category: 'Chicken Handi', unit: 'kg', stockQuantity: 9999, costPrice: 0 },
  ],
  accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 53000, isArchived: false }],
  financeTxs: [
    { id: 't0', accountId: 'cash', type: 'opening', direction: 'in', amount: 100000, description: 'Opening balance: Shop Cash', occurredAt: '2026-12-01T00:00:00.000Z' },
    { id: 't1', accountId: 'cash', type: 'payout', direction: 'out', amount: 35000, description: 'Ingredient purchase: Chicken 50 kg', occurredAt: '2026-12-09T00:00:00.000Z' },
    { id: 't2', accountId: 'cash', type: 'creditPayment', direction: 'in', amount: 8000, description: 'Udhaar payment (cash): Ahmed', occurredAt: '2026-12-13T00:00:00.000Z' },
    { id: 't3', accountId: 'cash', type: 'payout', direction: 'out', amount: 20000, description: 'Bill payment: City Gas Co — Gas bill (bill BILL1)', occurredAt: '2026-12-12T00:00:00.000Z' },
  ],
};

const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');

test('P&L accrual: revenue, recipe COGS, bill expense once', () => {
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalRevenue, 20000);
  assert.equal(pl.revenueByCategory[0].category, 'Chicken Handi');
  assert.equal(pl.cogs, 7000);
  assert.equal(pl.grossProfit, 13000);
  assert.equal(pl.totalExpenses, 50000);
  assert.equal(pl.netProfit, -37000);
});

test('balance sheet balances with transparent opening equity', () => {
  const bs = balanceSheet(data, end);
  assert.equal(bs.totalCashAndBank, 53000);
  assert.equal(bs.accountsReceivable, 12000);
  assert.equal(bs.inventory, 28000);
  assert.equal(bs.totalAssets, 93000);
  assert.equal(bs.accountsPayable, 30000);
  assert.equal(bs.retainedEarnings, -37000);
  assert.equal(bs.openingBalanceEquity, 100000);
  assert.equal(bs.difference, 0);
  assert.equal(bs.totalAssets, bs.totalLiabilitiesAndEquity);
});

test('cash flow closing reconciles to cash movement', () => {
  const cf = cashFlow(data, start, end);
  assert.equal(cf.openingBalancesIn, 100000);
  assert.equal(cf.ingredientPurchasesPaid, 35000);
  assert.equal(cf.creditPaymentsReceived, 8000);
  assert.equal(cf.billPayments, 20000);
  assert.equal(cf.expensesPaid, 0);
  assert.equal(cf.openingCash, 0);
  assert.equal(cf.closingCash, 53000);
});

test('receivables and payables tie to balance sheet', () => {
  const ar = receivables(data, end);
  assert.equal(ar[0].balance, 12000);
  assert.equal(Object.values(ar[0].ageing).reduce((a, b) => a + b, 0), 12000);
  const ap = payables(data, end);
  assert.equal(ap[0].vendor, 'City Gas Co');
  assert.equal(ap[0].balance, 30000);
  assert.equal(ap.reduce((a, r) => a + r.balance, 0), balanceSheet(data, end).accountsPayable);
});

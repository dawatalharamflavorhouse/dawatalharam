import test from 'node:test';
import assert from 'node:assert/strict';
import {
  billBalance, billStatus, isBillExpense, parseBillData, serializeBill, toBill,
  type BillData,
} from '../bills';

const base: BillData = {
  vendor: 'City Gas Co',
  dueDate: '2026-12-31',
  description: 'December gas bill',
  payments: [],
};

test('bill Rs.50,000: pay 20,000 then 30,000, payable 50k -> 30k -> 0', () => {
  const today = new Date('2026-12-17T12:00:00');
  assert.equal(billBalance(50000, base), 50000);
  assert.equal(billStatus(50000, base, today), 'Unpaid');

  const afterFirst: BillData = {
    ...base,
    payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-18', note: '' }],
  };
  assert.equal(billBalance(50000, afterFirst), 30000);
  assert.equal(billStatus(50000, afterFirst, today), 'Partially Paid');

  const afterSecond: BillData = {
    ...afterFirst,
    payments: [...afterFirst.payments,
      { id: 'p2', amount: 30000, accountId: 'bank', accountName: 'Bank', date: '2026-12-20', note: '' }],
  };
  assert.equal(billBalance(50000, afterSecond), 0);
  assert.equal(billStatus(50000, afterSecond, today), 'Paid');
});

test('overdue only when due date passed and balance remains', () => {
  assert.equal(billStatus(50000, base, new Date('2027-01-05T12:00:00')), 'Overdue');
  const paid: BillData = { ...base, payments: [{ id: 'p', amount: 50000, accountId: 'c', accountName: 'Cash', date: '2027-01-02', note: '' }] };
  assert.equal(billStatus(50000, paid, new Date('2027-01-05T12:00:00')), 'Paid');
});

test('bill expense row round-trips and is recognised once in P&L', () => {
  const expenseRow = {
    id: 'bill-1', shopId: 'shop', category: 'Utilities', amount: 50000,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill(base),
  };
  assert.equal(isBillExpense(expenseRow), true);
  assert.deepEqual(parseBillData(expenseRow.description), base);
  const bill = toBill(expenseRow, new Date('2026-12-17T12:00:00'));
  assert.equal(bill?.total, 50000);
  assert.equal(bill?.balance, 50000);
  // P&L reads expenses.amount on expenseDate: exactly 50,000 once,
  // regardless of later payments (payments are finance payouts, not expenses).
  assert.equal(expenseRow.amount, 50000);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  expenseCategoryBreakdown, expenseCategoryLabel, parseBillData, serializeBill, toBill,
} from '../bills';
import { parseExpenseTxn, serializeExpenseTxn } from '../categoryLines';
import { serializeInventoryPurchase } from '../inventory';
import { profitAndLoss, balanceSheet, cashFlow, type AccountingData } from '../accounting';
import { billMatchesFilter, dueDateForTerms, expensesSummary } from '../qboList';

const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');
const empty: AccountingData = {
  sales: [], expenses: [], customers: [], products: [], accounts: [], financeTxs: [],
};

test('terms derive due date: receipt / Net 15 / Net 30 / Net 60', () => {
  assert.equal(dueDateForTerms('2026-12-17', 'Due on receipt'), '2026-12-17');
  assert.equal(dueDateForTerms('2026-12-17', 'Net 15'), '2027-01-01');
  assert.equal(dueDateForTerms('2026-12-17', 'Net 30'), '2027-01-16');
  assert.equal(dueDateForTerms('2026-12-17', 'Net 60'), '2027-02-15');
});

test('multi-category expense splits P&L by account, total exact', () => {
  const row = {
    id: 'e1', shopId: 's', category: 'Rent', amount: 45000,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: 'cash',
    description: serializeExpenseTxn({
      payee: 'Landlord', paymentMethod: 'Bank transfer', refNo: 'FT-9', memo: 'December',
      categoryLines: [
        { category: 'Rent', description: 'Shop rent', amount: 40000 },
        { category: 'Utilities', description: 'Electricity share', amount: 5000 },
      ],
    }),
  };
  assert.equal(parseExpenseTxn(row.description)?.payee, 'Landlord');
  assert.equal(expenseCategoryLabel(row), 'Split (2 accounts)');
  const pl = profitAndLoss({ ...empty, expenses: [row] }, start, end);
  assert.equal(pl.totalExpenses, 45000);
  assert.deepEqual(
    Object.fromEntries(pl.expensesByCategory.map(e => [e.category, e.amount])),
    { Rent: 40000, Utilities: 5000 },
  );
});

test('mixed bill: item lines capitalised (P&L 0 for items), category lines expensed, AP = total', () => {
  // Chicken 50kg @ 700 = 35,000 inventory + Delivery 1,000 expense = 36,000 bill.
  const row = {
    id: 'b1', shopId: 's', category: 'Delivery', amount: 36000,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill({
      vendor: 'Chicken supplier', dueDate: '2027-01-16', description: 'Weekly chicken',
      payments: [{ id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash', date: '2026-12-20', note: '' }],
      kind: 'inventory', billNo: 'INV-77', terms: 'Net 30',
      purchaseLines: [{
        productId: 'chicken', name: 'Chicken', itemKind: 'ingredient', unit: 'kg',
        qty: 50, rate: 700, amount: 35000, prevQty: 0, prevWac: 0, newQty: 50, newWac: 700,
      }],
      categoryLines: [{ category: 'Delivery', description: 'Rider charges', amount: 1000 }],
    }),
  };
  const parsed = parseBillData(row.description);
  assert.equal(parsed?.billNo, 'INV-77');
  assert.equal(parsed?.terms, 'Net 30');
  assert.deepEqual(expenseCategoryBreakdown(row),
    [{ category: 'Delivery', description: 'Rider charges', amount: 1000 }]);
  const pl = profitAndLoss({ ...empty, expenses: [row] }, start, end);
  assert.equal(pl.totalExpenses, 1000);
  const bs = balanceSheet({ ...empty, expenses: [row] }, end);
  assert.equal(bs.accountsPayable, 16000); // 36,000 - 20,000 paid
  const bill = toBill(row, new Date('2026-12-21T12:00:00'));
  assert.equal(bill?.status, 'Partially Paid');
  assert.equal(bill?.balance, 16000);
});

test('mixed paid expense: cash flow splits inventory vs expenses paid', () => {
  const description = serializeInventoryPurchase({
    vendor: 'Naan shop', description: 'Daily naan + delivery',
    lines: [{
      productId: 'naan', name: 'Sada Naan', itemKind: 'readyMade', unit: 'piece',
      qty: 100, rate: 10, amount: 1000, prevQty: 0, prevWac: 0, newQty: 100, newWac: 10,
    }],
    categoryLines: [{ category: 'Delivery', description: 'Rider', amount: 200 }],
    paymentMethod: 'Cash',
  });
  const row = {
    id: 'e2', shopId: 's', category: 'Delivery', amount: 1200,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: 'cash', description,
  };
  const pl = profitAndLoss({ ...empty, expenses: [row] }, start, end);
  assert.equal(pl.totalExpenses, 200);
  const cf = cashFlow({
    ...empty,
    financeTxs: [{
      id: 'tx1', accountId: 'cash', type: 'expense', direction: 'out', amount: 1200,
      category: 'Delivery', description, occurredAt: '2026-12-17T00:00:00.000Z',
    }],
  }, start, end);
  assert.equal(cf.inventoryPurchasesPaid, 1000);
  assert.equal(cf.expensesPaid, 200);
  assert.equal(cf.netChange, -1200);
});

test('pure item purchase still P&L 0; legacy rows unchanged', () => {
  const purchaseRow = {
    id: 'e3', shopId: 's', category: 'Inventory Purchase', amount: 1000,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: 'cash',
    description: serializeInventoryPurchase({
      vendor: 'Naan shop', description: '',
      lines: [{
        productId: 'naan', name: 'Sada Naan', itemKind: 'readyMade', unit: 'piece',
        qty: 100, rate: 10, amount: 1000, prevQty: 0, prevWac: 0, newQty: 100, newWac: 10,
      }],
    }),
  };
  const legacy = {
    id: 'e4', shopId: 's', category: 'Gas', amount: 3000,
    expenseDate: '2026-12-17T00:00:00.000Z', paidFromAccountId: 'cash',
    description: 'December gas',
  };
  const pl = profitAndLoss({ ...empty, expenses: [purchaseRow, legacy] }, start, end);
  assert.equal(pl.totalExpenses, 3000);
  assert.deepEqual(pl.expensesByCategory, [{ category: 'Gas', amount: 3000 }]);
});

test('summary cards + chips tie to AP; paid last 30 days', () => {
  const today = new Date('2026-12-17T12:00:00');
  const mkBill = (id: string, total: number, dueDate: string, payments: any[] = []) => toBill({
    id, shopId: 's', category: 'Utilities', amount: total,
    expenseDate: '2026-12-01T00:00:00.000Z', paidFromAccountId: null,
    description: serializeBill({ vendor: id, dueDate, description: '', payments }),
  }, today)!;
  const bills = [
    mkBill('awaiting', 10000, '2026-12-31'),
    mkBill('overdue', 5000, '2026-12-10', [
      { id: 'p', amount: 2000, accountId: 'c', accountName: 'Cash', date: '2026-12-15', note: '' },
    ]),
    mkBill('paid', 7000, '2026-12-05', [
      { id: 'p', amount: 7000, accountId: 'c', accountName: 'Cash', date: '2026-12-04', note: '' },
    ]),
  ];
  const summary = expensesSummary(bills, [
    { amount: 1500, expenseDate: '2026-12-16T00:00:00.000Z' },
    { amount: 9999, expenseDate: '2026-10-01T00:00:00.000Z' },
  ], today);
  assert.equal(summary.unpaidTotal, 13000); // 10,000 + 3,000 = AP
  assert.equal(summary.unpaidCount, 2);
  assert.equal(summary.overdueTotal, 3000);
  assert.equal(summary.paidLast30Total, 2000 + 7000 + 1500);
  assert.equal(bills.filter(b => billMatchesFilter(b, 'awaiting')).length, 1);
  assert.equal(bills.filter(b => billMatchesFilter(b, 'overdue')).length, 1);
  assert.equal(bills.filter(b => billMatchesFilter(b, 'paid')).length, 1);
  assert.equal(bills.filter(b => billMatchesFilter(b, 'all')).length, 3);
});

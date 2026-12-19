import test from 'node:test';
import assert from 'node:assert/strict';
import {
  accrualDateFor, cleanTemplate, collectExistingKeys, nextOccurrenceDate,
  occurrenceDates, planGeneration, serializeTemplates, parseTemplates,
  type RecurringTemplate,
} from '../recurring';
import { serializeBill, expenseCategoryBreakdown } from '../bills';
import { serializeAccrual } from '../accrual';
import { balanceSheet, profitAndLoss, type AccountingData } from '../accounting';
import { accountBalances, mergeCoa } from '../coa';
import { accountLedger } from '../ledger';

const tpl = (over: Partial<RecurringTemplate>): RecurringTemplate => ({
  id: 'tpl-1', name: 'Shop Rent', vendor: 'Landlord',
  categoryLines: [{ category: 'Rent', description: 'Monthly rent', amount: 100000 }],
  itemLines: [], frequency: 'monthly', interval: 1,
  startDate: '2026-12-01', endType: 'never', dueDays: 9, terms: 'Net 15',
  memo: '', active: true, accrueAtPeriodEnd: false,
  createdAt: '2026-12-01T00:00:00.000Z', ...over,
});

const empty = () => collectExistingKeys([]);
const data = (expenses: any[]): AccountingData => ({
  sales: [], expenses, customers: [], products: [], accounts: [], financeTxs: [],
});
const row = (id: string, date: string, amount: number, description: string, category = 'Rent') => ({
  id, shopId: 'shop', category, amount,
  expenseDate: `${date}T00:00:00.000Z`, paidFromAccountId: null, description,
});

test('schedules: monthly clamp, weekly, quarterly, every-2-months, yearly', () => {
  assert.deepEqual(
    occurrenceDates(tpl({ startDate: '2026-01-31' }), '2026-04-30'),
    ['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
  assert.deepEqual(
    occurrenceDates(tpl({ frequency: 'weekly', startDate: '2026-12-07' }), '2026-12-28'),
    ['2026-12-07', '2026-12-14', '2026-12-21', '2026-12-28']);
  assert.deepEqual(
    occurrenceDates(tpl({ frequency: 'quarterly', startDate: '2026-01-15' }), '2026-12-31'),
    ['2026-01-15', '2026-04-15', '2026-07-15', '2026-10-15']);
  assert.deepEqual(
    occurrenceDates(tpl({ interval: 2, startDate: '2026-01-01' }), '2026-07-01'),
    ['2026-01-01', '2026-03-01', '2026-05-01', '2026-07-01']);
  assert.equal(nextOccurrenceDate(tpl({ frequency: 'yearly', startDate: '2026-06-01' }), '2026-06-01'),
    '2027-06-01');
});

test('catch-up creates each missed occurrence dated its schedule date; rerun creates none', () => {
  const t = tpl({ startDate: '2026-10-01' });
  const plan = planGeneration([t], empty(), '2026-12-18');
  assert.deepEqual(plan.map(a => `${a.type}:${a.date}`), [
    'bill:2026-10-01', 'bill:2026-11-01', 'bill:2026-12-01',
  ]);
  // Simulate created bills, then plan again: idempotent, no duplicates.
  const created = plan.map(a => row(`b-${a.date}`, a.date, 100000, serializeBill({
    vendor: 'Landlord', dueDate: a.date, description: 'rent', payments: [],
    categoryLines: t.categoryLines,
    recurring: { templateId: t.id, templateName: t.name, occurrenceDate: a.date, key: `${t.id}:${a.date}` },
  })));
  assert.deepEqual(planGeneration([t], collectExistingKeys(created), '2026-12-18'), []);
});

test('pause stops generation; end date and occurrence limit stop the schedule', () => {
  assert.deepEqual(planGeneration([tpl({ active: false })], empty(), '2027-06-01'), []);
  const byDate = tpl({ endType: 'date', endDate: '2027-02-01' });
  assert.deepEqual(occurrenceDates(byDate, '2027-12-31'),
    ['2026-12-01', '2027-01-01', '2027-02-01']);
  assert.equal(nextOccurrenceDate(byDate, '2027-02-01'), null);
  const byCount = tpl({ endType: 'occurrences', maxOccurrences: 3 });
  assert.equal(planGeneration([byCount], empty(), '2027-12-31').length, 3);
  assert.equal(nextOccurrenceDate(byCount, '2027-02-01'), null);
});

test('rent accrual: bill 1st Rs100,000, pay 10th — P&L in month, AP 1-10th then 0', () => {
  const billRow = row('rent-dec', '2026-12-01', 100000, serializeBill({
    vendor: 'Landlord', dueDate: '2026-12-10', description: 'December rent',
    categoryLines: [{ category: 'Rent', description: '', amount: 100000 }],
    payments: [{
      id: 'p1', amount: 100000, accountId: 'bank', accountName: 'Bank',
      date: '2026-12-10', note: '',
    }],
    recurring: { templateId: 'tpl-1', templateName: 'Shop Rent', occurrenceDate: '2026-12-01', key: 'tpl-1:2026-12-01' },
  }));
  const d = data([billRow]);
  const dec = profitAndLoss(d, new Date('2026-12-01T00:00:00'), new Date('2026-12-31T23:59:59'));
  assert.equal(dec.totalExpenses, 100000);
  assert.equal(balanceSheet(d, new Date('2026-12-05T23:59:59')).accountsPayable, 100000);
  const afterPay = balanceSheet(d, new Date('2026-12-31T23:59:59'));
  assert.equal(afterPay.accountsPayable, 0);
  assert.equal(afterPay.difference, 0);
});

test('utilities period-end accrual: Dec expense + Accrued Expenses, Jan bill reverses, AP until paid, BS ties', () => {
  const t = tpl({
    id: 'tpl-util', name: 'Electricity', vendor: 'IESCO',
    categoryLines: [{ category: 'Electricity', description: 'Monthly bill', amount: 50000 }],
    startDate: '2027-01-05', accrueAtPeriodEnd: true,
  });
  assert.equal(accrualDateFor(t, '2027-01-05'), '2026-12-31');
  // On 31 Dec: only the accrual is planned (bill not due yet).
  assert.deepEqual(
    planGeneration([t], empty(), '2026-12-31').map(a => `${a.type}:${a.date}`),
    ['accrual:2026-12-31']);
  // Catch-up on 6 Jan with accrual already present: reversal + bill.
  const accrualRow = row('acc-1', '2026-12-31', 50000, serializeAccrual({
    key: 'tpl-util:2027-01-05', templateId: 'tpl-util', templateName: 'Electricity',
    occurrenceDate: '2027-01-05', vendor: 'IESCO', categoryLines: t.categoryLines,
    kind: 'accrual', memo: 'Accrual',
  }), 'Electricity');
  assert.deepEqual(
    planGeneration([t], collectExistingKeys([accrualRow]), '2027-01-06')
      .map(a => `${a.type}:${a.date}`),
    ['reversal:2027-01-05', 'bill:2027-01-05']);

  const reversalRow = row('acc-1r', '2027-01-05', 50000, serializeAccrual({
    key: 'tpl-util:2027-01-05', templateId: 'tpl-util', templateName: 'Electricity',
    occurrenceDate: '2027-01-05', vendor: 'IESCO', categoryLines: t.categoryLines,
    kind: 'reversal', memo: 'Reversal',
  }), 'Electricity');
  const billRow = row('bill-util', '2027-01-05', 50000, serializeBill({
    vendor: 'IESCO', dueDate: '2027-01-20', description: 'December electricity',
    categoryLines: t.categoryLines, payments: [],
    recurring: { templateId: 'tpl-util', templateName: 'Electricity', occurrenceDate: '2027-01-05', key: 'tpl-util:2027-01-05' },
  }), 'Electricity');

  // 31 Dec: expense in December P&L, Accrued Expenses 50,000, AP 0, BS ties.
  const decData = data([accrualRow]);
  assert.equal(profitAndLoss(decData, new Date('2026-12-01T00:00:00'),
    new Date('2026-12-31T23:59:59')).totalExpenses, 50000);
  const bsDec = balanceSheet(decData, new Date('2026-12-31T23:59:59'));
  assert.equal(bsDec.accruedExpenses, 50000);
  assert.equal(bsDec.accountsPayable, 0);
  assert.equal(bsDec.totalLiabilities, 50000);
  assert.equal(bsDec.difference, 0);

  // January: reversal -50,000 + bill +50,000 = 0 expense; Accrued 0; AP 50,000.
  const janData = data([accrualRow, reversalRow, billRow]);
  assert.equal(profitAndLoss(janData, new Date('2027-01-01T00:00:00'),
    new Date('2027-01-31T23:59:59')).totalExpenses, 0);
  const bsJan = balanceSheet(janData, new Date('2027-01-31T23:59:59'));
  assert.equal(bsJan.accruedExpenses, 0);
  assert.equal(bsJan.accountsPayable, 50000);
  assert.equal(bsJan.difference, 0);

  // COA Accrued Expenses balance + ledger tie at 31 Dec.
  const coa = mergeCoa(null);
  const balances = accountBalances(decData, coa,
    new Date('2026-12-01T00:00:00'), new Date('2026-12-31T23:59:59'));
  assert.equal(balances['accrued-expenses'], 50000);
  const accruedAccount = coa.accounts.find(a => a.id === 'accrued-expenses')!;
  const ledger = accountLedger({ ...decData, inventoryLogs: [] }, coa, accruedAccount, []);
  assert.equal(ledger[ledger.length - 1].runningBalance, -50000); // credit-normal
});

test('item-line recurring bill capitalises: no P&L expense, payable tracked', () => {
  const billRow = row('bill-items', '2026-12-01', 35000, serializeBill({
    vendor: 'Chicken Supplier', dueDate: '2026-12-15', description: 'Weekly chicken',
    kind: 'inventory', payments: [],
    purchaseLines: [{
      productId: 'chicken', name: 'Chicken', itemKind: 'ingredient', unit: 'kg',
      qty: 50, rate: 700, amount: 35000, prevQty: 0, prevWac: 0, newQty: 50, newWac: 700,
    }],
    recurring: { templateId: 'tpl-chk', templateName: 'Chicken', occurrenceDate: '2026-12-01', key: 'tpl-chk:2026-12-01' },
  }), 'Inventory Purchase');
  assert.deepEqual(expenseCategoryBreakdown(billRow), []);
  const d = data([billRow]);
  assert.equal(profitAndLoss(d, new Date('2026-12-01T00:00:00'),
    new Date('2026-12-31T23:59:59')).totalExpenses, 0);
  assert.equal(balanceSheet(d, new Date('2026-12-31T23:59:59')).accountsPayable, 35000);
});

test('recurring item line description survives template save/load; old template loads blank', () => {
  const withDesc = tpl({
    itemLines: [{
      productId: 'chicken', name: 'Chicken', description: 'Weekly fresh stock',
      unit: 'kg', qty: 50, rate: 700,
    }],
  });
  const loaded = parseTemplates(serializeTemplates([withDesc]));
  assert.equal(loaded[0].itemLines[0].description, 'Weekly fresh stock');
  const old = cleanTemplate({
    ...withDesc,
    itemLines: [{ productId: 'chicken', name: 'Chicken', unit: 'kg', qty: 50, rate: 700 }],
  });
  assert.equal(old?.itemLines[0].description, undefined);
});

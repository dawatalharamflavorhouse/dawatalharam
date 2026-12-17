import test from 'node:test';
import assert from 'node:assert/strict';
import { computeFinanceForecast, pctChange } from '../financeForecast';
import {
  adoptVendors, vendorDeleteBlockReason, vendorLedger, vendorSummaries,
  type Vendor,
} from '../vendors';
import { serializeBill } from '../bills';
import { serializeExpenseTxn } from '../categoryLines';
import { balanceSheet, payables, type AccountingData } from '../accounting';

test('forecast: avg daily, projections, growth scenarios', () => {
  // 30 days, revenue 900,000 => 30,000/day; monthly 30,000*365/12 = 912,500
  const f = computeFinanceForecast({
    revenue: 900000, cogs: 360000, fixedCosts: 200000, otherCosts: 40000,
    orders: 900, days: 30,
  });
  assert.equal(f.avgDailyRevenue, 30000);
  assert.equal(f.monthlyProjection, 912500);
  assert.equal(f.quarterlyProjection, 2737500);
  assert.equal(f.yearlyProjection, 10950000);
  assert.deepEqual(f.scenarios.map(s => [s.name, s.monthly]), [
    ['Conservative', 958125], ['Moderate', 1003750], ['Aggressive', 1095000],
  ]);
  assert.equal(f.avgOrderValue, 1000);
});

test('breakeven: fixed 240k/mo, contribution 60% => BE 400k, safety, units', () => {
  // Range 365/12 days approx: use days=30.4167 via revenue scaling instead:
  // fixed in range 240,000 over 30 days => monthly 243,333.33; contribution
  // (900k-360k)/900k=60% => breakeven 405,555.56; current monthly 912,500.
  const f = computeFinanceForecast({
    revenue: 900000, cogs: 360000, fixedCosts: 200000, otherCosts: 40000,
    orders: 900, days: 30,
  });
  assert.equal(f.contributionMarginPct, 60);
  assert.equal(f.fixedMonthly, 243333.33);
  assert.equal(f.breakevenRevenueMonthly, 405555.56);
  assert.equal(f.marginOfSafetyPct, 55.56);
  assert.equal(f.breakevenUnits, 406);
  assert.equal(f.netMarginPct, 33.33);
});

test('zero data: no NaN/Infinity anywhere', () => {
  const f = computeFinanceForecast({
    revenue: 0, cogs: 0, fixedCosts: 0, otherCosts: 0, orders: 0, days: 30,
  });
  for (const value of Object.values(f)) {
    if (typeof value === 'number') assert.ok(Number.isFinite(value));
  }
  assert.equal(f.breakevenRevenueMonthly, 0);
  assert.equal(pctChange(100, 0), null);
  assert.equal(pctChange(0, 0), 0);
  assert.equal(pctChange(150, 100), 50);
  assert.equal(pctChange(50, 100), -50);
});

const vendor = (name: string): Vendor => ({
  id: `v-${name}`, name, phone: '', email: '', address: '', terms: 'Net 30',
  notes: '', active: true, createdAt: '',
});
const row = (id: string, date: string, amount: number, description: string) => ({
  id, shopId: 'shop', category: 'Utilities', amount,
  expenseDate: `${date}T00:00:00.000Z`, paidFromAccountId: null, description,
});

test('vendors: adopt existing free-text names idempotently', () => {
  const expenses = [
    row('b1', '2026-12-01', 50000, serializeBill({
      vendor: 'City Gas', dueDate: '2026-12-15', description: 'gas', payments: [],
    })),
    row('e1', '2026-12-02', 5000, serializeExpenseTxn({
      payee: 'city gas', paymentMethod: 'Cash', refNo: '', memo: '', categoryLines: [],
    })),
    row('b2', '2026-12-03', 7000, serializeBill({
      vendor: 'Chicken Supplier', dueDate: '2026-12-10', description: '', payments: [],
    })),
  ];
  const first = adoptVendors([], expenses);
  assert.equal(first.added, 2);
  assert.deepEqual(first.vendors.map(v => v.name), ['Chicken Supplier', 'City Gas']);
  const second = adoptVendors(first.vendors, expenses);
  assert.equal(second.added, 0);
});

test('vendor ledger: bill 50k pay 20k balance 30k; paid expense balance 0; ties AP', () => {
  const expenses = [
    row('b1', '2026-12-01', 50000, serializeBill({
      vendor: 'City Gas', dueDate: '2026-12-15', description: 'December gas',
      categoryLines: [{ category: 'Gas', description: '', amount: 50000 }],
      payments: [{
        id: 'p1', amount: 20000, accountId: 'cash', accountName: 'Shop Cash',
        date: '2026-12-05', note: '',
      }],
    })),
    row('e1', '2026-12-03', 5000, serializeExpenseTxn({
      payee: 'City Gas', paymentMethod: 'Cash', refNo: '', memo: 'top-up',
      categoryLines: [{ category: 'Gas', description: '', amount: 5000 }],
    })),
    row('b2', '2026-12-02', 7000, serializeBill({
      vendor: 'Chicken Supplier', dueDate: '2026-12-10', description: '', payments: [],
    })),
  ];
  const ledger = vendorLedger('City Gas', expenses);
  assert.deepEqual(ledger.map(e => [e.type, e.runningBalance]), [
    ['Bill', 50000], ['Expense', 50000], ['Bill Payment', 30000],
  ]);
  const summaries = vendorSummaries([vendor('City Gas'), vendor('Chicken Supplier')], expenses);
  assert.equal(summaries[0].openBalance, 30000);
  assert.equal(summaries[0].totalBilled, 50000);
  assert.equal(summaries[0].totalPaid, 20000);
  const data: AccountingData = {
    sales: [], expenses, customers: [], products: [], accounts: [], financeTxs: [],
  };
  const apTotal = payables(data, new Date('2026-12-18T00:00:00'))
    .reduce((a, r) => a + r.balance, 0);
  assert.equal(summaries.reduce((a, s) => a + s.openBalance, 0), apTotal);
  assert.equal(apTotal, balanceSheet(data, new Date('2026-12-31T23:59:59')).accountsPayable);
  assert.equal(apTotal, 37000);
  assert.ok(vendorDeleteBlockReason(vendor('City Gas'), expenses)?.includes('cannot be deleted'));
  assert.equal(vendorDeleteBlockReason(vendor('Nobody'), expenses), null);
});

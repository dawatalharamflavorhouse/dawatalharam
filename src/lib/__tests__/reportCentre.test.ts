import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  REPORT_GROUPS, filterReportGroups, salesByCategory, salesByDish, visibleReportRows,
} from '../reportCentre';
import { formatQboAmount } from '../qboReport';
import { profitAndLoss } from '../accounting';

const data: any = {
  sales: [
    {
      saleDate: '2026-12-10T12:00:00', totalAmount: 4498, totalCOGS: 1600,
      items: [
        { productName: 'Chicken White Handi — 2kg', category: 'Chicken Handi', quantity: 1, totalPrice: 4498 },
      ],
    },
    {
      saleDate: '2026-12-11T12:00:00', totalAmount: 1379, totalCOGS: 400,
      items: [
        { productName: 'Chicken White Handi — Half', category: 'Chicken Handi', quantity: 1, totalPrice: 1249 },
        { productName: 'Sada Naan', category: 'Naan / Roti', quantity: 4, totalPrice: 120 },
        { productName: 'Sada Naan', category: 'Naan / Roti', quantity: 1, unitPrice: 10 },
      ],
    },
    {
      saleDate: '2026-11-30T12:00:00', totalAmount: 9999, totalCOGS: 1,
      items: [{ productName: 'Mutton Karahi — Full', category: 'Mutton Karahi', quantity: 1, totalPrice: 9999 }],
    },
  ],
  expenses: [], customers: [], products: [], accounts: [], financeTxs: [],
};
const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');

test('reports centre groups follow QBO pattern', () => {
  assert.deepEqual(REPORT_GROUPS.map(g => g.title),
    ['Business overview', 'Who owes you', 'What you owe', 'Inventory', 'Sales']);
  const names = REPORT_GROUPS.flatMap(g => g.reports.map(r => r.name));
  for (const n of ['Profit and Loss', 'Balance Sheet', 'Statement of Cash Flows',
    'A/R Aging Summary', 'Customer Balance Summary', 'A/P Aging Summary',
    'Vendor Balance Summary', 'Inventory Valuation Summary', 'Sales by Dish']) {
    assert.ok(names.includes(n), n);
  }
});

test('centre search filters by name and group', () => {
  assert.equal(filterReportGroups('aging').flatMap(g => g.reports).length, 2);
  assert.equal(filterReportGroups('inventory')[0].reports.length, 2);
  assert.equal(filterReportGroups('zzzz').length, 0);
  assert.equal(filterReportGroups('').length, 5);
});

test('sales by dish strips size suffix and ties to item revenue', () => {
  const r = salesByDish(data, start, end);
  const handi = r.rows.find(x => x.dish === 'Chicken White Handi')!;
  assert.equal(handi.qty, 2);
  assert.equal(handi.amount, 5747);
  const naan = r.rows.find(x => x.dish === 'Sada Naan')!;
  assert.equal(naan.qty, 5);
  assert.equal(naan.amount, 130);
  assert.equal(r.totalAmount, 5877);
});

test('sales by category ties to P&L total income unchanged', () => {
  const cat = salesByCategory(data, start, end);
  const pl = profitAndLoss(data, start, end);
  assert.equal(cat.total, pl.totalRevenue);
  assert.equal(cat.rows.reduce((a, r) => a + r.amount, 0), pl.totalRevenue);
});

test('customize: hide zero rows keeps totals; negative formats', () => {
  const rows = [
    { label: 'Income', kind: 'section' },
    { label: 'Zero line', kind: 'line', amount: 0 },
    { label: 'Real line', kind: 'line', amount: 5 },
    { label: 'Total', kind: 'total', amount: 5 },
  ];
  assert.equal(visibleReportRows(rows, true).length, 4);
  assert.deepEqual(visibleReportRows(rows, false).map(r => r.label),
    ['Income', 'Real line', 'Total']);
  assert.equal(formatQboAmount(-1234), '(1,234.00)');
  assert.equal(formatQboAmount(-1234, 'minus'), '-1,234.00');
  assert.equal(formatQboAmount(0, 'minus'), '—');
});

test('restaurant theme tokens: charcoal/gold/cream, no neon palette', () => {
  const css = readFileSync(new URL('../../index.css', import.meta.url), 'utf8');
  assert.ok(css.includes('--color-sidebar: #14100c'));
  assert.ok(css.includes('--color-gold-500: #b8912f'));
  assert.ok(css.includes('.premium-dark'));
  assert.ok(css.includes('.btn-gold'));
  assert.ok(css.includes('--color-content-bg: #faf6ee'));
  assert.ok(css.includes('--color-violet-600: #8f6f1f'));
  assert.ok(css.includes('--font-display: "Playfair Display"'));
  for (const neon of ['#8b5cf6', '#d946ef', '#e879f9', '#15152b']) {
    assert.ok(!css.toLowerCase().includes(neon), neon);
  }
});

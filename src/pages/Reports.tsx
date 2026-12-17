import React, { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Download, Printer, RefreshCw, Search, SlidersHorizontal, Star } from 'lucide-react';
import * as XLSX from 'xlsx';
import { format } from 'date-fns';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import {
  balanceSheet, cashFlow, payables, profitAndLoss, readyMadeProducts, receivables,
  type AccountingData,
} from '../lib/accounting';
import { ingredientValue, isIngredient, purchasedStock, purchasedValue } from '../lib/recipes';
import { useCoa } from '../hooks/useCoa';
import { accountBalances, reportSection } from '../lib/coa';
import {
  AGEING_COLUMNS, COMPANY_NAME, DATE_PRESETS, formatQboAmount,
  presetRange, qboDateLabel, qboPeriodLabel, type DatePreset, type NegativeFormat,
} from '../lib/qboReport';
import {
  filterReportGroups, reportName, salesByCategory, salesByDish, visibleReportRows,
  type ReportKey,
} from '../lib/reportCentre';
import { reportDetail, type DrillTarget } from '../lib/reportDetail';
import { ReportDetailView } from '../components/LedgerDetailTable';
import type { LedgerData } from '../lib/ledger';

// Accrual-basis reports in QuickBooks Online format. Calculations live in
// lib/accounting.ts (revenue/COGS on sale date, expenses on bill/expense
// date, purchases capitalised to inventory); this page is presentation:
// QBO header block, indentation hierarchy, "Total <account>" rows,
// parentheses negatives, section totals and double-underlined grand totals.

type ReportTab = ReportKey;

type RowKind = 'section' | 'line' | 'total' | 'grand';
interface QboRow {
  label: string;
  amount?: number;
  level: number;
  kind: RowKind;
  /** QBO drill-down: clicking the line opens its transaction detail. */
  drill?: DrillTarget;
  /** How the detail ties to this line (default: period for P&L/CF). */
  drillTie?: 'period' | 'closing';
  drillStart?: Date;
  drillEnd?: Date;
  /** Collapse group this row belongs to (section header carries the key). */
  group?: string;
  /** True on the section header row itself (clickable chevron). */
  groupHeader?: boolean;
}

const section = (label: string, level: number, group?: string): QboRow =>
  ({ label, level, kind: 'section', group, groupHeader: !!group });
const line = (label: string, amount: number, level: number, group?: string,
  drill?: DrillTarget, drillTie?: 'period' | 'closing', drillStart?: Date,
  drillEnd?: Date): QboRow =>
  ({ label, amount, level, kind: 'line', group, drill, drillTie, drillStart, drillEnd });
const total = (label: string, amount: number, level: number,
  drill?: DrillTarget, drillTie?: 'period' | 'closing'): QboRow =>
  ({ label, amount, level, kind: 'total', drill, drillTie });
const grand = (label: string, amount: number, level = 0): QboRow =>
  ({ label, amount, level, kind: 'grand' });

const QboHeader: React.FC<{ title: string; period: string }> = ({ title, period }) => (
  <div className="text-center pb-4">
    <div className="text-lg font-bold text-slate-900">{COMPANY_NAME}</div>
    <div className="text-base font-semibold text-slate-800">{title}</div>
    <div className="text-sm text-slate-600">{period}</div>
    <div className="text-sm text-slate-600">Accrual Basis</div>
  </div>
);

/** QBO single-amount-column table ("Total" column) with collapse/expand. */
const QboTable: React.FC<{
  rows: QboRow[];
  onDrill?: (row: QboRow) => void;
  showZeroRows?: boolean;
  negativeFormat?: NegativeFormat;
  collapseSignal?: { mode: 'all' | 'none'; n: number };
}> = ({ rows, onDrill, showZeroRows = true, negativeFormat = 'parentheses' as NegativeFormat, collapseSignal }) => {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!collapseSignal || collapseSignal.n === 0) return;
    setCollapsed(collapseSignal.mode === 'all'
      ? new Set(rows.filter(r => r.groupHeader && r.group).map(r => r.group!))
      : new Set());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [collapseSignal?.n]);
  const visibleRows = visibleReportRows<QboRow>(rows, showZeroRows);
  const toggle = (group: string) => setCollapsed(prev => {
    const next = new Set(prev);
    if (next.has(group)) next.delete(group); else next.add(group);
    return next;
  });
  return (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="border-b border-slate-300">
          <th className="text-left font-semibold text-slate-700 py-1.5" />
          <th className="text-right font-semibold text-slate-700 py-1.5 w-44">Total</th>
        </tr>
      </thead>
      <tbody>
        {visibleRows.map((row, i) => {
          if (row.group && !row.groupHeader && collapsed.has(row.group)) return null;
          const isSection = row.kind === 'section';
          const isTotal = row.kind === 'total';
          const isGrand = row.kind === 'grand';
          return (
            <tr key={i}
              className={cn(isTotal && 'border-t border-slate-400', isGrand && 'border-t border-slate-400')}
              style={isGrand ? { borderBottom: '3px double #334155' } : undefined}>
              <td className={cn('py-1 pr-4',
                isSection || isTotal || isGrand ? 'font-bold text-slate-900' : 'text-slate-800')}
                style={{ paddingLeft: `${row.level * 24 + 4}px` }}>
                {row.groupHeader ? (
                  <button type="button" onClick={() => toggle(row.group!)}
                    className="qbo-collapse inline-flex items-center gap-1 font-bold text-slate-900">
                    {collapsed.has(row.group!)
                      ? <ChevronRight size={14} className="text-slate-400" />
                      : <ChevronDown size={14} className="text-slate-400" />}
                    {row.label}
                  </button>
                ) : row.drill && onDrill ? (
                  <button type="button" onClick={() => onDrill(row)}
                    title="View transaction detail"
                    className="text-left text-violet-700 hover:underline">
                    {row.label}
                  </button>
                ) : row.label}
              </td>
              <td className={cn('py-1 text-right tabular-nums',
                isTotal || isGrand ? 'font-bold text-slate-900' : 'text-slate-800')}>
                {row.amount != null ? formatQboAmount(row.amount, negativeFormat) : ''}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
};

const Reports: React.FC = () => {
  const { shopId } = useAuth();
  const coa = useCoa(shopId);
  const [tab, setTab] = useState<ReportTab>('pl');
  const [view, setView] = useState<'centre' | 'report'>('centre');
  const [centreSearch, setCentreSearch] = useState('');
  const [favourites, setFavourites] = useState<ReportKey[]>(() => {
    try { return JSON.parse(localStorage.getItem('dawat-report-favourites') || '[]'); }
    catch { return []; }
  });
  const [customizeOpen, setCustomizeOpen] = useState(false);
  const [showZeroRows, setShowZeroRows] = useState(true);
  const [negativeFormat, setNegativeFormat] = useState<NegativeFormat>('parentheses');
  const [collapseSignal, setCollapseSignal] = useState<{ mode: 'all' | 'none'; n: number }>({ mode: 'none', n: 0 });
  const [preset, setPreset] = useState<DatePreset>('thisMonth');
  const [range, setRange] = useState(() => presetRange('thisMonth')!);
  const [data, setData] = useState<LedgerData | null>(null);
  const [drillRow, setDrillRow] = useState<QboRow | null>(null);
  const [drillDirect, setDrillDirect] = useState<{ target: DrillTarget; expected: number; tie: 'period' | 'closing'; start?: Date } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!shopId) return;
    let active = true;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const fetchTable = (table: string, filterCol = 'shopId') =>
          fetchAllPages<any>((from, to) =>
            supabase.from(table).select('*').eq(filterCol, shopId).range(from, to));
        const [sales, expenses, customers, products, accounts, financeTxs, inventoryLogs] = await Promise.all([
          fetchTable('sales'),
          fetchTable('expenses'),
          fetchTable('customers'),
          fetchTable('products'),
          fetchTable('finance_accounts', 'ownerShopId'),
          fetchTable('finance_transactions'),
          fetchTable('inventory_logs'),
        ]);
        if (active) setData({ sales, expenses, customers, products, accounts, financeTxs, inventoryLogs });
      } catch (e: any) {
        if (active) setError(e?.message || 'Reports could not be loaded.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [shopId, reloadKey]);

  const start = useMemo(() => new Date(`${range.start}T00:00:00`), [range.start]);
  const end = useMemo(() => new Date(`${range.end}T23:59:59`), [range.end]);

  const pl = useMemo(() => (data ? profitAndLoss(data, start, end) : null), [data, start, end]);
  const bs = useMemo(() => (data ? balanceSheet(data, end) : null), [data, end]);
  const cf = useMemo(() => (data ? cashFlow(data, start, end) : null), [data, start, end]);
  const ar = useMemo(() => (data ? receivables(data, end) : []), [data, end]);
  const ap = useMemo(() => (data ? payables(data, end) : []), [data, end]);
  const readyMadeRows = useMemo(
    () => (data ? readyMadeProducts(data.products)
      .sort((a: any, b: any) => (a.name || '').localeCompare(b.name || '')) : []),
    [data],
  );
  const coaBalances = useMemo(
    () => (data ? accountBalances(data, coa, start, end) : {} as Record<string, number>),
    [data, coa, start, end],
  );
  // QBO splits equity into Retained Earnings (prior years) + Net Income
  // (current year). Their sum is bs.retainedEarnings, unchanged.
  const netIncomeCurrentYear = useMemo(
    () => (data
      ? profitAndLoss(data, new Date(end.getFullYear(), 0, 1), end).netProfit
      : 0),
    [data, end],
  );
  const customBsAccounts = (sectionName: string) => coa.accounts.filter(a =>
    a.active && !a.system && reportSection(a.type) === sectionName);
  const ingredientRows = useMemo(
    () => (data ? data.products.filter(isIngredient)
      .sort((a: any, b: any) => (a.name || '').localeCompare(b.name || '')) : []),
    [data],
  );
  const salesCat = useMemo(
    () => (data ? salesByCategory(data, start, end) : { rows: [], total: 0 }),
    [data, start, end],
  );
  const salesDish = useMemo(
    () => (data ? salesByDish(data, start, end) : { rows: [], totalQty: 0, totalAmount: 0 }),
    [data, start, end],
  );

  const applyPreset = (next: DatePreset) => {
    setPreset(next);
    const r = presetRange(next);
    if (r) setRange(r);
  };

  const fmt = (n: number) => formatQboAmount(n, negativeFormat);
  const openReport = (key: ReportTab) => { setTab(key); clearDrill(); setView('report'); };
  const toggleFavourite = (key: ReportKey) => setFavourites(prev => {
    const next = prev.includes(key) ? prev.filter(k => k !== key) : [...prev, key];
    try { localStorage.setItem('dawat-report-favourites', JSON.stringify(next)); } catch { /* UI pref only */ }
    return next;
  });
  const qboTableProps = { showZeroRows, negativeFormat, collapseSignal };

  const plRows: QboRow[] = pl ? [
    section('Income', 0, 'income'),
    ...(pl.revenueByCategory.length
      ? pl.revenueByCategory.map(r => line(r.category, r.amount, 1, 'income', { kind: 'revenueCategory', category: r.category }))
      : [line('Sales - Food', 0, 1, 'income', { kind: 'revenueCategory', category: 'Sales - Food' })]),
    total('Total Income', pl.totalRevenue, 0, { kind: 'revenueAll' }),
    section('Cost of Goods Sold', 0, 'cogs'),
    line('COGS - Food', pl.cogs, 1, 'cogs', { kind: 'cogs' }),
    total('Total Cost of Goods Sold', pl.cogs, 0, { kind: 'cogs' }),
    total('Gross Profit', pl.grossProfit, 0),
    section('Expenses', 0, 'expenses'),
    ...(pl.expensesByCategory.length
      ? pl.expensesByCategory.map(r => line(r.category, r.amount, 1, 'expenses', { kind: 'expenseCategory', category: r.category }))
      : [line('No expenses', 0, 1, 'expenses')]),
    total('Total Expenses', pl.totalExpenses, 0),
    total('Net Operating Income', pl.netProfit, 0),
    section('Other Income', 0, 'otherIncome'),
    total('Total Other Income', 0, 0),
    section('Other Expenses', 0, 'otherExpenses'),
    total('Total Other Expenses', 0, 0),
    total('Net Other Income', 0, 0),
    grand('Net Income', pl.netProfit),
  ] : [];

  const itemAccountRows = (parentId: string, group: string): QboRow[] =>
    coa.accounts
      .filter(a => a.active && a.parentId === parentId && (coaBalances[a.id] || 0) !== 0)
      .map(a => line(a.name, coaBalances[a.id] || 0, 4, group, { kind: 'account', accountId: a.id }, 'closing'));

  const bsRows: QboRow[] = bs ? [
    section('ASSETS', 0),
    section('Current Assets', 1, 'currentAssets'),
    section('Bank Accounts', 2, 'bank'),
    ...bs.cashAndBank.map(r => {
      const financeAccount = (data?.accounts || []).find((a: any) => a.name === r.name && !a.isArchived);
      return line(r.name, r.balance, 3, 'bank',
        financeAccount ? { kind: 'bankAccount', accountId: financeAccount.id, name: r.name } : undefined,
        'closing');
    }),
    total('Total Bank Accounts', bs.totalCashAndBank, 2, { kind: 'cashBankAll' }, 'closing'),
    section('Accounts Receivable', 2, 'ar'),
    line('Accounts Receivable', bs.accountsReceivable, 3, 'ar', { kind: 'account', accountId: 'accounts-receivable' }, 'closing'),
    total('Total Accounts Receivable', bs.accountsReceivable, 2, { kind: 'account', accountId: 'accounts-receivable' }, 'closing'),
    section('Other Current Assets', 2, 'oca'),
    section('Inventory - Ingredients', 3, 'invIng'),
    ...itemAccountRows('inventory-ingredients', 'invIng'),
    total('Total Inventory - Ingredients', bs.inventoryIngredients, 3, { kind: 'inventoryGroup', group: 'ingredients' }, 'closing'),
    section('Inventory - Ready-made Products', 3, 'invReady'),
    ...itemAccountRows('inventory-ready-made', 'invReady'),
    total('Total Inventory - Ready-made Products', bs.inventoryReadyMade, 3, { kind: 'inventoryGroup', group: 'readyMade' }, 'closing'),
    ...customBsAccounts('Current Assets').map(a => line(a.name, coaBalances[a.id] || 0, 3, 'oca', { kind: 'account', accountId: a.id }, 'closing')),
    total('Total Other Current Assets', bs.inventory, 2, { kind: 'inventoryGroup', group: 'all' }, 'closing'),
    total('Total Current Assets', bs.totalAssets, 1),
    section('Fixed Assets', 1, 'fixed'),
    ...customBsAccounts('Fixed Assets').map(a => line(a.name, coaBalances[a.id] || 0, 2, 'fixed', { kind: 'account', accountId: a.id }, 'closing')),
    total('Total Fixed Assets',
      customBsAccounts('Fixed Assets').reduce((sum, a) => sum + (coaBalances[a.id] || 0), 0), 1),
    grand('TOTAL ASSETS', bs.totalAssets),
    section('LIABILITIES AND EQUITY', 0),
    section('Liabilities', 1),
    section('Current Liabilities', 2, 'currentLiab'),
    section('Accounts Payable', 3, 'ap'),
    line('Accounts Payable', bs.accountsPayable, 4, 'ap', { kind: 'account', accountId: 'accounts-payable' }, 'closing'),
    total('Total Accounts Payable', bs.accountsPayable, 3, { kind: 'account', accountId: 'accounts-payable' }, 'closing'),
    section('Other Current Liabilities', 3, 'ocl'),
    line('Accrued Expenses', bs.accruedExpenses, 4, 'ocl', { kind: 'account', accountId: 'accrued-expenses' }, 'closing'),
    ...customBsAccounts('Current Liabilities').map(a => line(a.name, coaBalances[a.id] || 0, 4, 'ocl', { kind: 'account', accountId: a.id }, 'closing')),
    total('Total Other Current Liabilities',
      bs.accruedExpenses
      + customBsAccounts('Current Liabilities').reduce((sum, a) => sum + (coaBalances[a.id] || 0), 0), 3),
    total('Total Current Liabilities', bs.totalLiabilities, 2),
    section('Long-Term Liabilities', 2, 'ltl'),
    ...customBsAccounts('Long-term Liabilities').map(a => line(a.name, coaBalances[a.id] || 0, 3, 'ltl', { kind: 'account', accountId: a.id }, 'closing')),
    total('Total Long-Term Liabilities',
      customBsAccounts('Long-term Liabilities').reduce((sum, a) => sum + (coaBalances[a.id] || 0), 0), 2),
    total('Total Liabilities', bs.totalLiabilities, 1),
    section('Equity', 1, 'equity'),
    line('Owner Capital', coaBalances['owner-capital'] || 0, 2, 'equity', { kind: 'equity', part: 'ownerCapital' }, 'closing'),
    line('Opening Balance Equity', bs.openingBalanceEquity, 2, 'equity', { kind: 'equity', part: 'opening' }, 'closing'),
    line('Retained Earnings', bs.retainedEarnings - netIncomeCurrentYear, 2, 'equity', { kind: 'equity', part: 'retained' }, 'closing', new Date('2000-01-01T00:00:00'), new Date(end.getFullYear() - 1, 11, 31, 23, 59, 59)),
    line('Net Income', netIncomeCurrentYear, 2, 'equity', { kind: 'equity', part: 'netIncome' }, 'period', new Date(end.getFullYear(), 0, 1)),
    total('Total Equity', bs.totalEquity, 1),
    grand('TOTAL LIABILITIES AND EQUITY', bs.totalLiabilitiesAndEquity),
    ...(bs.difference !== 0
      ? [total('Difference (Assets - Liabilities - Equity) — does not balance', bs.difference, 0)]
      : []),
  ] : [];

  const operatingNet = cf
    ? cf.receiptsFromCustomers + cf.creditPaymentsReceived + cf.reversalsNet
      - cf.expensesPaid - cf.billPayments - cf.inventoryPurchasesPaid - cf.otherPayouts
    : 0;
  const cfRows: QboRow[] = cf ? [
    section('OPERATING ACTIVITIES', 0, 'operating'),
    line('Receipts from customers', cf.receiptsFromCustomers, 1, 'operating', { kind: 'cashflow', line: 'receipts' }),
    line('Credit payments received', cf.creditPaymentsReceived, 1, 'operating', { kind: 'cashflow', line: 'creditPayments' }),
    line('Expenses paid', -cf.expensesPaid, 1, 'operating', { kind: 'cashflow', line: 'expensesPaid' }),
    line('Bill payments', -cf.billPayments, 1, 'operating', { kind: 'cashflow', line: 'billPayments' }),
    line('Inventory purchases paid', -cf.inventoryPurchasesPaid, 1, 'operating', { kind: 'cashflow', line: 'inventoryPurchases' }),
    line('Other payouts', -cf.otherPayouts, 1, 'operating', { kind: 'cashflow', line: 'otherPayouts' }),
    ...(cf.reversalsNet !== 0
      ? [line('Reversals / adjustments (net)', cf.reversalsNet, 1, 'operating', { kind: 'cashflow', line: 'reversals' })] : []),
    total('Net cash provided by operating activities', operatingNet, 0),
    section('INVESTING ACTIVITIES', 0, 'investing'),
    line('Fixed asset purchases / sales', 0, 1, 'investing'),
    total('Net cash provided by investing activities', 0, 0),
    section('FINANCING ACTIVITIES', 0, 'financing'),
    line('Opening balances / capital in', cf.openingBalancesIn, 1, 'financing', { kind: 'cashflow', line: 'openingIn' }),
    total('Net cash provided by financing activities', cf.openingBalancesIn, 0),
    total('Net increase (decrease) in cash', cf.netChange, 0),
    line('Cash at beginning of period', cf.openingCash, 0),
    grand('Cash at end of period', cf.closingCash),
  ] : [];

  const exportExcel = () => {
    if (!data || !pl || !bs || !cf) return;
    const wb = XLSX.utils.book_new();
    const add = (name: string, title: string, period: string, rows: Array<Array<string | number>>) => {
      const sheet = XLSX.utils.aoa_to_sheet([
        [COMPANY_NAME], [title], [period], ['Accrual Basis'], [], ...rows,
      ]);
      XLSX.utils.book_append_sheet(wb, sheet, name);
    };
    const qboRows = (rows: QboRow[]) => rows.map(r => [
      `${'    '.repeat(r.level)}${r.label}`,
      r.amount != null ? r.amount : '',
    ]);
    add('Profit and Loss', 'Profit and Loss', qboPeriodLabel(start, end), qboRows(plRows));
    add('Balance Sheet', 'Balance Sheet', `As of ${qboDateLabel(end)}`, qboRows(bsRows));
    add('Cash Flows', 'Statement of Cash Flows', qboPeriodLabel(start, end), qboRows(cfRows));
    add('A/R Aging Summary', 'A/R Aging Summary', `As of ${qboDateLabel(end)}`, [
      ['Customer', ...AGEING_COLUMNS, 'Total'],
      ...ar.map(r => [r.name, ...AGEING_COLUMNS.map(c => r.ageing[c] || 0), r.balance]),
      ['TOTAL', ...AGEING_COLUMNS.map(c => ar.reduce((a, r) => a + (r.ageing[c] || 0), 0)),
        ar.reduce((a, r) => a + r.balance, 0)],
    ]);
    add('A/P Aging Summary', 'A/P Aging Summary', `As of ${qboDateLabel(end)}`, [
      ['Vendor', ...AGEING_COLUMNS, 'Total'],
      ...ap.map(r => [r.vendor, ...AGEING_COLUMNS.map(c => r.ageing[c] || 0), r.balance]),
      ['TOTAL', ...AGEING_COLUMNS.map(c => ap.reduce((a, r) => a + (r.ageing[c] || 0), 0)),
        ap.reduce((a, r) => a + r.balance, 0)],
    ]);
    add('Inventory Valuation', 'Inventory Valuation Summary', `As of ${qboDateLabel(end)}`, [
      ['Item', 'Qty', 'Rate', 'Asset Value'],
      ['Ingredients'],
      ...ingredientRows.map((i: any) => [
        `    ${i.name}`, Number(i.stockQuantity) || 0,
        Number(i.costPrice) || 0, ingredientValue(i),
      ]),
      ['Total Ingredients', '', '', bs.inventoryIngredients],
      ['Ready-made Products'],
      ...readyMadeRows.map((i: any) => {
        const s = purchasedStock(i);
        return [`    ${i.name}`, s.qty, s.wac, purchasedValue(i)];
      }),
      ['Total Ready-made Products', '', '', bs.inventoryReadyMade],
      ['TOTAL', '', '', bs.inventory],
    ]);
    add('Customer Balances', 'Customer Balance Summary', `As of ${qboDateLabel(end)}`, [
      ['Customer', 'Balance'],
      ...ar.map(r => [r.name, r.balance]),
      ['TOTAL', ar.reduce((a, r) => a + r.balance, 0)],
    ]);
    add('Vendor Balances', 'Vendor Balance Summary', `As of ${qboDateLabel(end)}`, [
      ['Vendor', 'Balance'],
      ...ap.map(r => [r.vendor, r.balance]),
      ['TOTAL', ap.reduce((a, r) => a + r.balance, 0)],
    ]);
    add('Sales by Category', 'Sales by Category', qboPeriodLabel(start, end), [
      ['Category', 'Amount'],
      ...salesCat.rows.map(r => [r.category, r.amount]),
      ['TOTAL', salesCat.total],
    ]);
    add('Sales by Dish', 'Sales by Dish', qboPeriodLabel(start, end), [
      ['Dish', 'Qty', 'Amount'],
      ...salesDish.rows.map(r => [r.dish, r.qty, r.amount]),
      ['TOTAL', salesDish.totalQty, salesDish.totalAmount],
    ]);
    XLSX.writeFile(wb, `Dawat_Al_Haram_Reports_${range.start}_to_${range.end}.xlsx`);
  };

  if (loading && !data) return <LoadingSpinner />;

  const ageingTable = (
    rows: Array<{ name: string; balance: number; ageing: Record<string, number> }>,
    nameLabel: string,
    onRowClick?: (row: { name: string; balance: number }) => void,
  ) => (
    <div className="overflow-x-auto">
      <table className="w-full border-collapse text-sm min-w-[760px]">
        <thead>
          <tr className="border-b border-slate-300">
            <th className="text-left font-semibold text-slate-700 py-1.5">{nameLabel}</th>
            {AGEING_COLUMNS.map(c => (
              <th key={c} className="text-right font-semibold text-slate-700 py-1.5 px-3">{c}</th>
            ))}
            <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Total</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.name}>
              <td className="py-1 text-slate-800">
                {onRowClick ? (
                  <button type="button" onClick={() => onRowClick(r)}
                    title="View transaction detail"
                    className="text-left text-violet-700 hover:underline">{r.name}</button>
                ) : r.name}
              </td>
              {AGEING_COLUMNS.map(c => (
                <td key={c} className="py-1 px-3 text-right tabular-nums text-slate-800">
                  {fmt(r.ageing[c] || 0)}
                </td>
              ))}
              <td className="py-1 px-3 text-right tabular-nums font-semibold text-slate-900">
                {fmt(r.balance)}
              </td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={7} className="py-8 text-center text-slate-400">Nothing outstanding.</td></tr>
          )}
        </tbody>
        <tfoot>
          <tr className="border-t border-slate-400" style={{ borderBottom: '3px double #334155' }}>
            <td className="py-1 font-bold text-slate-900">TOTAL</td>
            {AGEING_COLUMNS.map(c => (
              <td key={c} className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">
                {fmt(rows.reduce((a, r) => a + (r.ageing[c] || 0), 0))}
              </td>
            ))}
            <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">
              {fmt(rows.reduce((a, r) => a + r.balance, 0))}
            </td>
          </tr>
        </tfoot>
      </table>
    </div>
  );


  const balanceTable = (
    rows: Array<{ name: string; balance: number }>, nameLabel: string,
    onRowClick: (row: { name: string; balance: number }) => void,
  ) => (
    <table className="w-full border-collapse text-sm">
      <thead>
        <tr className="border-b border-slate-300">
          <th className="text-left font-semibold text-slate-700 py-1.5">{nameLabel}</th>
          <th className="text-right font-semibold text-slate-700 py-1.5 w-44">Balance</th>
        </tr>
      </thead>
      <tbody>
        {rows.filter(r => showZeroRows || r.balance !== 0).map(r => (
          <tr key={r.name}>
            <td className="py-1 text-slate-800">
              <button type="button" onClick={() => onRowClick(r)} title="View transaction detail"
                className="text-left text-violet-700 hover:underline">{r.name}</button>
            </td>
            <td className="py-1 text-right tabular-nums text-slate-800">{fmt(r.balance)}</td>
          </tr>
        ))}
        {rows.length === 0 && (
          <tr><td colSpan={2} className="py-8 text-center text-slate-400">Nothing outstanding.</td></tr>
        )}
      </tbody>
      <tfoot>
        <tr className="border-t border-slate-400" style={{ borderBottom: '3px double #554a37' }}>
          <td className="py-1 font-bold text-slate-900">TOTAL</td>
          <td className="py-1 text-right tabular-nums font-bold text-slate-900">
            {fmt(rows.reduce((a, r) => a + r.balance, 0))}
          </td>
        </tr>
      </tfoot>
    </table>
  );

  const sheet = (title: string, period: string, children: React.ReactNode, footnote?: string) => (
    <div className="qbo-print bg-white border border-slate-200 shadow-sm px-6 py-6 md:px-10">
      <QboHeader title={title} period={period} />
      {children}
      {footnote && <p className="no-print text-xs text-slate-400 mt-4">{footnote}</p>}
    </div>
  );

  const activeDrill = drillDirect || (drillRow?.drill ? {
    target: drillRow.drill,
    expected: drillRow.amount || 0,
    tie: drillRow.drillTie || (tab === 'bs' ? 'closing' as const : 'period' as const),
    start: drillRow.drillStart,
    end: drillRow.drillEnd,
  } : null);
  const detail = data && activeDrill ? reportDetail(data, coa, activeDrill.target, {
    start: activeDrill.start || (activeDrill.tie === 'closing'
      ? new Date('2000-01-01T00:00:00') : start),
    end: (activeDrill as any).end || end,
    expected: activeDrill.expected,
    tie: activeDrill.tie,
  }) : null;
  const clearDrill = () => { setDrillRow(null); setDrillDirect(null); };

  return (
    <div className="space-y-4 animate-in fade-in duration-500 pb-12">
      {view === 'centre' && !detail && (
        <div className="no-print space-y-4">
          <div className="glass-card p-5">
            <h1 className="text-2xl font-bold text-slate-900">Reports</h1>
            <p className="text-sm text-slate-500 mt-1">
              Business overview, who owes you, what you owe, inventory and sales — accrual basis.
              Star a report to keep it in Favourites.
            </p>
            <div className="relative mt-4 max-w-md">
              <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input value={centreSearch} onChange={e => setCentreSearch(e.target.value)}
                placeholder="Search reports…"
                className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-medium text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-500" />
            </div>
          </div>
          {favourites.length > 0 && !centreSearch && (
            <div className="glass-card p-5">
              <h2 className="text-base font-bold text-slate-900 mb-2">Favourites</h2>
              <div className="divide-y divide-slate-100">
                {favourites.map(key => (
                  <div key={key} className="flex items-center gap-3 py-2.5">
                    <button type="button" onClick={() => toggleFavourite(key)}
                      title="Remove from favourites" className="text-violet-600 shrink-0">
                      <Star size={17} fill="currentColor" />
                    </button>
                    <button type="button" onClick={() => openReport(key)}
                      className="text-left font-semibold text-violet-700 hover:underline">{reportName(key)}</button>
                    <button type="button" onClick={() => openReport(key)}
                      className="ml-auto px-3 py-1.5 text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white rounded-lg">Run</button>
                  </div>
                ))}
              </div>
            </div>
          )}
          {filterReportGroups(centreSearch).map(group => (
            <div key={group.title} className="glass-card p-5">
              <h2 className="text-base font-bold text-slate-900 mb-2">{group.title}</h2>
              <div className="divide-y divide-slate-100">
                {group.reports.map(r => (
                  <div key={r.key} className="flex items-center gap-3 py-2.5">
                    <button type="button" onClick={() => toggleFavourite(r.key)}
                      title={favourites.includes(r.key) ? 'Remove from favourites' : 'Add to favourites'}
                      className={cn('shrink-0', favourites.includes(r.key) ? 'text-violet-600' : 'text-slate-300 hover:text-violet-500')}>
                      <Star size={17} fill={favourites.includes(r.key) ? 'currentColor' : 'none'} />
                    </button>
                    <div className="min-w-0">
                      <button type="button" onClick={() => openReport(r.key)}
                        className="text-left font-semibold text-violet-700 hover:underline">{r.name}</button>
                      <p className="text-xs text-slate-500">{r.description}</p>
                    </div>
                    <button type="button" onClick={() => openReport(r.key)}
                      className="ml-auto shrink-0 px-3 py-1.5 text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white rounded-lg">Run</button>
                  </div>
                ))}
              </div>
            </div>
          ))}
          {filterReportGroups(centreSearch).length === 0 && (
            <div className="glass-card p-8 text-center text-sm text-slate-500">
              No reports match “{centreSearch}”.
            </div>
          )}
        </div>
      )}

      {/* QBO-style report viewer toolbar */}
      {view === 'report' && (
      <div className="no-print glass-card p-4 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => { setView('centre'); clearDrill(); }}
            className="flex items-center gap-1.5 text-sm font-bold text-violet-700 hover:underline">
            <ArrowLeft size={16} /> Reports centre
          </button>
          <h1 className="text-xl font-bold text-slate-900">{reportName(tab)}</h1>
          <span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-wider bg-violet-100 text-violet-700">
            Accrual basis
          </span>
          <button type="button" onClick={() => toggleFavourite(tab)}
            title={favourites.includes(tab) ? 'Remove from favourites' : 'Add to favourites'}
            className={cn(favourites.includes(tab) ? 'text-violet-600' : 'text-slate-300 hover:text-violet-500')}>
            <Star size={18} fill={favourites.includes(tab) ? 'currentColor' : 'none'} />
          </button>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">Report period</label>
            <select value={preset} onChange={e => applyPreset(e.target.value as DatePreset)}
              className="block mt-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900">
              {DATE_PRESETS.map(p => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </div>
          <div>
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">From</label>
            <input type="date" value={range.start}
              onChange={e => { setPreset('custom'); setRange({ ...range, start: e.target.value }); }}
              className="block mt-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900" />
          </div>
          <div>
            <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">To</label>
            <input type="date" value={range.end}
              onChange={e => { setPreset('custom'); setRange({ ...range, end: e.target.value }); }}
              className="block mt-1 px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900" />
          </div>
          <button type="button" onClick={() => setReloadKey(k => k + 1)}
            className="flex items-center gap-2 px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-bold text-sm rounded-lg">
            <RefreshCw size={15} /> Run report
          </button>
          <div className="flex gap-2 ml-auto">
            <button type="button" onClick={() => setCustomizeOpen(o => !o)}
              className={cn('flex items-center gap-2 px-4 py-2 border font-bold text-sm rounded-lg',
                customizeOpen ? 'bg-violet-50 border-violet-300 text-violet-700' : 'bg-white border-slate-300 text-slate-700')}>
              <SlidersHorizontal size={15} /> Customize
            </button>
            <button type="button" onClick={() => window.print()} disabled={!data}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 text-slate-700 font-bold text-sm rounded-lg disabled:opacity-50">
              <Printer size={15} /> Print
            </button>
            <button type="button" onClick={exportExcel} disabled={!data}
              className="flex items-center gap-2 px-4 py-2 bg-white border border-slate-300 text-slate-700 font-bold text-sm rounded-lg disabled:opacity-50">
              <Download size={15} /> Export to Excel
            </button>
          </div>
        </div>
        <p className="text-xs text-slate-400">
          Profit and Loss and Statement of Cash Flows use the report period. Balance Sheet, aging and
          inventory reports are as of the To date ({format(end, 'dd MMM yyyy')}). Click any account line to see its transaction detail.
        </p>
        {customizeOpen && (
          <div className="border-t border-slate-200 pt-3 flex flex-wrap items-center gap-x-6 gap-y-3 text-sm">
            <label className="flex items-center gap-2 font-medium text-slate-700">
              <input type="checkbox" checked={showZeroRows}
                onChange={e => setShowZeroRows(e.target.checked)}
                className="w-4 h-4 rounded border-slate-300 text-violet-600 focus:ring-violet-500/30" />
              Show zero rows
            </label>
            <label className="flex items-center gap-2 font-medium text-slate-700">
              Negative numbers
              <select value={negativeFormat}
                onChange={e => setNegativeFormat(e.target.value as NegativeFormat)}
                className="px-2 py-1.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900">
                <option value="parentheses">(1,234.00)</option>
                <option value="minus">-1,234.00</option>
              </select>
            </label>
            <div className="flex gap-2">
              <button type="button"
                onClick={() => setCollapseSignal(sig => ({ mode: 'all', n: sig.n + 1 }))}
                className="px-3 py-1.5 text-xs font-bold bg-white border border-slate-300 text-slate-700 rounded-lg">
                Collapse sections
              </button>
              <button type="button"
                onClick={() => setCollapseSignal(sig => ({ mode: 'none', n: sig.n + 1 }))}
                className="px-3 py-1.5 text-xs font-bold bg-white border border-slate-300 text-slate-700 rounded-lg">
                Expand sections
              </button>
            </div>
          </div>
        )}
      </div>
      )}

      {detail && (
        <ReportDetailView
          detail={detail}
          periodLabel={activeDrill?.tie === 'closing'
            ? `As of ${qboDateLabel(end)}` : qboPeriodLabel(start, end)}
          onBack={clearDrill}
        />
      )}

      {error && (
        <div role="alert" className="no-print glass-card p-6 border-l-4 border-l-red-500">
          <p className="text-sm font-bold text-red-600">Reports could not be loaded completely.</p>
          <p className="text-xs text-slate-500 mt-1">{error} Tap Run report to try again.</p>
        </div>
      )}

      {!detail && view === 'report' && data && pl && tab === 'pl' && sheet(
        'Profit and Loss', qboPeriodLabel(start, end),
        <QboTable rows={plRows} onDrill={setDrillRow} {...qboTableProps} />,
        `${pl.salesCount} sale(s) in period. Credit sales are included in income; unpaid amounts sit in Accounts Receivable.`,
      )}

      {!detail && view === 'report' && data && bs && tab === 'bs' && sheet(
        'Balance Sheet', `As of ${qboDateLabel(end)}`,
        <QboTable rows={bsRows} onDrill={setDrillRow} {...qboTableProps} />,
        'Opening Balance Equity is the transparent balancing figure (opening cash/bank, stock and capital brought in before these records). Receivables and inventory are current balances; cash/bank and payables are computed as of the selected date.',
      )}

      {!detail && view === 'report' && data && cf && tab === 'cf' && sheet(
        'Statement of Cash Flows', qboPeriodLabel(start, end),
        <QboTable rows={cfRows} onDrill={setDrillRow} {...qboTableProps} />,
        'Direct method, from the finance ledger. Inventory purchases recorded as an unpaid Bill do not appear here until paid; transfers between your own accounts net to zero and are excluded.',
      )}

      {!detail && view === 'report' && data && bs && tab === 'ar' && sheet(
        'A/R Aging Summary', `As of ${qboDateLabel(end)}`,
        ageingTable(ar, 'Customer', r => {
          const customer = ar.find(c => c.name === r.name);
          if (customer) setDrillDirect({
            target: { kind: 'customer', customerId: customer.customerId, name: customer.name },
            expected: customer.balance, tie: 'closing',
          });
        }),
        `Total ties to Balance Sheet Accounts Receivable (${fmt(bs.accountsReceivable)}). Aging allocates payments oldest-first (FIFO).`,
      )}

      {!detail && view === 'report' && data && bs && tab === 'ap' && sheet(
        'A/P Aging Summary', `As of ${qboDateLabel(end)}`,
        ageingTable(ap.map(r => ({ name: r.vendor, balance: r.balance, ageing: r.ageing })), 'Vendor',
          r => setDrillDirect({
            target: { kind: 'vendor', vendor: r.name }, expected: r.balance, tie: 'closing',
          })),
        `Total ties to Balance Sheet Accounts Payable (${fmt(bs.accountsPayable)}). Aging is by due date.`,
      )}

      {!detail && view === 'report' && data && bs && tab === 'inventory' && sheet(
        'Inventory Valuation Summary', `As of ${qboDateLabel(end)}`,
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm min-w-[560px]">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left font-semibold text-slate-700 py-1.5">Item</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Qty</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Rate</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Asset Value</th>
              </tr>
            </thead>
            <tbody>
              <tr><td className="py-1 font-bold text-slate-900" colSpan={4}>Ingredients</td></tr>
              {ingredientRows.map((i: any) => (
                <tr key={i.id}>
                  <td className="py-1 pl-6 text-slate-800">
                    <button type="button" title="View item detail"
                      onClick={() => setDrillDirect({
                        target: { kind: 'item', productId: i.id },
                        expected: ingredientValue(i), tie: 'closing',
                      })}
                      className="text-left text-violet-700 hover:underline">{i.name}</button>
                  </td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                    {Number(i.stockQuantity) || 0}{i.unit ? ` ${i.unit}` : ''}
                  </td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                    {fmt(Number(i.costPrice) || 0)}
                  </td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                    {fmt(ingredientValue(i))}
                  </td>
                </tr>
              ))}
              {ingredientRows.length === 0 && (
                <tr><td className="py-1 pl-6 text-slate-400" colSpan={4}>
                  No ingredients yet. Add them in Recipes → Ingredients &amp; Purchases.
                </td></tr>
              )}
              <tr className="border-t border-slate-400">
                <td className="py-1 font-bold text-slate-900" colSpan={3}>
                  <button type="button" title="View all ingredient transactions"
                    onClick={() => setDrillDirect({
                      target: { kind: 'inventoryGroup', group: 'ingredients' },
                      expected: bs.inventoryIngredients, tie: 'closing',
                    })}
                    className="text-left text-violet-700 hover:underline">Total Ingredients</button>
                </td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">
                  {fmt(bs.inventoryIngredients)}
                </td>
              </tr>
              <tr><td className="py-1 pt-3 font-bold text-slate-900" colSpan={4}>Ready-made Products</td></tr>
              {readyMadeRows.map((i: any) => {
                const s = purchasedStock(i);
                return (
                  <tr key={i.id}>
                    <td className="py-1 pl-6 text-slate-800">
                      <button type="button" title="View item detail"
                        onClick={() => setDrillDirect({
                          target: { kind: 'item', productId: i.id },
                          expected: purchasedValue(i), tie: 'closing',
                        })}
                        className="text-left text-violet-700 hover:underline">{i.name}</button>
                      {!s.initialized && (
                        <span className="no-print ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-700">
                          Opening stock not set
                        </span>
                      )}
                    </td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                      {s.qty} {i.unit || 'piece'}
                    </td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                      {fmt(s.wac)}
                    </td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                      {fmt(purchasedValue(i))}
                    </td>
                  </tr>
                );
              })}
              {readyMadeRows.length === 0 && (
                <tr><td className="py-1 pl-6 text-slate-400" colSpan={4}>
                  No ready-made products. Naan/Roti appear here once the menu is loaded.
                </td></tr>
              )}
              <tr className="border-t border-slate-400">
                <td className="py-1 font-bold text-slate-900" colSpan={3}>
                  <button type="button" title="View all ready-made transactions"
                    onClick={() => setDrillDirect({
                      target: { kind: 'inventoryGroup', group: 'readyMade' },
                      expected: bs.inventoryReadyMade, tie: 'closing',
                    })}
                    className="text-left text-violet-700 hover:underline">Total Ready-made Products</button>
                </td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">
                  {fmt(bs.inventoryReadyMade)}
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-400" style={{ borderBottom: '3px double #334155' }}>
                <td className="py-1 font-bold text-slate-900" colSpan={3}>
                  <button type="button" title="View all inventory transactions"
                    onClick={() => setDrillDirect({
                      target: { kind: 'inventoryGroup', group: 'all' },
                      expected: bs.inventory, tie: 'closing',
                    })}
                    className="text-left text-violet-700 hover:underline">TOTAL</button>
                </td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">
                  {fmt(bs.inventory)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>,
        'Rate is the weighted average cost. Total ties to Balance Sheet inventory.',
      )}

      {!detail && view === 'report' && data && bs && tab === 'custBal' && sheet(
        'Customer Balance Summary', `As of ${qboDateLabel(end)}`,
        balanceTable(ar, 'Customer', r => {
          const customer = ar.find(c => c.name === r.name);
          if (customer) setDrillDirect({
            target: { kind: 'customer', customerId: customer.customerId, name: customer.name },
            expected: customer.balance, tie: 'closing',
          });
        }),
        `Total ties to Balance Sheet Accounts Receivable (${fmt(bs.accountsReceivable)}).`,
      )}

      {!detail && view === 'report' && data && bs && tab === 'vendBal' && sheet(
        'Vendor Balance Summary', `As of ${qboDateLabel(end)}`,
        balanceTable(ap.map(r => ({ name: r.vendor, balance: r.balance })), 'Vendor',
          r => setDrillDirect({
            target: { kind: 'vendor', vendor: r.name }, expected: r.balance, tie: 'closing',
          })),
        `Total ties to Balance Sheet Accounts Payable (${fmt(bs.accountsPayable)}).`,
      )}

      {!detail && view === 'report' && data && tab === 'salesCat' && sheet(
        'Sales by Category', qboPeriodLabel(start, end),
        <QboTable
          rows={[
            ...salesCat.rows
              .filter(r => showZeroRows || r.amount !== 0)
              .map(r => line(r.category, r.amount, 1, undefined,
                { kind: 'revenueCategory', category: r.category })),
            total('TOTAL', salesCat.total, 0, { kind: 'revenueAll' }),
          ]}
          onDrill={setDrillRow} {...qboTableProps}
        />,
        'Ties to Total Income on the Profit and Loss for the same period.',
      )}

      {!detail && view === 'report' && data && tab === 'salesDish' && sheet(
        'Sales by Dish', qboPeriodLabel(start, end),
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm min-w-[480px]">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left font-semibold text-slate-700 py-1.5">Dish</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Qty Sold</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Amount</th>
              </tr>
            </thead>
            <tbody>
              {salesDish.rows.filter(r => showZeroRows || r.amount !== 0).map(r => (
                <tr key={r.dish}>
                  <td className="py-1 text-slate-800">{r.dish}</td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">{r.qty}</td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">{fmt(r.amount)}</td>
                </tr>
              ))}
              {salesDish.rows.length === 0 && (
                <tr><td colSpan={3} className="py-8 text-center text-slate-400">No sales in this period.</td></tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-400" style={{ borderBottom: '3px double #554a37' }}>
                <td className="py-1 font-bold text-slate-900">TOTAL</td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">{salesDish.totalQty}</td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">{fmt(salesDish.totalAmount)}</td>
              </tr>
            </tfoot>
          </table>
        </div>,
        'Qty is sale-line quantity across sizes (Half/Full/kg). Amount ties to item revenue in the period.',
      )}

      {!detail && view === 'report' && data && bs && tab === 'invDetail' && sheet(
        'Inventory Items Detail', `As of ${qboDateLabel(end)}`,
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-sm min-w-[640px]">
            <thead>
              <tr className="border-b border-slate-300">
                <th className="text-left font-semibold text-slate-700 py-1.5">Item</th>
                <th className="text-left font-semibold text-slate-700 py-1.5 px-3">Type</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Qty on Hand</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">WAC Rate</th>
                <th className="text-right font-semibold text-slate-700 py-1.5 px-3">Asset Value</th>
              </tr>
            </thead>
            <tbody>
              {ingredientRows.map((i: any) => (
                <tr key={i.id}>
                  <td className="py-1 text-slate-800">
                    <button type="button" title="View item history"
                      onClick={() => setDrillDirect({
                        target: { kind: 'item', productId: i.id },
                        expected: ingredientValue(i), tie: 'closing',
                      })}
                      className="text-left text-violet-700 hover:underline">{i.name}</button>
                  </td>
                  <td className="py-1 px-3 text-slate-500">Ingredient</td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">
                    {Number(i.stockQuantity) || 0}{i.unit ? ` ${i.unit}` : ''}
                  </td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">{fmt(Number(i.costPrice) || 0)}</td>
                  <td className="py-1 px-3 text-right tabular-nums text-slate-800">{fmt(ingredientValue(i))}</td>
                </tr>
              ))}
              {readyMadeRows.map((i: any) => {
                const st = purchasedStock(i);
                return (
                  <tr key={i.id}>
                    <td className="py-1 text-slate-800">
                      <button type="button" title="View item history"
                        onClick={() => setDrillDirect({
                          target: { kind: 'item', productId: i.id },
                          expected: purchasedValue(i), tie: 'closing',
                        })}
                        className="text-left text-violet-700 hover:underline">{i.name}</button>
                    </td>
                    <td className="py-1 px-3 text-slate-500">Ready-made</td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">{st.qty} {i.unit || 'piece'}</td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">{fmt(st.wac)}</td>
                    <td className="py-1 px-3 text-right tabular-nums text-slate-800">{fmt(purchasedValue(i))}</td>
                  </tr>
                );
              })}
              {ingredientRows.length === 0 && readyMadeRows.length === 0 && (
                <tr><td colSpan={5} className="py-8 text-center text-slate-400">
                  No inventory items yet. Create them in Inventory Items or inside a Bill/Expense.
                </td></tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-400" style={{ borderBottom: '3px double #554a37' }}>
                <td className="py-1 font-bold text-slate-900" colSpan={4}>TOTAL</td>
                <td className="py-1 px-3 text-right tabular-nums font-bold text-slate-900">{fmt(bs.inventory)}</td>
              </tr>
            </tfoot>
          </table>
        </div>,
        'Click an item for its purchase/consumption history. Total ties to Balance Sheet inventory.',
      )}
    </div>
  );
};

export default Reports;

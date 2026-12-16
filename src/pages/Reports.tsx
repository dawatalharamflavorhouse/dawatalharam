import React, { useEffect, useMemo, useState } from 'react';
import { FileText, Download, RefreshCw } from 'lucide-react';
import * as XLSX from 'xlsx';
import { format, subDays } from 'date-fns';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { fetchAllPages } from '../lib/fetchAllPages';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import {
  balanceSheet, cashFlow, payables, profitAndLoss, readyMadeProducts, receivables,
  type AccountingData,
} from '../lib/accounting';
import { ingredientValue, isIngredient, purchasedStock, purchasedValue } from '../lib/recipes';
import { useCoa } from '../hooks/useCoa';
import { accountBalances, reportSection } from '../lib/coa';

// Accrual-basis, QBO-style reports. Revenue/COGS on sale date, expenses on
// bill/expense date, purchases capitalised to inventory, receipts/payments
// move cash + AR/AP only. See lib/accounting.ts.

type ReportTab = 'pl' | 'bs' | 'cf' | 'ar' | 'ap' | 'inventory';

const TABS: Array<{ key: ReportTab; label: string }> = [
  { key: 'pl', label: 'Profit & Loss' },
  { key: 'bs', label: 'Balance Sheet' },
  { key: 'cf', label: 'Cash Flow' },
  { key: 'ar', label: 'Receivables' },
  { key: 'ap', label: 'Payables' },
  { key: 'inventory', label: 'Inventory' },
];

const Row: React.FC<{ label: string; amount: number; bold?: boolean; indent?: boolean; negative?: boolean }> =
  ({ label, amount, bold, indent, negative }) => (
    <div className={cn('flex justify-between items-center py-2.5 border-b border-slate-100', indent && 'pl-6')}>
      <span className={cn('text-sm', bold ? 'font-extrabold text-slate-900' : 'font-medium text-slate-600')}>{label}</span>
      <span className={cn('text-sm', bold ? 'font-black text-slate-900' : 'font-bold text-slate-700',
        negative && amount !== 0 && 'text-rose-600')}>
        {negative && amount !== 0 ? `- ${formatCurrency(Math.abs(amount))}` : formatCurrency(amount)}
      </span>
    </div>
  );

const Section: React.FC<{ title: string; children: React.ReactNode }> = ({ title, children }) => (
  <div className="glass-card p-6 md:p-8">
    <h3 className="text-base font-extrabold text-slate-900 uppercase tracking-wider mb-3">{title}</h3>
    {children}
  </div>
);

const Reports: React.FC = () => {
  const { shopId } = useAuth();
  const coa = useCoa(shopId);
  const [tab, setTab] = useState<ReportTab>('pl');
  const [range, setRange] = useState({
    start: format(subDays(new Date(), 29), 'yyyy-MM-dd'),
    end: format(new Date(), 'yyyy-MM-dd'),
  });
  const [data, setData] = useState<AccountingData | null>(null);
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
        const [sales, expenses, customers, products, accounts, financeTxs] = await Promise.all([
          fetchTable('sales'),
          fetchTable('expenses'),
          fetchTable('customers'),
          fetchTable('products'),
          fetchTable('finance_accounts', 'ownerShopId'),
          fetchTable('finance_transactions'),
        ]);
        if (active) setData({ sales, expenses, customers, products, accounts, financeTxs });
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
  // Custom (non-system) balance-sheet accounts from the Chart of Accounts.
  const customBsAccounts = (section: string) => coa.accounts.filter(a =>
    a.active && !a.system && reportSection(a.type) === section);
  const ingredientRows = useMemo(
    () => (data ? data.products.filter(isIngredient)
      .sort((a: any, b: any) => (a.name || '').localeCompare(b.name || '')) : []),
    [data],
  );

  const exportExcel = () => {
    if (!data || !pl || !bs || !cf) return;
    const wb = XLSX.utils.book_new();
    const add = (name: string, rows: Array<Record<string, unknown>>) =>
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), name);
    add('Profit & Loss', [
      ...pl.revenueByCategory.map(r => ({ Line: `Revenue — ${r.category}`, Amount: r.amount })),
      { Line: 'Total Revenue', Amount: pl.totalRevenue },
      { Line: 'COGS', Amount: -pl.cogs },
      { Line: 'Gross Profit', Amount: pl.grossProfit },
      ...pl.expensesByCategory.map(r => ({ Line: `Expense — ${r.category}`, Amount: -r.amount })),
      { Line: 'Net Profit', Amount: pl.netProfit },
    ]);
    add('Balance Sheet', [
      ...bs.cashAndBank.map(r => ({ Line: r.name, Amount: r.balance })),
      { Line: 'Accounts Receivable', Amount: bs.accountsReceivable },
      { Line: 'Inventory - Ingredients', Amount: bs.inventoryIngredients },
      { Line: 'Inventory - Ready-made Products', Amount: bs.inventoryReadyMade },
      { Line: 'Total Inventory', Amount: bs.inventory },
      { Line: 'Total Assets', Amount: bs.totalAssets },
      { Line: 'Accounts Payable', Amount: bs.accountsPayable },
      { Line: 'Opening Balance Equity', Amount: bs.openingBalanceEquity },
      { Line: 'Retained Earnings', Amount: bs.retainedEarnings },
      { Line: 'Total Liabilities & Equity', Amount: bs.totalLiabilitiesAndEquity },
    ]);
    add('Cash Flow', [
      { Line: 'Receipts from customers', Amount: cf.receiptsFromCustomers },
      { Line: 'Credit payments received', Amount: cf.creditPaymentsReceived },
      { Line: 'Expenses paid', Amount: -cf.expensesPaid },
      { Line: 'Bill payments', Amount: -cf.billPayments },
      { Line: 'Inventory purchases paid', Amount: -cf.inventoryPurchasesPaid },
      { Line: 'Other payouts', Amount: -cf.otherPayouts },
      { Line: 'Opening balances in', Amount: cf.openingBalancesIn },
      { Line: 'Net change in cash & bank', Amount: cf.netChange },
      { Line: 'Opening cash & bank', Amount: cf.openingCash },
      { Line: 'Closing cash & bank', Amount: cf.closingCash },
    ]);
    add('Receivables', ar.map(r => ({ Customer: r.name, Phone: r.phone, Balance: r.balance, ...r.ageing })));
    add('Payables', ap.map(r => ({ Vendor: r.vendor, Bills: r.bills, OldestDue: r.oldestDue, Balance: r.balance, ...r.ageing })));
    add('Inventory', [
      ...ingredientRows.map((i: any) => ({
        Type: 'Ingredient', Item: i.name, Qty: Number(i.stockQuantity) || 0, Unit: i.unit,
        WeightedAvgCost: Number(i.costPrice) || 0, Value: ingredientValue(i),
      })),
      ...readyMadeRows.map((i: any) => {
        const s = purchasedStock(i);
        return {
          Type: 'Ready-made Product', Item: i.name, Qty: s.qty, Unit: i.unit || 'piece',
          WeightedAvgCost: s.wac, Value: purchasedValue(i),
        };
      }),
    ]);
    XLSX.writeFile(wb, `Dawat_Al_Haram_Reports_${range.start}_to_${range.end}.xlsx`);
  };

  if (loading && !data) return <LoadingSpinner />;

  const ageingTable = (
    rows: Array<{ name: string; sub: string; balance: number; ageing: Record<string, number> }>,
    nameLabel: string,
  ) => (
    <div className="overflow-x-auto">
      <table className="w-full text-left border-collapse min-w-[720px]">
        <thead>
          <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
            {[nameLabel, 'Current', '1-30 days', '31-60 days', '60+ days', 'Total'].map(h => (
              <th key={h} className="py-3 px-3 font-bold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map(r => (
            <tr key={r.name}>
              <td className="py-3 px-3">
                <span className="block text-sm font-bold text-slate-900">{r.name}</span>
                {r.sub && <span className="block text-xs text-slate-400">{r.sub}</span>}
              </td>
              {['Current', '1-30 days', '31-60 days', '60+ days'].map(bucket => (
                <td key={bucket} className="py-3 px-3 text-sm text-slate-600">
                  {r.ageing[bucket] ? formatCurrency(r.ageing[bucket]) : '-'}
                </td>
              ))}
              <td className="py-3 px-3 text-sm font-extrabold text-slate-900">{formatCurrency(r.balance)}</td>
            </tr>
          ))}
          {rows.length === 0 && (
            <tr><td colSpan={6} className="py-10 text-center text-slate-400 font-semibold">Nothing outstanding.</td></tr>
          )}
        </tbody>
        {rows.length > 0 && (
          <tfoot>
            <tr className="bg-violet-50/60">
              <td className="py-3 px-3 font-extrabold text-slate-900">Total</td>
              {['Current', '1-30 days', '31-60 days', '60+ days'].map(bucket => (
                <td key={bucket} className="py-3 px-3 font-bold text-slate-700">
                  {formatCurrency(rows.reduce((a, r) => a + (r.ageing[bucket] || 0), 0))}
                </td>
              ))}
              <td className="py-3 px-3 font-black text-violet-700">
                {formatCurrency(rows.reduce((a, r) => a + r.balance, 0))}
              </td>
            </tr>
          </tfoot>
        )}
      </table>
    </div>
  );

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 pl-14 md:pl-0">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <FileText size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Reports</h1>
            <p className="text-slate-500 text-sm">Accrual basis — P&amp;L, balance sheet, cash flow, receivables, payables, inventory</p>
          </div>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setReloadKey(k => k + 1)}
            className="flex items-center gap-2 px-4 py-2.5 bg-white border border-slate-200 text-slate-600 font-bold text-xs uppercase tracking-widest rounded-xl">
            <RefreshCw size={16} /> Refresh
          </button>
          <button type="button" onClick={exportExcel} disabled={!data}
            className="flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold text-xs uppercase tracking-widest rounded-xl disabled:opacity-50">
            <Download size={16} /> Export Excel
          </button>
        </div>
      </header>

      <div className="glass-card p-4 flex flex-col md:flex-row md:items-end gap-4">
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">From</label>
          <input type="date" value={range.start} onChange={e => setRange({ ...range, start: e.target.value })}
            className="block mt-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900" />
        </div>
        <div>
          <label className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">To / As Of</label>
          <input type="date" value={range.end} onChange={e => setRange({ ...range, end: e.target.value })}
            className="block mt-1 px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900" />
        </div>
        <p className="text-xs text-slate-400 md:pb-3">
          P&amp;L and cash flow use the date range. Balance sheet, receivables, payables and inventory are as of the To date.
        </p>
      </div>

      <div className="flex flex-wrap bg-slate-100 border border-slate-200 rounded-2xl p-1">
        {TABS.map(t => (
          <button key={t.key} type="button" onClick={() => setTab(t.key)}
            className={cn('flex-1 min-w-[130px] px-3 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl transition-all',
              tab === t.key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600')}>
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div role="alert" className="glass-card p-6 border-l-4 border-l-red-500">
          <p className="text-sm font-bold text-red-600">Reports could not be loaded completely.</p>
          <p className="text-xs text-slate-500 mt-1">{error} Tap Refresh to try again.</p>
        </div>
      )}

      {data && pl && bs && cf && tab === 'pl' && (
        <Section title={`Profit & Loss · ${range.start} to ${range.end}`}>
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">Income</p>
          {pl.revenueByCategory.map(r => <Row key={r.category} label={r.category} amount={r.amount} indent />)}
          <Row label="Total Income" amount={pl.totalRevenue} bold />
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Cost of Goods Sold</p>
          <Row label="COGS - Food (recipe / ready-made cost, weighted average)" amount={pl.cogs} indent negative />
          <Row label="Total Cost of Goods Sold" amount={pl.cogs} bold negative />
          <Row label="Gross Profit" amount={pl.grossProfit} bold />
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Expenses (bill/expense date)</p>
          {pl.expensesByCategory.length === 0 && <Row label="No expenses in range" amount={0} indent />}
          {pl.expensesByCategory.map(r => <Row key={r.category} label={r.category} amount={r.amount} indent negative />)}
          <Row label="Total Expenses" amount={pl.totalExpenses} bold negative />
          <div className="flex justify-between items-center py-4 bg-slate-50 rounded-xl px-4 mt-3">
            <span className="text-base font-extrabold text-slate-900">Net Income</span>
            <span className={cn('text-xl font-black', pl.netProfit >= 0 ? 'text-violet-600' : 'text-rose-600')}>
              {formatCurrency(pl.netProfit)}
            </span>
          </div>
          <p className="text-xs text-slate-400 mt-3">{pl.salesCount} sale(s) in range. Credit sales are included in revenue; unpaid amounts sit in Receivables.</p>
        </Section>
      )}

      {data && bs && tab === 'bs' && (
        <div className="space-y-6">
          <Section title={`Balance Sheet · as of ${range.end}`}>
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">Assets</p>
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">Current Assets</p>
            {bs.cashAndBank.map(r => <Row key={r.name} label={r.name} amount={r.balance} indent />)}
            <Row label="Total Cash & Bank" amount={bs.totalCashAndBank} bold />
            <Row label="Accounts Receivable (customer udhaar)" amount={bs.accountsReceivable} indent />
            <Row label="Inventory - Ingredients (weighted average)" amount={bs.inventoryIngredients} indent />
            {coa.accounts.filter(a => a.active && a.parentId === 'inventory-ingredients' && (coaBalances[a.id] || 0) !== 0)
              .map(a => <Row key={a.id} label={`    ${a.name}`} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Inventory - Ready-made Products (weighted average)" amount={bs.inventoryReadyMade} indent />
            {coa.accounts.filter(a => a.active && a.parentId === 'inventory-ready-made' && (coaBalances[a.id] || 0) !== 0)
              .map(a => <Row key={a.id} label={`    ${a.name}`} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Total Inventory" amount={bs.inventory} bold />
            {customBsAccounts('Current Assets').map(a =>
              <Row key={a.id} label={a.name} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Total Current Assets" amount={bs.totalAssets} bold />
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Fixed Assets</p>
            {customBsAccounts('Fixed Assets').length === 0
              ? <Row label="No fixed asset accounts" amount={0} indent />
              : customBsAccounts('Fixed Assets').map(a =>
                <Row key={a.id} label={a.name} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Total Assets" amount={bs.totalAssets} bold />
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Liabilities</p>
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">Current Liabilities</p>
            <Row label="Accounts Payable (open bills)" amount={bs.accountsPayable} indent />
            {customBsAccounts('Current Liabilities').map(a =>
              <Row key={a.id} label={a.name} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Total Current Liabilities" amount={bs.totalLiabilities} bold />
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Long-term Liabilities</p>
            {customBsAccounts('Long-term Liabilities').length === 0
              ? <Row label="No long-term liability accounts" amount={0} indent />
              : customBsAccounts('Long-term Liabilities').map(a =>
                <Row key={a.id} label={a.name} amount={coaBalances[a.id] || 0} indent />)}
            <Row label="Total Liabilities" amount={bs.totalLiabilities} bold />
            <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Equity</p>
            <Row label="Owner Capital" amount={coaBalances['owner-capital'] || 0} indent />
            <Row label="Opening Balance Equity (balancing figure)" amount={bs.openingBalanceEquity} indent />
            <Row label="Retained Earnings (cumulative net profit)" amount={bs.retainedEarnings} indent />
            <Row label="Total Equity" amount={bs.totalEquity} bold />
            <Row label="Total Liabilities & Equity" amount={bs.totalLiabilitiesAndEquity} bold />
            <div className={cn('flex justify-between items-center py-4 rounded-xl px-4 mt-3',
              bs.difference === 0 ? 'bg-emerald-50' : 'bg-rose-50')}>
              <span className="text-base font-extrabold text-slate-900">Difference (Assets − Liabilities − Equity)</span>
              <span className={cn('text-xl font-black', bs.difference === 0 ? 'text-emerald-600' : 'text-rose-600')}>
                {formatCurrency(bs.difference)}
              </span>
            </div>
          </Section>
          <p className="text-xs text-slate-400">
            Opening Balance Equity is the transparent balancing figure (opening cash/bank, stock and capital
            brought in before these records). Receivables and inventory are current balances; cash/bank and
            payables are computed as of the selected date.
          </p>
        </div>
      )}

      {data && cf && tab === 'cf' && (
        <Section title={`Cash Flow (direct method) · ${range.start} to ${range.end}`}>
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mb-1">Operating Activities</p>
          <Row label="Receipts from customers (cash/online sales)" amount={cf.receiptsFromCustomers} indent />
          <Row label="Credit payments received (udhaar)" amount={cf.creditPaymentsReceived} indent />
          <Row label="Expenses paid" amount={cf.expensesPaid} indent negative />
          <Row label="Bill payments" amount={cf.billPayments} indent negative />
          <Row label="Inventory purchases paid (ingredients + ready-made)" amount={cf.inventoryPurchasesPaid} indent negative />
          <Row label="Other payouts" amount={cf.otherPayouts} indent negative />
          {cf.reversalsNet !== 0 && <Row label="Reversals / adjustments (net)" amount={cf.reversalsNet} indent />}
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Investing Activities</p>
          <Row label="Fixed asset purchases / sales" amount={0} indent />
          <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-5 mb-1">Financing Activities</p>
          <Row label="Opening balances / capital in" amount={cf.openingBalancesIn} indent />
          <Row label="Net Change in Cash & Bank" amount={cf.netChange} bold />
          <Row label="Opening Cash & Bank" amount={cf.openingCash} />
          <div className="flex justify-between items-center py-4 bg-slate-50 rounded-xl px-4 mt-3">
            <span className="text-base font-extrabold text-slate-900">Closing Cash & Bank</span>
            <span className="text-xl font-black text-violet-600">{formatCurrency(cf.closingCash)}</span>
          </div>
          <p className="text-xs text-slate-400 mt-3">
            From the finance ledger. Inventory purchases recorded as an unpaid Bill do not appear here until paid;
            transfers between your own accounts net to zero and are excluded.
          </p>
        </Section>
      )}

      {data && bs && tab === 'ar' && (
        <Section title="Accounts Receivable — customer balances & ageing">
          {ageingTable(ar.map(r => ({ name: r.name, sub: r.phone, balance: r.balance, ageing: r.ageing })), 'Customer')}
          <p className="text-xs text-slate-400 mt-3">
            Total {formatCurrency(ar.reduce((a, r) => a + r.balance, 0))} ties to Balance Sheet Accounts
            Receivable {formatCurrency(bs.accountsReceivable)}. Ageing allocates payments oldest-first (FIFO).
          </p>
        </Section>
      )}

      {data && bs && tab === 'ap' && (
        <Section title="Accounts Payable — vendor balances & ageing">
          {ageingTable(ap.map(r => ({
            name: r.vendor, sub: `${r.bills} open bill(s) · oldest due ${r.oldestDue || '-'}`,
            balance: r.balance, ageing: r.ageing,
          })), 'Vendor')}
          <p className="text-xs text-slate-400 mt-3">
            Total {formatCurrency(ap.reduce((a, r) => a + r.balance, 0))} ties to Balance Sheet Accounts
            Payable {formatCurrency(bs.accountsPayable)} (as of today; balance sheet uses the selected date).
          </p>
        </Section>
      )}

      {data && bs && tab === 'inventory' && (
        <Section title="Inventory Valuation — at weighted average cost">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[560px]">
              <thead>
                <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                  {['Ingredient', 'Qty In Hand', 'Weighted Avg Cost', 'Value'].map(h => (
                    <th key={h} className="py-3 px-3 font-bold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ingredientRows.map((i: any) => (
                  <tr key={i.id}>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{i.name}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{Number(i.stockQuantity) || 0} {i.unit || ''}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{formatCurrency(Number(i.costPrice) || 0)} / {i.unit || 'unit'}</td>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{formatCurrency(ingredientValue(i))}</td>
                  </tr>
                ))}
                {ingredientRows.length === 0 && (
                  <tr><td colSpan={4} className="py-10 text-center text-slate-400 font-semibold">
                    No ingredients yet. Add them in Recipes → Ingredients &amp; Purchases.
                  </td></tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50">
                  <td className="py-3 px-3 font-extrabold text-slate-900" colSpan={3}>Subtotal — Ingredients</td>
                  <td className="py-3 px-3 font-black text-slate-900">{formatCurrency(bs.inventoryIngredients)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          <h4 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider mt-8 mb-3">
            Ready-made Products — purchased items at weighted average cost
          </h4>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[560px]">
              <thead>
                <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                  {['Product', 'Qty In Hand', 'Weighted Avg Cost', 'Value'].map(h => (
                    <th key={h} className="py-3 px-3 font-bold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {readyMadeRows.map((i: any) => {
                  const s = purchasedStock(i);
                  return (
                    <tr key={i.id}>
                      <td className="py-3 px-3 text-sm font-bold text-slate-900">{i.name}
                        {!s.initialized && <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-700">Opening stock not set</span>}
                      </td>
                      <td className="py-3 px-3 text-sm text-slate-600">{s.qty} {i.unit || 'piece'}</td>
                      <td className="py-3 px-3 text-sm text-slate-600">{formatCurrency(s.wac)} / {i.unit || 'piece'}</td>
                      <td className="py-3 px-3 text-sm font-bold text-slate-900">{formatCurrency(purchasedValue(i))}</td>
                    </tr>
                  );
                })}
                {readyMadeRows.length === 0 && (
                  <tr><td colSpan={4} className="py-10 text-center text-slate-400 font-semibold">
                    No ready-made products. Naan/Roti appear here once the menu is loaded.
                  </td></tr>
                )}
              </tbody>
              <tfoot>
                <tr className="bg-slate-50">
                  <td className="py-3 px-3 font-extrabold text-slate-900" colSpan={3}>Subtotal — Ready-made Products</td>
                  <td className="py-3 px-3 font-black text-slate-900">{formatCurrency(bs.inventoryReadyMade)}</td>
                </tr>
                <tr className="bg-violet-50/60">
                  <td className="py-3 px-3 font-extrabold text-slate-900" colSpan={3}>Total Inventory (Balance Sheet)</td>
                  <td className="py-3 px-3 font-black text-violet-700">{formatCurrency(bs.inventory)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Section>
      )}
    </div>
  );
};

export default Reports;

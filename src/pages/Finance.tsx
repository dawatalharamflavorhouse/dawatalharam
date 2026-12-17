import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Landmark, TrendingUp, Scale } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  Area, AreaChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import { expenseCategoryBreakdown } from '../lib/bills';
import { saleCogs } from '../lib/accounting';
import { computeFinanceForecast, isFixedCostCategory } from '../lib/financeForecast';
import LoadingSpinner from '../components/ui/LoadingSpinner';

// Finance & Forecasting (vape-shop Finance tab, restaurant accrual data):
// Revenue Forecasting (avg daily, projections, growth scenarios, actual vs
// forecast chart) and Breakeven Analysis (breakeven revenue/units, margin of
// safety, fixed vs variable cost structure, profitability margins).

const inputCls = 'px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';
const iso = (d: Date) => d.toISOString().slice(0, 10);

const Card: React.FC<{ title: string; value: string; sub?: string }> = ({ title, value, sub }) => (
  <div className="glass-card p-5">
    <p className={labelCls}>{title}</p>
    <p className="text-3xl font-bold text-slate-900">{value}</p>
    {sub && <p className="text-xs text-slate-400 mt-1">{sub}</p>}
  </div>
);

const Bar: React.FC<{ label: string; pct: number; value: string; tone: string }> = ({
  label, pct, value, tone,
}) => (
  <div>
    <div className="flex justify-between text-sm font-semibold text-slate-700">
      <span>{label}</span><span>{value}</span>
    </div>
    <div className="h-3 bg-slate-100 rounded-full overflow-hidden mt-1">
      <div className={cn('h-full rounded-full', tone)}
        style={{ width: `${Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))}%` }} />
    </div>
  </div>
);

const Finance: React.FC = () => {
  const { shopId } = useAuth();
  const [tab, setTab] = useState<'forecast' | 'breakeven'>('forecast');
  const [from, setFrom] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() - 29); return iso(d);
  });
  const [to, setTo] = useState(() => iso(new Date()));
  const [applied, setApplied] = useState({ from, to });
  const [loading, setLoading] = useState(true);
  const [sales, setSales] = useState<any[]>([]);
  const [expenses, setExpenses] = useState<any[]>([]);

  const load = useCallback(async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const startIso = new Date(`${applied.from}T00:00:00`).toISOString();
      const endIso = new Date(`${applied.to}T23:59:59`).toISOString();
      const [salesRes, expRes] = await Promise.all([
        supabase.from('sales').select('id, saleDate, totalAmount, totalCOGS, items')
          .eq('shopId', shopId).gte('saleDate', startIso).lte('saleDate', endIso),
        supabase.from('expenses').select('id, expenseDate, amount, category, description')
          .eq('shopId', shopId).gte('expenseDate', startIso).lte('expenseDate', endIso),
      ]);
      if (salesRes.error) throw new Error(salesRes.error.message);
      if (expRes.error) throw new Error(expRes.error.message);
      setSales(salesRes.data || []);
      setExpenses(expRes.data || []);
    } catch (e: any) {
      toast.error(friendlyError(e, 'Finance data could not be loaded.'));
    } finally { setLoading(false); }
  }, [shopId, applied]);

  useEffect(() => { void load(); }, [load]);

  const days = Math.max(1, Math.round(
    (new Date(`${applied.to}T00:00:00`).getTime()
      - new Date(`${applied.from}T00:00:00`).getTime()) / 86400000) + 1);

  const forecast = useMemo(() => {
    const revenue = sales.reduce((a, s) => a + (Number(s.totalAmount) || 0), 0);
    const cogs = sales.reduce((a, s) => a + saleCogs(s), 0);
    let fixedCosts = 0; let otherCosts = 0;
    for (const expense of expenses) {
      for (const line of expenseCategoryBreakdown(expense)) {
        if (isFixedCostCategory(line.category)) fixedCosts += line.amount;
        else otherCosts += line.amount;
      }
    }
    return computeFinanceForecast({
      revenue, cogs, fixedCosts, otherCosts, orders: sales.length, days,
    });
  }, [sales, expenses, days]);

  const chartData = useMemo(() => {
    const byDay = new Map<string, number>();
    for (const sale of sales) {
      const day = String(sale.saleDate || '').slice(0, 10);
      if (day) byDay.set(day, (byDay.get(day) || 0) + (Number(sale.totalAmount) || 0));
    }
    const rows: Array<{ date: string; actual: number | null; forecast: number }> = [];
    const start = new Date(`${applied.from}T00:00:00Z`);
    for (let i = 0; i < days; i += 1) {
      const d = new Date(start.getTime() + i * 86400000);
      const key = iso(d);
      rows.push({ date: key.slice(5), actual: byDay.get(key) || 0, forecast: forecast.avgDailyRevenue });
    }
    // Next 14 days forecast at moderate (+10%) growth.
    for (let i = 1; i <= 14; i += 1) {
      const d = new Date(new Date(`${applied.to}T00:00:00Z`).getTime() + i * 86400000);
      rows.push({
        date: iso(d).slice(5), actual: null,
        forecast: Math.round(forecast.avgDailyRevenue * 1.10),
      });
    }
    return rows;
  }, [sales, applied, days, forecast.avgDailyRevenue]);

  if (loading && sales.length === 0 && expenses.length === 0) return <LoadingSpinner />;

  const costTotal = forecast.fixedMonthly + forecast.variableMonthly;
  const fixedShare = costTotal > 0 ? (forecast.fixedMonthly / costTotal) * 100 : 0;

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <Landmark size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Finance &amp; Forecasting</h1>
            <p className="text-slate-500 text-sm">
              Revenue projections and breakeven from real sales, COGS and expenses (accrual).
            </p>
          </div>
        </div>
        <div className="ml-auto flex flex-wrap items-end gap-3">
          <div>
            <label className={labelCls}>From</label>
            <input type="date" className={inputCls} value={from} onChange={e => setFrom(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>To</label>
            <input type="date" className={inputCls} value={to} onChange={e => setTo(e.target.value)} />
          </div>
          <button type="button"
            onClick={() => {
              if (from > to) { toast.error('From date must be before To date.'); return; }
              setApplied({ from, to });
            }}
            className="px-6 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm">
            Apply
          </button>
        </div>
      </header>

      <div className="flex bg-slate-100 border border-slate-200 rounded-2xl p-1 w-fit">
        {([['forecast', 'Revenue Forecasting', TrendingUp], ['breakeven', 'Breakeven Analysis', Scale]] as const)
          .map(([key, label, Icon]) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              className={cn('flex items-center gap-2 px-6 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl transition-all',
                tab === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600')}>
              <Icon size={15} /> {label}
            </button>
          ))}
      </div>

      {tab === 'forecast' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card title="Avg Daily Revenue" value={formatCurrency(forecast.avgDailyRevenue)}
              sub={`${days} day(s) · ${sales.length} order(s)`} />
            <Card title="Monthly Projection" value={formatCurrency(forecast.monthlyProjection)} />
            <Card title="Quarterly Projection" value={formatCurrency(forecast.quarterlyProjection)} />
            <Card title="Yearly Projection" value={formatCurrency(forecast.yearlyProjection)} />
          </div>

          <section className="glass-card p-5">
            <h2 className="font-bold text-slate-900 mb-4">Growth Scenarios</h2>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {forecast.scenarios.map(s => (
                <div key={s.name} className="border border-amber-200 bg-amber-50/60 rounded-2xl p-4">
                  <p className="font-bold text-slate-900">{s.name} <span className="text-amber-700">+{Math.round(s.growth * 100)}%</span></p>
                  <p className="text-sm text-slate-600 mt-2">Monthly <b className="text-slate-900">{formatCurrency(s.monthly)}</b></p>
                  <p className="text-sm text-slate-600">Yearly <b className="text-slate-900">{formatCurrency(s.yearly)}</b></p>
                </div>
              ))}
            </div>
          </section>

          <section className="glass-card p-5">
            <h2 className="font-bold text-slate-900 mb-4">Revenue Trend &amp; Forecast</h2>
            <div className="h-[340px]">
              <ResponsiveContainer width="100%" height="100%" minHeight={0} minWidth={0}>
                <AreaChart data={chartData}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f3efe4" vertical={false} />
                  <XAxis dataKey="date" stroke="#a89a7c" fontSize={10} tickLine={false} axisLine={false} />
                  <YAxis stroke="#a89a7c" fontSize={10} tickLine={false} axisLine={false}
                    tickFormatter={(v: number) => `${v / 1000}k`} />
                  <Tooltip formatter={(v: any) => formatCurrency(Number(v) || 0)} />
                  <Legend />
                  <Area type="monotone" dataKey="actual" name="Actual" stroke="#8f6f1f"
                    strokeWidth={3} fill="#8f6f1f" fillOpacity={0.12} connectNulls={false} />
                  <Area type="monotone" dataKey="forecast" name="Forecast" stroke="#b84e30"
                    strokeWidth={2} strokeDasharray="6 4" fill="none" />
                </AreaChart>
              </ResponsiveContainer>
            </div>
            <p className="text-xs text-slate-400 mt-2">
              Forecast line = average daily revenue; next 14 days at Moderate +10% growth.
            </p>
          </section>
        </div>
      ) : (
        <div className="space-y-6">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
            <Card title="Breakeven Revenue (Monthly)"
              value={formatCurrency(forecast.breakevenRevenueMonthly)}
              sub="Fixed costs ÷ contribution margin" />
            <Card title="Current Revenue (Monthly)"
              value={formatCurrency(forecast.currentMonthlyRevenue)}
              sub="Projected from selected range" />
            <Card title="Margin of Safety"
              value={`${forecast.marginOfSafetyPct}%`}
              sub={forecast.marginOfSafetyPct >= 0 ? 'Above breakeven' : 'Below breakeven'} />
            <Card title="Breakeven Units"
              value={String(forecast.breakevenUnits)}
              sub={`orders/month at avg ${formatCurrency(forecast.avgOrderValue)}`} />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="glass-card p-5 space-y-4">
              <h2 className="font-bold text-slate-900">Cost Structure (Monthly)</h2>
              <Bar label="Fixed costs (rent, salaries, utilities, operating)"
                pct={fixedShare} value={formatCurrency(forecast.fixedMonthly)} tone="bg-amber-500" />
              <Bar label="Variable costs (COGS)"
                pct={costTotal > 0 ? (forecast.variableMonthly / costTotal) * 100 : 0}
                value={formatCurrency(forecast.variableMonthly)} tone="bg-rose-400" />
              <div className="flex justify-between border-t border-slate-100 pt-3 font-bold text-slate-900">
                <span>Total monthly costs</span>
                <span>{formatCurrency(forecast.totalMonthlyCosts)}</span>
              </div>
            </section>
            <section className="glass-card p-5 space-y-4">
              <h2 className="font-bold text-slate-900">Profitability</h2>
              <Bar label="Gross margin" pct={forecast.grossMarginPct}
                value={`${forecast.grossMarginPct}%`} tone="bg-emerald-500" />
              <Bar label="Contribution margin" pct={forecast.contributionMarginPct}
                value={`${forecast.contributionMarginPct}%`} tone="bg-teal-500" />
              <Bar label="Net margin" pct={forecast.netMarginPct}
                value={`${forecast.netMarginPct}%`}
                tone={forecast.netMarginPct >= 0 ? 'bg-amber-500' : 'bg-rose-500'} />
              <p className="text-xs text-slate-400">
                Margins from selected range: revenue less recipe COGS and accrual expenses.
              </p>
            </section>
          </div>
        </div>
      )}
    </div>
  );
};

export default Finance;

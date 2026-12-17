import React from 'react';
import {
  Package,
  ShoppingCart,
  DollarSign,
  TrendingUp,
  Activity,
  Clock,
  Database,
  RefreshCw,
  Banknote,
  TrendingDown,
  AlertTriangle,
  FileDown,
  Calendar,
  Landmark,
  ArrowRight,
  Building2,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../lib/db';
import {
  FINANCE_ACCOUNT_TYPE_LABELS,
  isOverdrawn,
  summarizeVisibleFinanceView,
  type FinanceAccountType,
} from '../lib/financeAccounts';
import { useShopPermissions } from '../lib/permissions';
import { getSalesCogs, getSaleItemCogs } from '../lib/finance';
import { seedSampleData } from '../lib/seedData';
import toast from 'react-hot-toast';
import { useData } from '../contexts/DataContext';

import { formatCurrency, cn } from '../lib/utils';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Cell,
  AreaChart,
  Area,
  ScatterChart,
  Scatter,
  ZAxis
} from 'recharts';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
// useDocument kept for future single-doc needs
import { toDisplayDate } from '../lib/dates';
import { parseBottleSizeMl } from '../lib/bottles';
import { expenseCategoryBreakdown, toBill } from '../lib/bills';
import { accrualSignedAmount, parseAccrual } from '../lib/accrual';
import { ingredientValue, isIngredient, purchasedValue } from '../lib/recipes';
import { readyMadeProducts } from '../lib/accounting';
import { pctChange } from '../lib/financeForecast';

// Use aggregations for historical trends
import { useDashboardAggregations, useDateRangeRows, DateRangeQuery } from '../hooks/useDashboardAggregations';

// Every row of the selected range is read page by page (the shop has more than 1000 sales).
// saleDate is set on every sale; saleDateClient is Firestore JSON on old rows.
const PERIOD_SALES: DateRangeQuery = { table: 'sales', dateColumn: 'saleDate' };
const PERIOD_EXPENSES: DateRangeQuery = { table: 'expenses', dateColumn: 'expenseDate' };
// Recovered credit: what customers paid back on their udhaar in the period.
const PERIOD_RECOVERED_CREDIT: DateRangeQuery = {
  table: 'credits', dateColumn: 'createdAt', columns: 'id, amount, createdAt, creditType, transactionType',
  eq: { creditType: 'customer', transactionType: 'taken' },
};

const todayStart = new Date();
todayStart.setHours(0, 0, 0, 0);

// Calculate business day (3 AM offset for late night shops)
const getBusinessDay = (date: Date) => {
  const d = new Date(date);
  if (d.getHours() < 3) d.setDate(d.getDate() - 1);
  d.setHours(0, 0, 0, 0);
  return d;
};

const Dashboard: React.FC = () => {
  const { shopId } = useAuth();
  const { isAdmin } = useShopPermissions();

  // Products from global memory cache (0 reads)
  const { products, productsLoading } = useData();

  const financeAccountsRaw = useLiveQuery(() => db.financeAccounts.toArray(), []);
  const allExpensesRaw = useLiveQuery(
    () => (shopId ? db.expenses.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const customersRaw = useLiveQuery(
    () => (shopId ? db.customers.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const financeTransactionsRaw = useLiveQuery(() => db.financeTransactions.toArray(), []);
  const linkedSummariesRaw = useLiveQuery(() => db.linkedShopSummaries.toArray(), []);
  const queueOpsRaw = useLiveQuery(() => db.syncQueue.toArray(), []);

  const {
    linkedSummaries,
    shopLabelById,
    combinedTotals,
    mismatches: financeMismatches,
    ownCashAccount,
    ownPrimaryAccount,
    accessibleBanks,
  } = React.useMemo(
    () =>
      summarizeVisibleFinanceView({
        accounts: financeAccountsRaw || [],
        transactions: financeTransactionsRaw || [],
        linkedSummaries: linkedSummariesRaw || [],
        queueOps: queueOpsRaw || [],
        shopId: shopId || '',
        isAdmin,
      }),
    [financeAccountsRaw, financeTransactionsRaw, linkedSummariesRaw, queueOpsRaw, shopId, isAdmin],
  );

  const [seeding, setSeeding] = React.useState(false);
  const [activePeriod, setActivePeriod] = React.useState<'daily' | 'yesterday' | 'weekly' | 'monthly' | 'custom'>('daily');
  const [startDateStr, setStartDateStr] = React.useState('');
  const [endDateStr, setEndDateStr] = React.useState('');

  const { currentBusinessDay, currentDay } = React.useMemo(() => {
    const bDay = getBusinessDay(new Date());
    return { currentBusinessDay: bDay, currentDay: bDay.getDay() || 7 };
  }, []);

  const thisWeekBusiness = React.useMemo(() => {
    const d = new Date(currentBusinessDay);
    d.setDate(d.getDate() - currentDay + 1);
    return d;
  }, [currentBusinessDay, currentDay]);

  const thisMonthBusiness = React.useMemo(() => {
    const d = new Date(currentBusinessDay);
    d.setDate(1);
    return d;
  }, [currentBusinessDay]);

  const targetStartDate = React.useMemo(() => {
    if (activePeriod === 'yesterday') {
      const d = new Date(currentBusinessDay); d.setDate(d.getDate() - 1); return d;
    }
    if (activePeriod === 'daily') return new Date(currentBusinessDay);
    if (activePeriod === 'weekly') return new Date(thisWeekBusiness);
    if (activePeriod === 'monthly') return new Date(thisMonthBusiness);
    if (startDateStr) return new Date(startDateStr);
    return new Date(currentBusinessDay);
  }, [activePeriod, currentBusinessDay, thisWeekBusiness, thisMonthBusiness, startDateStr]);

  const targetEndDate = React.useMemo(() => {
    if (activePeriod === 'yesterday') {
      const d = new Date(currentBusinessDay); d.setDate(d.getDate() - 1); return d;
    }
    if (activePeriod !== 'custom') return new Date(currentBusinessDay);
    if (endDateStr) return new Date(endDateStr);
    return new Date(currentBusinessDay);
  }, [activePeriod, currentBusinessDay, endDateStr]);

  targetStartDate.setHours(0, 0, 0, 0);
  targetEndDate.setHours(23, 59, 59, 999);

  // 1. Aggregations for historical charts/KPIs (Costs ~32 reads total!)
  const { 
    weeklyRevenue, 
    weeklyProfit, 
    monthlyRevenue, 
    monthlyProfit,
    weeklyExpenses,
    monthlyExpenses,
    trendData, 
    loading: aggsLoading,
    error: aggsError,
    refetch: refetchAggs
  } = useDashboardAggregations(shopId, currentBusinessDay, thisWeekBusiness, thisMonthBusiness);

  // 2. Raw documents for detailed breakdown of the SELECTED date range (Default: Today only)
  const { rows: periodSales, loading: tSalesLoading, error: tSalesError, refetch: refetchTSales } = useDateRangeRows<any>(shopId, PERIOD_SALES, targetStartDate, targetEndDate);
  const { rows: periodExpense, loading: tExpensesLoading, error: tExpensesError, refetch: refetchTExpenses } = useDateRangeRows<any>(shopId, PERIOD_EXPENSES, targetStartDate, targetEndDate);
  const { rows: periodCredits, loading: tCreditsLoading, error: tCreditsError, refetch: refetchTCredits } = useDateRangeRows<any>(shopId, PERIOD_RECOVERED_CREDIT, targetStartDate, targetEndDate);

  // Previous period (same length, immediately before) for KPI % change,
  // and last-30-days rows for the Revenue Trend (Sales vs Expenses vs Profit).
  const prevRange = React.useMemo(() => {
    const lengthMs = Math.max(86400000,
      targetEndDate.getTime() - targetStartDate.getTime() + 1);
    const prevEnd = new Date(targetStartDate.getTime() - 1);
    const prevStart = new Date(prevEnd.getTime() - lengthMs + 1);
    return { prevStart, prevEnd };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activePeriod, startDateStr, endDateStr]);
  const { rows: prevSales } = useDateRangeRows<any>(
    shopId, PERIOD_SALES, prevRange.prevStart, prevRange.prevEnd);
  const { rows: prevExpenses } = useDateRangeRows<any>(
    shopId, PERIOD_EXPENSES, prevRange.prevStart, prevRange.prevEnd);
  const last30Range = React.useMemo(() => {
    const end = new Date(currentBusinessDay); end.setHours(23, 59, 59, 999);
    const start = new Date(currentBusinessDay); start.setDate(start.getDate() - 29);
    start.setHours(0, 0, 0, 0);
    return { start, end };
  }, [currentBusinessDay]);
  const { rows: last30Sales } = useDateRangeRows<any>(
    shopId, PERIOD_SALES, last30Range.start, last30Range.end);
  const { rows: last30Expenses } = useDateRangeRows<any>(
    shopId, PERIOD_EXPENSES, last30Range.start, last30Range.end);

  const salesLoading = aggsLoading || tSalesLoading;
  const expensesLoading = tExpensesLoading;
  const creditsLoading = tCreditsLoading;
  const loadErrors = [aggsError, tSalesError, tExpensesError, tCreditsError].filter((e): e is Error => !!e);

  const handleRefreshAll = React.useCallback(() => {
    refetchAggs();
    refetchTSales(); refetchTExpenses(); refetchTCredits();
  }, [refetchAggs, refetchTSales, refetchTExpenses, refetchTCredits]);

  const handleSeedData = async () => {
    if (seeding) return;
    // Guard: don't call seed if shopId hasn't resolved yet
    if (!shopId) {
      toast.error('Shop ID not ready yet. Please wait a moment and try again.');
      return;
    }
    setSeeding(true);
    const toastId = toast.loading('Seeding sample data...');
    try {
      await seedSampleData(shopId);
      toast.success('Shop seeded with sample data!', { id: toastId });
    } catch (error: any) {
      console.error('Seed error:', error);
      toast.error(error?.message || 'Failed to seed data', { id: toastId });
    } finally {
      setSeeding(false);
      handleRefreshAll();
    }
  };

  // Today's Date String
  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  if (productsLoading || salesLoading || expensesLoading || creditsLoading) {
    return <LoadingSpinner />;
  }

  const isCustomDate = startDateStr || endDateStr;
  const cardPrefix = isCustomDate ? "SELECTED" : "TODAY'S";

  // Helper to safely extract split amounts
  const getSplit = (s: any) => {
    if (!s.splitAmounts) return { cash: 0, online: 0, credit: 0 };
    if (typeof s.splitAmounts === 'string') {
      try { return JSON.parse(s.splitAmounts); } catch { return { cash: 0, online: 0, credit: 0 }; }
    }
    return s.splitAmounts;
  };

  // Sales filtering by business day
  const periodRevenue = periodSales.reduce((acc, s) => acc + (Number(s.totalAmount) || 0), 0);
  
  let periodProfit = periodSales.reduce((acc, s) => acc + (Number(s.totalProfit) || 0), 0);
  if (periodProfit === 0 && periodRevenue > 0) {
    // Fallback for older sales that might not have totalProfit saved
    periodProfit = periodRevenue - getSalesCogs(periodSales, products);
  }

  const periodCash = periodSales.filter(s => s.paymentMethod === 'cash').reduce((acc, s) => acc + (Number(s.totalAmount) || 0), 0) + 
                     periodSales.filter(s => s.paymentMethod === 'split').reduce((acc, s) => acc + (Number(getSplit(s).cash) || 0), 0);
  const periodOnline = periodSales.filter(s => s.paymentMethod === 'online').reduce((acc, s) => acc + (Number(s.totalAmount) || 0), 0) + 
                       periodSales.filter(s => s.paymentMethod === 'split').reduce((acc, s) => acc + (Number(getSplit(s).online) || 0), 0);
                       
  const periodCredit = periodSales.filter(s => s.paymentMethod === 'credit').reduce((acc, s) => acc + (Number(s.totalAmount) || 0), 0) + 
                       periodSales.filter(s => s.paymentMethod === 'split').reduce((acc, s) => acc + (Number(getSplit(s).credit) || 0), 0);
  
  const periodRecoveredCredit = periodCredits
    .filter(c => c.creditType === 'customer' && c.transactionType === 'taken')
    .reduce((acc, c) => acc + (Number(c.amount) || 0), 0);

  // Accrual expenses: Category lines on bill/expense/accrual date; inventory
  // item lines capitalise (not expense), accrual reversals negate.
  const periodExpenseTotal = periodExpense.reduce(
    (acc, e) => acc + expenseCategoryBreakdown(e).reduce((a, l) => a + l.amount, 0), 0);

  // Restaurant accounts strip: payables, accruals, receivables, inventory.
  const billsPayableTotal = (allExpensesRaw || []).reduce((acc, e) => {
    const bill = toBill(e);
    return acc + (bill ? Math.max(0, bill.balance) : 0);
  }, 0);
  const openBillsCount = (allExpensesRaw || []).filter(e => {
    const bill = toBill(e);
    return !!bill && bill.balance > 0;
  }).length;
  const accruedExpensesTotal = (allExpensesRaw || []).reduce(
    (acc, e) => acc + (parseAccrual(e.description) ? accrualSignedAmount(e) : 0), 0);
  const receivablesTotal = (customersRaw || []).reduce(
    (acc, c: any) => acc + Math.max(0, Number(c.creditBalance) || 0), 0);
  const inventoryValueTotal = products.filter(isIngredient)
    .reduce((acc, prod) => acc + ingredientValue(prod), 0)
    + readyMadeProducts(products).reduce((acc, prod) => acc + purchasedValue(prod), 0);

  // Sales Trend Data (Last 30 business days) is now provided by useDashboardAggregations
  const salesTrendData = trendData;

  // KPI vs previous period + insights (vape dashboard structure).
  const prevRevenue = prevSales.reduce((acc, x) => acc + (Number(x.totalAmount) || 0), 0);
  let prevProfit = prevSales.reduce((acc, x) => acc + (Number(x.totalProfit) || 0), 0);
  if (prevProfit === 0 && prevRevenue > 0) prevProfit = prevRevenue - getSalesCogs(prevSales, products);
  const prevExpenseTotal = prevExpenses.reduce(
    (acc, e) => acc + expenseCategoryBreakdown(e).reduce((a, l) => a + l.amount, 0), 0);
  const pctLabel = (cur: number, prev: number) => {
    const pct = pctChange(cur, prev);
    return pct === null ? 'new vs prev period' : `${pct >= 0 ? '+' : ''}${pct}% vs prev period`;
  };
  const avgOrderValue = periodSales.length ? periodRevenue / periodSales.length : 0;
  const profitMarginPct = periodRevenue > 0
    ? Math.round(((periodProfit - periodExpenseTotal) / periodRevenue) * 1000) / 10 : 0;
  const topPerformer = (() => {
    const byActor = new Map<string, number>();
    for (const sale of periodSales) {
      const name = String(sale.actorName || '').trim();
      if (name) byActor.set(name, (byActor.get(name) || 0) + (Number(sale.totalAmount) || 0));
    }
    const top = [...byActor.entries()].sort((a, b) => b[1] - a[1])[0];
    return top ? { name: top[0], amount: top[1] } : null;
  })();
  const topDish = (() => {
    const byDish = new Map<string, { units: number; revenue: number }>();
    for (const sale of periodSales) {
      for (const item of Array.isArray(sale.items) ? sale.items : []) {
        const name = String(item.productName || item.dishName || item.name || 'Item')
          .replace(/\s+—\s+.*$/, '');
        const cur = byDish.get(name) || { units: 0, revenue: 0 };
        cur.units += Number(item.quantity) || 0;
        cur.revenue += item.totalPrice != null
          ? Number(item.totalPrice) || 0
          : (Number(item.unitPrice) || 0) * (Number(item.quantity) || 0);
        byDish.set(name, cur);
      }
    }
    const top = [...byDish.entries()].sort((a, b) => b[1].units - a[1].units)[0];
    return top ? { name: top[0], ...top[1] } : null;
  })();
  const inventoryItemCount = products.filter(isIngredient).length
    + readyMadeProducts(products).length;
  const inventoryUnits = products.filter(isIngredient)
    .reduce((acc, prod) => acc + (Number(prod.stockQuantity) || 0), 0);
  const ordersToday = periodSales.length;
  const newCustomers = (customersRaw || []).filter((c: any) => {
    const created = c.createdAt ? new Date(c.createdAt).getTime() : 0;
    return created >= targetStartDate.getTime() && created <= targetEndDate.getTime();
  }).length;
  const trendChartData = (() => {
    const byDay = new Map<string, { date: string; sales: number; expenses: number; profit: number }>();
    for (let i = 0; i < 30; i += 1) {
      const d = new Date(last30Range.start.getTime() + i * 86400000);
      const key = d.toISOString().slice(0, 10);
      byDay.set(key, { date: key.slice(5), sales: 0, expenses: 0, profit: 0 });
    }
    for (const sale of last30Sales) {
      const key = String(sale.saleDate || '').slice(0, 10);
      const row = byDay.get(key);
      if (row) {
        row.sales += Number(sale.totalAmount) || 0;
        row.profit += Number(sale.totalProfit) || 0;
      }
    }
    for (const expense of last30Expenses) {
      const key = String(expense.expenseDate || '').slice(0, 10);
      const row = byDay.get(key);
      if (row) {
        row.expenses += expenseCategoryBreakdown(expense)
          .reduce((a, l) => a + l.amount, 0);
      }
    }
    return [...byDay.values()].map(r => ({
      ...r, profit: Math.round((r.profit - r.expenses) * 100) / 100,
    }));
  })();

  return (
    <div className="space-y-8 animate-in fade-in duration-500 pb-12">
      {/* Header */}
      <header className="flex flex-col md:flex-row md:items-center justify-between gap-4 premium-dark rounded-[28px] border border-amber-500/30 p-7 shadow-[0_24px_50px_-28px_rgba(0,0,0,.7)]">
        <div className="flex items-center gap-4">
          <div className="w-14 h-14 rounded-full btn-gold flex items-center justify-center">
            <Activity size={24} />
          </div>
          <div>
            <h1 className="text-3xl font-bold text-[#fffbeb] tracking-tight">
              {(() => {
                const h = new Date().getHours();
                return h < 12 ? 'Good Morning' : h < 17 ? 'Good Afternoon' : 'Good Evening';
              })()} — Welcome back, Boss
            </h1>
            <p className="text-[#fef3c7]/65 text-sm">
              Restaurant Management • Dawat Al-Haram – Flavour House
              <span className="ml-3 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-emerald-400/15 border border-emerald-400/40 text-[#a7f3d0] text-[10px] font-bold uppercase tracking-widest">
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" /> Online
              </span>
            </p>
            <div className="flex items-center gap-3 mt-2">
              <button
                onClick={handleRefreshAll}
                className="bg-amber-400/15 hover:bg-amber-400/25 text-[#fde68a] border border-amber-400/30 px-2.5 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1.5 transition-colors"
              >
                <RefreshCw size={10} />
                Refresh Data
              </button>
              <span className="bg-white/10 text-[#fef3c7]/80 border border-white/15 px-2.5 py-0.5 rounded-full text-[10px] font-bold flex items-center gap-1.5">
                <Clock size={10} />
                PKT (UTC+5)
              </span>
            </div>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row items-center gap-3">
          <div className="flex items-center gap-2 bg-white/10 border border-amber-400/25 p-1 rounded-full">
            <button
              onClick={() => { setActivePeriod('daily'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'daily' ? 'bg-gradient-to-b from-amber-300 to-amber-500 text-[#1c1508] shadow-sm' : 'text-[#fef3c7]/65 hover:text-[#fffbeb]'}`}
            >
              Today
            </button>
            <button
              onClick={() => { setActivePeriod('yesterday'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'yesterday' ? 'bg-gradient-to-b from-amber-300 to-amber-500 text-[#1c1508] shadow-sm' : 'text-[#fef3c7]/65 hover:text-[#fffbeb]'}`}
            >
              Yesterday
            </button>
            <button
              onClick={() => { setActivePeriod('weekly'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'weekly' ? 'bg-gradient-to-b from-amber-300 to-amber-500 text-[#1c1508] shadow-sm' : 'text-[#fef3c7]/65 hover:text-[#fffbeb]'}`}
            >
              This Week
            </button>
            <button
              onClick={() => { setActivePeriod('monthly'); setStartDateStr(''); setEndDateStr(''); }}
              className={`px-4 py-1.5 rounded-lg text-xs font-bold transition-all ${activePeriod === 'monthly' ? 'bg-gradient-to-b from-amber-300 to-amber-500 text-[#1c1508] shadow-sm' : 'text-[#fef3c7]/65 hover:text-[#fffbeb]'}`}
            >
              This Month
            </button>
          </div>

          <div className="flex items-center gap-2 bg-[#fffdf8] dark:bg-[#241c14] border border-amber-400/40 rounded-full px-3 py-1 shadow-sm">
            <Calendar size={14} className="text-slate-400" />
            <input 
              type="date" 
              value={startDateStr}
              onChange={(e) => { setStartDateStr(e.target.value); setActivePeriod('custom'); }}
              className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none"
            />
            <span className="text-slate-300">-</span>
            <input 
              type="date" 
              value={endDateStr}
              onChange={(e) => { setEndDateStr(e.target.value); setActivePeriod('custom'); }}
              className="bg-transparent text-xs font-bold text-slate-600 focus:outline-none"
            />
          </div>
          {activePeriod === 'custom' && (startDateStr || endDateStr) && (
            <button 
              onClick={() => { setStartDateStr(''); setEndDateStr(''); setActivePeriod('daily'); }}
              className="text-[10px] font-bold uppercase tracking-widest text-slate-400 hover:text-rose-500 transition-colors"
            >
              Clear
            </button>
          )}
        </div>
      </header>



      {loadErrors.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div>
            <p className="font-bold">Some figures could not be loaded completely, so they may be too low.</p>
            <p className="text-xs mt-1">{loadErrors[0].message} Tap Refresh Data to try again.</p>
          </div>
        </div>
      )}

      {financeMismatches.length > 0 && (
        <div role="alert" className="flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" />
          <div className="flex-1">
            <p className="font-bold">Account balance reconciliation warning</p>
            <p className="text-xs mt-1">
              {financeMismatches.map((m) => `${m.accountName} (cached ${formatCurrency(m.cachedBalance)} vs ledger ${formatCurrency(m.ledgerBalance)})`).join('; ')}
            </p>
          </div>
          {isAdmin && (
            <Link to="/cash" className="text-xs font-bold text-amber-800 underline shrink-0">
              Review in Finance
            </Link>
          )}
        </div>
      )}

      {/* Live Cash & Bank Accounts Snapshot (Dexie offline-first) */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 px-2">
          <Landmark className="text-violet-600" size={22} />
          <h2 className="text-xl font-bold text-slate-900">
            {isAdmin ? 'Live Cash & Bank Balances' : 'Shop Cash Register'}
          </h2>
          {isAdmin && (
            <Link
              to="/cash"
              className="ml-auto inline-flex items-center gap-1.5 text-xs font-bold text-violet-700 hover:text-violet-800 bg-violet-50 hover:bg-violet-100 px-3 py-1.5 rounded-xl transition-colors"
            >
              Finance
              <ArrowRight size={14} />
            </Link>
          )}
        </div>

        <div className={cn("grid grid-cols-1 gap-4", isAdmin ? "md:grid-cols-2 lg:grid-cols-4" : "max-w-sm")}>
          {isAdmin && (
            <div className="glass-card p-5 border-l-4 border-l-violet-600">
              <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Combined Total</p>
              <p className="text-2xl font-black text-slate-900 mt-1">{formatCurrency(combinedTotals.combinedTotal)}</p>
              <p className="text-[11px] text-slate-500 mt-2">
                Own cash + primary ({formatCurrency(combinedTotals.ownCash + combinedTotals.ownPrimary)})
                {combinedTotals.accessibleBanks !== 0 && ` · Banks ${formatCurrency(combinedTotals.accessibleBanks)}`}
                {combinedTotals.linkedCashAndPrimary !== 0 && ` · Branches ${formatCurrency(combinedTotals.linkedCashAndPrimary)}`}
              </p>
            </div>
          )}

          {ownCashAccount && (
            <div className="glass-card p-5 border-l-4 border-l-emerald-500">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{ownCashAccount.name}</p>
                {isOverdrawn(ownCashAccount) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 text-rose-700">
                    Overdrawn
                  </span>
                )}
              </div>
              <p className={cn("text-2xl font-black mt-1", isOverdrawn(ownCashAccount) ? "text-rose-600" : "text-slate-900")}>
                {formatCurrency(ownCashAccount.balance)}
              </p>
              <p className="text-[11px] text-slate-500 mt-2">{FINANCE_ACCOUNT_TYPE_LABELS[ownCashAccount.type as FinanceAccountType] ?? 'Shop Cash'}</p>
            </div>
          )}

          {isAdmin && ownPrimaryAccount && (
            <div className="glass-card p-5 border-l-4 border-l-cyan-500">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{ownPrimaryAccount.name}</p>
                {isOverdrawn(ownPrimaryAccount) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 text-rose-700">
                    Overdrawn
                  </span>
                )}
              </div>
              <p className={cn("text-2xl font-black mt-1", isOverdrawn(ownPrimaryAccount) ? "text-rose-600" : "text-slate-900")}>
                {formatCurrency(ownPrimaryAccount.balance)}
              </p>
              <p className="text-[11px] text-slate-500 mt-2">
                {ownPrimaryAccount.bankName || 'Primary Online Account'}
              </p>
            </div>
          )}

          {isAdmin && (
            <div className="glass-card p-5 border-l-4 border-l-amber-500">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">
                  Bank Accounts ({accessibleBanks.length})
                </p>
                {accessibleBanks.some((b) => isOverdrawn(b)) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-black uppercase bg-rose-100 text-rose-700">
                    Overdrawn
                  </span>
                )}
              </div>
              <p className={cn(
                "text-2xl font-black mt-1",
                combinedTotals.accessibleBanks < 0 ? "text-rose-600" : "text-slate-900",
              )}>
                {formatCurrency(combinedTotals.accessibleBanks)}
              </p>
              <div className="text-[11px] text-slate-500 mt-2 space-y-1">
                {accessibleBanks.length ? (
                  accessibleBanks.slice(0, 3).map((b) => (
                    <div key={b.id} className="flex items-center justify-between gap-2 truncate">
                      <span className="truncate">
                        {b.name}
                        {b.ownerShopId !== shopId && (
                          <span className="text-indigo-700 font-semibold">
                            {' '}· Shared ({shopLabelById.get(b.ownerShopId) ?? b.ownerShopId.slice(0, 8)})
                          </span>
                        )}
                      </span>
                      <span className={cn("font-semibold shrink-0", isOverdrawn(b) && "text-rose-600")}>
                        {formatCurrency(b.balance)}
                      </span>
                    </div>
                  ))
                ) : (
                  <p>No secondary banks added</p>
                )}
              </div>
            </div>
          )}
        </div>

        {isAdmin && linkedSummaries.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {linkedSummaries.map((branch) => (
              <div key={branch.shopId} className="glass-card p-4 flex flex-col gap-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-800">
                    <Building2 size={14} className="text-violet-600" />
                    {branch.shopName}
                  </span>
                  <span className="text-[10px] font-semibold text-slate-400">
                    As of {new Date(branch.fetchedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="bg-slate-50 rounded-xl p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-semibold">Cash</span>
                      {branch.shopCashOverdrawn && (
                        <span className="text-[9px] font-black uppercase text-rose-600">Overdrawn</span>
                      )}
                    </div>
                    <p className={cn("font-bold mt-0.5", branch.shopCashOverdrawn ? "text-rose-600" : "text-slate-900")}>
                      {formatCurrency(branch.shopCashBalance)}
                    </p>
                  </div>
                  <div className="bg-slate-50 rounded-xl p-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400 font-semibold truncate">{branch.primaryOnlineName}</span>
                      {branch.primaryOnlineOverdrawn && (
                        <span className="text-[9px] font-black uppercase text-rose-600">Overdrawn</span>
                      )}
                    </div>
                    <p className={cn("font-bold mt-0.5", branch.primaryOnlineOverdrawn ? "text-rose-600" : "text-slate-900")}>
                      {formatCurrency(branch.primaryOnlineBalance)}
                    </p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* KPI Section */}
      <div className="space-y-4">
        <div className="flex items-center gap-2 px-2">
          <TrendingUp className="text-violet-600" size={24} />
          <h2 className="text-xl font-bold text-slate-900">Key Performance Indicators</h2>
          <span className="text-slate-400 text-sm ml-auto">Real-time business metrics at a glance</span>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <MetricCard
            title="REVENUE"
            value={formatCurrency(periodRevenue)}
            icon={<DollarSign size={24} className="text-violet-700" />}
            colorClass="metric-card-violet shadow-violet-500/20"
            extra={`${pctLabel(periodRevenue, prevRevenue)} · ${periodSales.length} transaction(s)`}
          />
          <MetricCard
            title="PROFIT"
            value={formatCurrency(periodProfit - periodExpenseTotal)}
            icon={<TrendingUp size={24} className="text-violet-700" />}
            colorClass="metric-card-emerald shadow-emerald-500/20"
            extra={`${pctLabel(periodProfit - periodExpenseTotal, prevProfit - prevExpenseTotal)} · ${profitMarginPct}% margin`}
          />
          <MetricCard
            title="EXPENSES"
            value={formatCurrency(periodExpenseTotal)}
            icon={<Activity size={24} className="text-violet-700" />}
            colorClass="metric-card-red shadow-red-500/20"
            extra={`${pctLabel(periodExpenseTotal, prevExpenseTotal)} · Operating costs`}
          />
          <MetricCard
            title="TOTAL ORDERS"
            value={periodSales.length}
            icon={<ShoppingCart size={24} className="text-violet-700" />}
            colorClass="metric-card-cyan shadow-cyan-500/20"
            extra={`${pctLabel(periodSales.length, prevSales.length)} · Avg order ${formatCurrency(avgOrderValue)}`}
          />
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <MetricCard
            title={`${cardPrefix} CASH`}
            value={formatCurrency(periodCash)}
            icon={<Banknote size={24} className="text-violet-700" />}
            colorClass="metric-card-emerald shadow-emerald-500/20"
            extra={`+ ${formatCurrency(periodRecoveredCredit)} Recovered Credit`}
          />
          <MetricCard
            title={`${cardPrefix} ONLINE`}
            value={formatCurrency(periodOnline)}
            icon={<RefreshCw size={24} className="text-violet-700" />}
            colorClass="metric-card-cyan shadow-cyan-500/20"
          />
          <MetricCard
            title={`${cardPrefix} CREDIT`}
            value={formatCurrency(periodCredit)}
            icon={<RefreshCw size={24} className="text-violet-700" />}
            colorClass="metric-card-pink shadow-fuchsia-500/20"
          />
        </div>


      </div>
      {/* Restaurant accounts + quick actions */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2 px-2">
          <Landmark className="text-violet-600" size={22} />
          <h2 className="text-xl font-bold text-slate-900">Restaurant Accounts</h2>
          <div className="ml-auto flex flex-wrap gap-2">
            {[
              ['POS', '/'], ['Bills', '/expenses?tab=bills'],
              ['Recurring Bills', '/expenses?tab=recurring'], ['Finance', '/cash'],
              ['Reports', '/reports/detailed'],
            ].map(([label, path]) => (
              <Link key={path} to={path}
                className="inline-flex items-center gap-1.5 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300/60 px-3.5 py-2 rounded-full transition-colors">
                {label} <ArrowRight size={13} />
              </Link>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
          <Link to="/expenses?tab=bills" className="block">
            <MetricCard title="BILLS PAYABLE (AP)" value={formatCurrency(billsPayableTotal)}
              icon={<DollarSign size={24} className="text-violet-700" />}
              colorClass="metric-card-orange shadow-orange-500/20"
              extra={`${openBillsCount} open bill(s)`} />
          </Link>
          <MetricCard title="ACCRUED EXPENSES" value={formatCurrency(accruedExpensesTotal)}
            icon={<Activity size={24} className="text-violet-700" />}
            colorClass="metric-card-violet shadow-violet-500/20"
            extra="Period-end accruals pending bill" />
          <Link to="/customers" className="block">
            <MetricCard title="RECEIVABLES (UDHAAR)" value={formatCurrency(receivablesTotal)}
              icon={<Banknote size={24} className="text-violet-700" />}
              colorClass="metric-card-cyan shadow-cyan-500/20"
              extra="Customer credit balances" />
          </Link>
          <Link to="/inventory-items" className="block">
            <MetricCard title="INVENTORY VALUE (WAC)" value={formatCurrency(inventoryValueTotal)}
              icon={<Package size={24} className="text-violet-700" />}
              colorClass="metric-card-emerald shadow-emerald-500/20"
              extra="Ingredients + ready-made at weighted average" />
          </Link>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-8">
        <div className="glass-card p-6">
          <div className="flex items-center justify-between mb-8">
            <div className="flex items-center gap-3">
              <Activity className="text-blue-600" size={20} />
              <h3 className="text-lg font-bold text-slate-900">Revenue Trend (Last 30 Days)</h3>
            </div>
            <div className="flex items-center gap-4 text-[10px] font-bold uppercase tracking-wider">
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-1 bg-blue-500 rounded-full"></div>
                <span className="text-slate-500">Sales</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-1 bg-fuchsia-400 rounded-full"></div>
                <span className="text-slate-500">Expenses</span>
              </div>
              <div className="flex items-center gap-1.5">
                <div className="w-3 h-1 bg-emerald-500 rounded-full"></div>
                <span className="text-slate-500">Profit</span>
              </div>
            </div>
          </div>
          <div className="h-[350px] w-full">
            <ResponsiveContainer width="100%" height="100%" minHeight={0} minWidth={0}>
              <AreaChart data={trendChartData}>
                <defs>
                  <linearGradient id="colorRevenue" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#8f6f1f" stopOpacity={0.1} />
                    <stop offset="95%" stopColor="#8f6f1f" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#f3efe4" vertical={false} />
                <XAxis
                  dataKey="date"
                  stroke="#a89a7c"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  dy={10}
                />
                <YAxis
                  stroke="#a89a7c"
                  fontSize={10}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(value) => `${value / 1000}k`}
                />
                <Tooltip
                  contentStyle={{ backgroundColor: '#fff', border: '1px solid #e7e0cd', borderRadius: '12px', boxShadow: '0 4px 6px -1px rgb(0 0 0 / 0.1)' }}
                />
                <Area
                  type="monotone"
                  dataKey="sales"
                  stroke="#8f6f1f"
                  strokeWidth={3}
                  fillOpacity={1}
                  fill="url(#colorRevenue)"
                />
                <Area
                  type="monotone"
                  dataKey="expenses"
                  stroke="#b84e30"
                  strokeWidth={3}
                  fill="none"
                />
                <Area
                  type="monotone"
                  dataKey="profit"
                  stroke="#059669"
                  strokeWidth={3}
                  fill="none"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>



      </div>
      {/* Insight cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="glass-card p-5">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Top Performer</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{topPerformer ? topPerformer.name : '—'}</p>
          <p className="text-xs text-slate-500 mt-1">
            {topPerformer ? `${formatCurrency(topPerformer.amount)} sales in period` : 'No employee sales data in period'}
          </p>
        </div>
        <div className="glass-card p-5">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Top Selling Dish</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{topDish ? topDish.name : '—'}</p>
          <p className="text-xs text-slate-500 mt-1">
            {topDish ? `${topDish.units} unit(s) · ${formatCurrency(topDish.revenue)}` : 'No sales in period'}
          </p>
        </div>
        <Link to="/inventory-items" className="glass-card p-5 block hover:shadow-md transition-shadow">
          <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Inventory Value</p>
          <p className="text-2xl font-bold text-slate-900 mt-1">{formatCurrency(inventoryValueTotal)}</p>
          <p className="text-xs text-slate-500 mt-1">
            {inventoryItemCount} item(s) · {Math.round(inventoryUnits * 100) / 100} ingredient units in stock
          </p>
        </Link>
      </div>

      {/* Performance metrics */}
      <section className="glass-card p-5 space-y-4">
        <h3 className="text-lg font-bold text-slate-900">Performance Metrics</h3>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 text-center">
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Avg Order Value</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{formatCurrency(avgOrderValue)}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Orders Today</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{ordersToday}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">New Customers</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{newCustomers}</p>
          </div>
          <div>
            <p className="text-[10px] font-bold uppercase tracking-widest text-slate-400">Profit Margin</p>
            <p className="text-2xl font-bold text-slate-900 mt-1">{profitMarginPct}%</p>
          </div>
        </div>
        <div className="h-3 bg-slate-100 rounded-full overflow-hidden">
          <div className={profitMarginPct >= 0 ? 'h-full bg-emerald-500 rounded-full' : 'h-full bg-rose-500 rounded-full'}
            style={{ width: `${Math.max(0, Math.min(100, profitMarginPct))}%` }} />
        </div>
      </section>

      {/* Sale detail */}
      <section className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <h3 className="text-lg font-bold text-slate-900">Sale Detail</h3>
          <Link to="/sales" className="text-xs font-bold text-violet-600 hover:text-violet-700">
            View all sales
          </Link>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[820px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                {['Time', 'Customer', 'Items', 'Total', 'Profit', 'Payment', 'Status'].map(h => (
                  <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {[...periodSales]
                .sort((a, b) => String(b.saleDate || '').localeCompare(String(a.saleDate || '')))
                .slice(0, 15)
                .map((sale: any) => (
                  <tr key={sale.id} className="hover:bg-violet-50/50">
                    <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">
                      {sale.saleDate ? new Date(sale.saleDate).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '—'}
                    </td>
                    <td className="px-4 py-3 font-semibold text-slate-900">{sale.customerName || 'Walk-in'}</td>
                    <td className="px-4 py-3 text-sm text-slate-600">
                      {(Array.isArray(sale.items) ? sale.items : [])
                        .map((i: any) => `${i.productName || i.dishName || 'Item'} ×${i.quantity || 1}`)
                        .join(', ') || '—'}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(Number(sale.totalAmount) || 0)}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{formatCurrency(Number(sale.totalProfit) || 0)}</td>
                    <td className="px-4 py-3 text-sm text-slate-600 capitalize">{sale.paymentMethod || 'cash'}</td>
                    <td className="px-4 py-3">
                      <span className="px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest bg-emerald-100 text-emerald-700">
                        Completed
                      </span>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
        {periodSales.length === 0 && (
          <p className="py-12 text-center text-slate-400 font-medium">No sales in this period yet.</p>
        )}
      </section>

      {/* Footer Badge */}
      <div className="flex justify-center pt-4">
        <div className="bg-gradient-to-r from-violet-600 to-fuchsia-600 p-[1px] rounded-full shadow-lg shadow-violet-600/20">
          <div className="bg-[#171310] px-6 py-1.5 rounded-full text-[10px] font-bold text-amber-300 uppercase tracking-widest">
            Powered by Talha Abbasi
          </div>
        </div>
      </div>
    </div>
  );
};

const MetricCard: React.FC<{ title: string, value: string | number, icon: React.ReactNode, colorClass: string, extra?: string }> = ({ title, value, icon, colorClass, extra }) => (
  <div className={cn(colorClass, "rounded-2xl p-6 shadow-lg relative overflow-hidden group")}>
    <div className="absolute top-4 right-4 p-3 bg-gradient-to-br from-amber-100 to-amber-200 border border-amber-300/70 text-amber-700 rounded-full group-hover:scale-110 transition-transform duration-300 shadow-inner">
      {icon}
    </div>
    <div className="relative z-10">
      <p className="text-slate-500 text-[10px] font-bold uppercase tracking-widest mb-1">{title}</p>
      <p className="text-3xl font-bold text-slate-900">{value}</p>
      {extra && <p className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mt-2">{extra}</p>}
    </div>
  </div>
);

export default Dashboard;

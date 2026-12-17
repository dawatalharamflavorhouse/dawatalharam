// Finance & Forecasting calculations (vape-shop Finance tab, restaurant data).
// All inputs are accrual figures for a selected date range:
//   revenue  = sales total in range
//   cogs     = recipe COGS in range (variable cost)
//   expenses = Category-line expenses in range (bill/accrual date), split into
//              fixed (rent/salaries/utilities...) vs other operating.
// Formulas:
//   Avg daily revenue      = revenue / days in range
//   Monthly projection     = avg daily * 30.44 (365/12); quarterly *3, yearly *12
//   Growth scenario (g)    = monthly projection * (1+g), yearly *12 of that
//   Contribution margin    = (revenue - cogs) / revenue
//   Breakeven revenue/mo   = fixed costs per month / contribution margin ratio
//   Margin of safety       = (current monthly revenue - breakeven) / current
//   Breakeven units        = breakeven revenue / avg order value
// Zero data returns zeros — never NaN/Infinity.

export interface FinanceInputs {
  revenue: number;
  cogs: number;
  /** Fixed operating costs in range (rent, salaries, utilities, ...). */
  fixedCosts: number;
  /** Other operating expenses in range. */
  otherCosts: number;
  orders: number;
  days: number;
}

export interface FinanceForecast {
  avgDailyRevenue: number;
  monthlyProjection: number;
  quarterlyProjection: number;
  yearlyProjection: number;
  scenarios: Array<{ name: string; growth: number; monthly: number; yearly: number }>;
  currentMonthlyRevenue: number;
  fixedMonthly: number;
  variableMonthly: number;
  totalMonthlyCosts: number;
  contributionMarginPct: number;
  grossMarginPct: number;
  netMarginPct: number;
  breakevenRevenueMonthly: number;
  marginOfSafetyPct: number;
  avgOrderValue: number;
  breakevenUnits: number;
}

const money = (n: number) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
const safeDiv = (a: number, b: number) => (b > 0 && Number.isFinite(a / b) ? a / b : 0);

export const FIXED_COST_CATEGORIES = [
  'rent', 'salary', 'salaries', 'wages', 'utilities', 'electricity', 'gas',
  'water', 'internet', 'phone', 'insurance', 'depreciation',
];

export const isFixedCostCategory = (category: string): boolean => {
  const c = category.toLowerCase();
  return FIXED_COST_CATEGORIES.some(f => c.includes(f));
};

export const computeFinanceForecast = (input: FinanceInputs): FinanceForecast => {
  const days = Math.max(1, input.days || 1);
  const revenue = Math.max(0, input.revenue || 0);
  const cogs = Math.max(0, input.cogs || 0);
  const fixed = Math.max(0, input.fixedCosts || 0);
  const other = Math.max(0, input.otherCosts || 0);
  const orders = Math.max(0, input.orders || 0);

  const avgDailyRevenue = safeDiv(revenue, days);
  const monthlyProjection = avgDailyRevenue * (365 / 12);
  const perMonth = (rangeTotal: number) => safeDiv(rangeTotal, days) * (365 / 12);
  const fixedMonthly = perMonth(fixed + other); // all operating costs treated fixed for breakeven
  const variableMonthly = perMonth(cogs);
  const contributionRatio = revenue > 0 ? (revenue - cogs) / revenue : 0;
  const breakevenRevenueMonthly = contributionRatio > 0
    ? fixedMonthly / contributionRatio : 0;
  const avgOrderValue = safeDiv(revenue, orders);

  return {
    avgDailyRevenue: money(avgDailyRevenue),
    monthlyProjection: money(monthlyProjection),
    quarterlyProjection: money(monthlyProjection * 3),
    yearlyProjection: money(monthlyProjection * 12),
    scenarios: [
      { name: 'Conservative', growth: 0.05 },
      { name: 'Moderate', growth: 0.10 },
      { name: 'Aggressive', growth: 0.20 },
    ].map(s => ({
      ...s,
      monthly: money(monthlyProjection * (1 + s.growth)),
      yearly: money(monthlyProjection * (1 + s.growth) * 12),
    })),
    currentMonthlyRevenue: money(monthlyProjection),
    fixedMonthly: money(fixedMonthly),
    variableMonthly: money(variableMonthly),
    totalMonthlyCosts: money(fixedMonthly + variableMonthly),
    contributionMarginPct: money(contributionRatio * 100),
    grossMarginPct: money(contributionRatio * 100),
    netMarginPct: money(revenue > 0
      ? ((revenue - cogs - fixed - other) / revenue) * 100 : 0),
    breakevenRevenueMonthly: money(breakevenRevenueMonthly),
    marginOfSafetyPct: money(monthlyProjection > 0
      ? ((monthlyProjection - breakevenRevenueMonthly) / monthlyProjection) * 100 : 0),
    avgOrderValue: money(avgOrderValue),
    breakevenUnits: Math.ceil(safeDiv(breakevenRevenueMonthly, avgOrderValue)),
  };
};

/** % change vs previous period; null when no previous base. */
export const pctChange = (current: number, previous: number): number | null =>
  previous === 0 ? (current === 0 ? 0 : null)
    : Math.round(((current - previous) / Math.abs(previous)) * 1000) / 10;

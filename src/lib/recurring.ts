// Recurring bills (QBO/Xero style, Talha 2026-12-18): a template auto-creates
// a normal bill on each schedule date. Accrual: bill date = schedule date, so
// category lines hit P&L that period and AP is credited; payment later only
// reduces AP + cash/bank; item lines capitalise to inventory/WAC on bill date.
//
// Optional "Accrue at period end": for bills arriving after the period (e.g.
// December utilities billed 5 Jan), an accrual entry dated the period-end
// (last day of the month before the bill month; day before for weekly)
// recognises the expense in the correct period against Accrued Expenses.
// When the bill auto-creates, the accrual reverses on the bill date and AP
// carries the payable — see lib/accrual.ts.
//
// Idempotency: every generated bill/accrual/reversal carries the occurrence
// key `${templateId}:${occurrenceDate}` in its payload AND a deterministic
// row id, so catch-up on app load / reload / second device never duplicates.
// Template definitions live in a hidden config row in `products`
// (category '__System Config__', shop-access RLS — member writable, syncs).

import { cleanCategoryLines, categoryLinesTotal, type CategoryLine } from './categoryLines';
import { parseAccrual } from './accrual';
import { parseBillData } from './bills';

export type RecurringFrequency = 'weekly' | 'monthly' | 'quarterly' | 'yearly';
export type RecurringEnd = 'never' | 'date' | 'occurrences';

export interface RecurringItemLine {
  productId: string;
  name: string;
  /** Optional Item details description, carried onto generated bills. */
  description?: string;
  unit: string;
  qty: number;
  rate: number;
}

export interface RecurringTemplate {
  id: string;
  name: string;
  vendor: string;
  categoryLines: CategoryLine[];
  itemLines: RecurringItemLine[];
  frequency: RecurringFrequency;
  /** Every N periods (e.g. 2 = every 2 months). */
  interval: number;
  /** First bill (schedule) date, yyyy-mm-dd. */
  startDate: string;
  endType: RecurringEnd;
  endDate?: string;
  maxOccurrences?: number;
  /** Due days after bill date (0 = due on receipt). */
  dueDays: number;
  terms: string;
  memo: string;
  active: boolean;
  /** Accrue category expense at period-end before the bill date. */
  accrueAtPeriodEnd: boolean;
  createdAt: string;
}

export const RECURRING_CONFIG_NAME = '__RECURRING_CONFIG__';
const BRAND_PREFIX = 'recurring:v1:';
export const recurringConfigId = (shopId: string): string => `recurring-config-${shopId}`;

export const serializeTemplates = (templates: RecurringTemplate[]): string =>
  BRAND_PREFIX + JSON.stringify({ kind: 'recurring_bills', version: 1, templates });

const FREQUENCIES: RecurringFrequency[] = ['weekly', 'monthly', 'quarterly', 'yearly'];

export const cleanTemplate = (row: any): RecurringTemplate | null => {
  if (!row?.id || !row?.startDate) return null;
  const itemLines: RecurringItemLine[] = (Array.isArray(row.itemLines) ? row.itemLines : [])
    .map((l: any) => ({
      productId: String(l?.productId || ''), name: String(l?.name || ''),
      ...(String(l?.description || '').trim()
        ? { description: String(l.description).trim() } : {}),
      unit: String(l?.unit || 'kg'),
      qty: Number(l?.qty) || 0, rate: Number(l?.rate) || 0,
    }))
    .filter((l: RecurringItemLine) => l.productId && l.qty > 0 && l.rate >= 0);
  return {
    id: String(row.id),
    name: String(row.name || 'Recurring bill'),
    vendor: String(row.vendor || ''),
    categoryLines: cleanCategoryLines(row.categoryLines),
    itemLines,
    frequency: FREQUENCIES.includes(row.frequency) ? row.frequency : 'monthly',
    interval: Math.max(1, Math.floor(Number(row.interval) || 1)),
    startDate: String(row.startDate).slice(0, 10),
    endType: row.endType === 'date' || row.endType === 'occurrences' ? row.endType : 'never',
    ...(row.endDate ? { endDate: String(row.endDate).slice(0, 10) } : {}),
    ...(Number(row.maxOccurrences) > 0
      ? { maxOccurrences: Math.floor(Number(row.maxOccurrences)) } : {}),
    dueDays: Math.max(0, Math.floor(Number(row.dueDays) || 0)),
    terms: String(row.terms || 'Net 30'),
    memo: String(row.memo || ''),
    active: row.active !== false,
    accrueAtPeriodEnd: row.accrueAtPeriodEnd === true,
    createdAt: String(row.createdAt || ''),
  };
};

export const parseTemplates = (brand: unknown): RecurringTemplate[] => {
  if (typeof brand !== 'string' || !brand.startsWith(BRAND_PREFIX)) return [];
  try {
    const parsed = JSON.parse(brand.slice(BRAND_PREFIX.length));
    return (Array.isArray(parsed?.templates) ? parsed.templates : [])
      .map(cleanTemplate).filter((t: RecurringTemplate | null): t is RecurringTemplate => !!t);
  } catch {
    return [];
  }
};

export const templateTotal = (t: RecurringTemplate): number =>
  Math.round((categoryLinesTotal(t.categoryLines)
    + t.itemLines.reduce((a, l) => a + l.qty * l.rate, 0)) * 100) / 100;

export const occurrenceKey = (templateId: string, occurrenceDate: string): string =>
  `${templateId}:${occurrenceDate}`;

// ---- schedule maths (all yyyy-mm-dd, UTC to avoid TZ drift) ----------------

const toUtc = (dateStr: string): Date => new Date(`${dateStr}T00:00:00Z`);
const toStr = (d: Date): string => d.toISOString().slice(0, 10);

export const addDays = (dateStr: string, days: number): string => {
  const d = toUtc(dateStr);
  d.setUTCDate(d.getUTCDate() + days);
  return toStr(d);
};

const addMonthsClamped = (dateStr: string, months: number): string => {
  const d = toUtc(dateStr);
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, lastDay));
  return toStr(d);
};

/** The n-th occurrence date (0-based) from the template start. */
export const occurrenceDateAt = (t: RecurringTemplate, index: number): string => {
  const steps = index * t.interval;
  switch (t.frequency) {
    case 'weekly': return addDays(t.startDate, steps * 7);
    case 'monthly': return addMonthsClamped(t.startDate, steps);
    case 'quarterly': return addMonthsClamped(t.startDate, steps * 3);
    case 'yearly': return addMonthsClamped(t.startDate, steps * 12);
  }
};

/** All occurrence dates up to and including `upTo`, honouring end rules. */
export const occurrenceDates = (t: RecurringTemplate, upTo: string, cap = 600): string[] => {
  const dates: string[] = [];
  for (let i = 0; i < cap; i += 1) {
    if (t.endType === 'occurrences' && t.maxOccurrences && i >= t.maxOccurrences) break;
    const date = occurrenceDateAt(t, i);
    if (date > upTo) break;
    if (t.endType === 'date' && t.endDate && date > t.endDate) break;
    dates.push(date);
  }
  return dates;
};

/** Next occurrence strictly after `afterDate` (or the first), end rules applied. */
export const nextOccurrenceDate = (
  t: RecurringTemplate, afterDate?: string,
): string | null => {
  for (let i = 0; i < 1200; i += 1) {
    if (t.endType === 'occurrences' && t.maxOccurrences && i >= t.maxOccurrences) return null;
    const date = occurrenceDateAt(t, i);
    if (t.endType === 'date' && t.endDate && date > t.endDate) return null;
    if (!afterDate || date > afterDate) return date;
  }
  return null;
};

/**
 * Period-end accrual date for an occurrence: the expense belongs to the
 * period before the bill arrives. Monthly/quarterly/yearly: last day of the
 * month before the bill month (5 Jan bill -> 31 Dec accrual). Weekly: the
 * day before the bill date.
 */
export const accrualDateFor = (t: RecurringTemplate, occurrenceDate: string): string => {
  if (t.frequency === 'weekly') return addDays(occurrenceDate, -1);
  const d = toUtc(occurrenceDate);
  return toStr(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 0)));
};

// ---- generation plan --------------------------------------------------------

export interface ExistingKeys {
  billKeys: Set<string>;
  accrualKeys: Set<string>;
  reversalKeys: Set<string>;
  /** Latest generated bill date per template id. */
  lastBillDateByTemplate: Map<string, string>;
  billCountByTemplate: Map<string, number>;
}

export const collectExistingKeys = (expenses: any[]): ExistingKeys => {
  const out: ExistingKeys = {
    billKeys: new Set(), accrualKeys: new Set(), reversalKeys: new Set(),
    lastBillDateByTemplate: new Map(), billCountByTemplate: new Map(),
  };
  for (const expense of expenses || []) {
    const bill = parseBillData(expense?.description);
    if (bill?.recurring?.key) {
      out.billKeys.add(bill.recurring.key);
      const tid = bill.recurring.templateId;
      const date = bill.recurring.occurrenceDate;
      if (date > (out.lastBillDateByTemplate.get(tid) || '')) {
        out.lastBillDateByTemplate.set(tid, date);
      }
      out.billCountByTemplate.set(tid, (out.billCountByTemplate.get(tid) || 0) + 1);
    }
    const accrual = parseAccrual(expense?.description);
    if (accrual) {
      (accrual.kind === 'reversal' ? out.reversalKeys : out.accrualKeys).add(accrual.key);
    }
  }
  return out;
};

export type GenerationAction =
  | { type: 'accrual'; template: RecurringTemplate; occurrenceDate: string; date: string }
  | { type: 'reversal'; template: RecurringTemplate; occurrenceDate: string; date: string }
  | { type: 'bill'; template: RecurringTemplate; occurrenceDate: string; date: string };

const wantsAccrual = (t: RecurringTemplate): boolean =>
  t.accrueAtPeriodEnd && t.categoryLines.length > 0;

/**
 * What must be created so every occurrence due up to `today` exists exactly
 * once (catch-up after the app was closed; each bill dated its schedule
 * date), plus a period-end accrual for the next upcoming occurrence when its
 * period has already ended. Paused templates generate nothing.
 * `forceNextTemplateId` also creates that template's next bill immediately
 * (manual "Create next bill now"), with its accrual + reversal.
 */
export const planGeneration = (
  templates: RecurringTemplate[],
  existing: ExistingKeys,
  today: string,
  forceNextTemplateId?: string,
): GenerationAction[] => {
  const actions: GenerationAction[] = [];
  for (const t of templates) {
    if (!t.active) continue;
    const due = occurrenceDates(t, today);
    const forced = forceNextTemplateId === t.id
      ? nextOccurrenceDate(t, due[due.length - 1] || addDays(t.startDate, -1))
      : null;
    const billDates = [...due];
    if (forced && !billDates.includes(forced)) billDates.push(forced);

    for (const occurrenceDate of billDates) {
      const key = occurrenceKey(t.id, occurrenceDate);
      if (existing.billKeys.has(key)) continue;
      if (wantsAccrual(t)) {
        if (!existing.accrualKeys.has(key)) {
          actions.push({ type: 'accrual', template: t, occurrenceDate, date: accrualDateFor(t, occurrenceDate) });
        }
        if (!existing.reversalKeys.has(key)) {
          actions.push({ type: 'reversal', template: t, occurrenceDate, date: occurrenceDate });
        }
      }
      actions.push({ type: 'bill', template: t, occurrenceDate, date: occurrenceDate });
    }

    // Upcoming occurrence whose period already ended: accrue now, bill later.
    if (wantsAccrual(t) && !forced) {
      const upcoming = nextOccurrenceDate(t, today);
      if (upcoming) {
        const key = occurrenceKey(t.id, upcoming);
        const accrualDate = accrualDateFor(t, upcoming);
        if (accrualDate <= today && !existing.accrualKeys.has(key)
          && !existing.billKeys.has(key)) {
          actions.push({ type: 'accrual', template: t, occurrenceDate: upcoming, date: accrualDate });
        }
      }
    }
  }
  const order = { accrual: 0, reversal: 1, bill: 2 } as const;
  return actions.sort((a, b) =>
    a.date.localeCompare(b.date) || order[a.type] - order[b.type]);
};

/** Human frequency label, e.g. "Monthly", "Every 2 months", "Quarterly". */
export const frequencyLabel = (t: RecurringTemplate): string => {
  const unit = { weekly: 'week', monthly: 'month', quarterly: 'quarter', yearly: 'year' }[t.frequency];
  if (t.interval === 1) {
    return { weekly: 'Weekly', monthly: 'Monthly', quarterly: 'Quarterly', yearly: 'Yearly' }[t.frequency];
  }
  return `Every ${t.interval} ${unit}s`;
};

/** Template finished (end date passed / occurrences reached)? */
export const templateEnded = (
  t: RecurringTemplate, existing: ExistingKeys, today: string,
): boolean => {
  const last = existing.lastBillDateByTemplate.get(t.id);
  const next = nextOccurrenceDate(t, last || addDays(t.startDate, -1));
  if (!next) return true;
  return t.endType === 'date' && !!t.endDate && today > t.endDate && next > t.endDate;
};

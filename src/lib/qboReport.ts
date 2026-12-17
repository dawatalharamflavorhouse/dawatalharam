// QuickBooks Online report presentation helpers (formatting only —
// all amounts come from lib/accounting.ts unchanged).

export const COMPANY_NAME = 'Dawat Al-Haram – Flavour House';

/** QBO ageing columns. */
export const AGEING_COLUMNS = ['Current', '1 - 30', '31 - 60', '61 - 90', '91 and over'] as const;

/**
 * QBO amount format: commas, two decimals, negatives in parentheses,
 * zero shown as an em dash. e.g. 1,234.00 / (1,234.00) / —
 */
export type NegativeFormat = 'parentheses' | 'minus';

export const formatQboAmount = (
  amount: number, negativeFormat: NegativeFormat = 'parentheses',
): string => {
  const value = Math.round((Number(amount) || 0) * 100) / 100;
  if (value === 0) return '—';
  const formatted = Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  if (value >= 0) return formatted;
  return negativeFormat === 'minus' ? `-${formatted}` : `(${formatted})`;
};

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "December 17, 2026" */
export const qboDateLabel = (d: Date): string =>
  `${MONTHS[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()}`;

/**
 * QBO period line: "December 1-17, 2026" within a month,
 * "November 1 - December 17, 2026" within a year, full dates otherwise.
 */
export const qboPeriodLabel = (start: Date, end: Date): string => {
  if (start.getFullYear() === end.getFullYear() && start.getMonth() === end.getMonth()) {
    return start.getDate() === end.getDate()
      ? qboDateLabel(start)
      : `${MONTHS[start.getMonth()]} ${start.getDate()}-${end.getDate()}, ${start.getFullYear()}`;
  }
  if (start.getFullYear() === end.getFullYear()) {
    return `${MONTHS[start.getMonth()]} ${start.getDate()} - ${MONTHS[end.getMonth()]} ${end.getDate()}, ${end.getFullYear()}`;
  }
  return `${qboDateLabel(start)} - ${qboDateLabel(end)}`;
};

export type DatePreset =
  | 'today' | 'thisWeek' | 'thisMonth' | 'lastMonth'
  | 'thisQuarter' | 'thisYear' | 'custom';

export const DATE_PRESETS: Array<{ key: DatePreset; label: string }> = [
  { key: 'today', label: 'Today' },
  { key: 'thisWeek', label: 'This Week' },
  { key: 'thisMonth', label: 'This Month' },
  { key: 'lastMonth', label: 'Last Month' },
  { key: 'thisQuarter', label: 'This Quarter' },
  { key: 'thisYear', label: 'This Year' },
  { key: 'custom', label: 'Custom' },
];

const iso = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** QBO date-range presets. Returns null for Custom (keep manual dates). */
export const presetRange = (
  preset: DatePreset, today: Date = new Date(),
): { start: string; end: string } | null => {
  const y = today.getFullYear();
  const m = today.getMonth();
  switch (preset) {
    case 'today':
      return { start: iso(today), end: iso(today) };
    case 'thisWeek': {
      // QBO weeks run Sunday-Saturday.
      const sunday = new Date(y, m, today.getDate() - today.getDay());
      const saturday = new Date(y, m, sunday.getDate() + 6);
      return { start: iso(sunday), end: iso(saturday) };
    }
    case 'thisMonth':
      return { start: iso(new Date(y, m, 1)), end: iso(new Date(y, m + 1, 0)) };
    case 'lastMonth':
      return { start: iso(new Date(y, m - 1, 1)), end: iso(new Date(y, m, 0)) };
    case 'thisQuarter': {
      const q = Math.floor(m / 3) * 3;
      return { start: iso(new Date(y, q, 1)), end: iso(new Date(y, q + 3, 0)) };
    }
    case 'thisYear':
      return { start: iso(new Date(y, 0, 1)), end: iso(new Date(y, 11, 31)) };
    default:
      return null;
  }
};

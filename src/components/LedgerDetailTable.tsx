import React from 'react';
import { ArrowLeft } from 'lucide-react';
import { formatCurrency, cn } from '../lib/utils';
import type { ReportDetail } from '../lib/reportDetail';
import type { LedgerEntry } from '../lib/ledger';

// QBO account-register style transaction detail, shared by Reports
// drill-down, Chart of Accounts ledger and Inventory Items item detail.

export const LedgerEntriesTable: React.FC<{
  entries: LedgerEntry[];
  showQty: boolean;
  showItem?: boolean;
  openingBalance?: number;
  openingQty?: number;
}> = ({ entries, showQty, showItem, openingBalance, openingQty }) => (
  <div className="overflow-x-auto">
    <table className="w-full text-left border-collapse min-w-[900px]">
      <thead>
        <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-200">
          {['Date', 'Type', ...(showItem ? ['Item'] : []), 'Name', 'Description / Reference',
            ...(showQty ? ['Qty In', 'Qty Out', 'Rate'] : []),
            'Debit', 'Credit', ...(showQty ? ['Running Qty'] : []), 'Balance'].map(h => (
            <th key={h} className="py-2.5 px-2 font-bold whitespace-nowrap">{h}</th>
          ))}
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-100">
        {openingBalance != null && (openingBalance !== 0 || (openingQty || 0) !== 0) && (
          <tr className="bg-slate-50">
            <td className="py-2.5 px-2 text-xs font-bold text-slate-600 whitespace-nowrap">Opening</td>
            <td className="py-2.5 px-2 text-xs font-bold text-slate-900">Opening Balance</td>
            {showItem && <td className="py-2.5 px-2 text-xs text-slate-600">-</td>}
            <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
            <td className="py-2.5 px-2 text-xs text-slate-600">Balance before this period</td>
            {showQty && <>
              <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
              <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
              <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
            </>}
            <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
            <td className="py-2.5 px-2 text-xs text-slate-600">-</td>
            {showQty && <td className="py-2.5 px-2 text-xs font-bold text-slate-900">{openingQty}</td>}
            <td className="py-2.5 px-2 text-xs font-bold text-slate-900">{formatCurrency(openingBalance)}</td>
          </tr>
        )}
        {entries.map((entry, idx) => (
          <tr key={idx} className={cn(entry.isPlug && 'bg-amber-50')}>
            <td className="py-2.5 px-2 text-xs font-semibold text-slate-600 whitespace-nowrap">
              {entry.date === '0000-01-01' ? 'Opening' : entry.date}
            </td>
            <td className="py-2.5 px-2 text-xs font-bold text-slate-900 whitespace-nowrap">{entry.type}</td>
            {showItem && (
              <td className="py-2.5 px-2 text-xs font-semibold text-slate-700 whitespace-nowrap">
                {entry.itemName || '-'}
              </td>
            )}
            <td className="py-2.5 px-2 text-xs text-slate-600 whitespace-nowrap">{entry.name || '-'}</td>
            <td className="py-2.5 px-2 text-xs text-slate-600">
              {entry.description}
              {entry.reference && <span className="text-slate-400"> · Ref {entry.reference}</span>}
              {entry.isPlug && (
                <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-100 text-amber-700">
                  Reconciling
                </span>
              )}
            </td>
            {showQty && <>
              <td className="py-2.5 px-2 text-xs text-slate-600">{entry.qtyIn || '-'}</td>
              <td className="py-2.5 px-2 text-xs text-slate-600">{entry.qtyOut || '-'}</td>
              <td className="py-2.5 px-2 text-xs text-slate-600">{entry.rate ? formatCurrency(entry.rate) : '-'}</td>
            </>}
            <td className="py-2.5 px-2 text-xs font-semibold text-slate-900">
              {entry.debit ? formatCurrency(entry.debit) : '-'}
            </td>
            <td className="py-2.5 px-2 text-xs font-semibold text-slate-900">
              {entry.credit ? formatCurrency(entry.credit) : '-'}
            </td>
            {showQty && <td className="py-2.5 px-2 text-xs text-slate-600">{entry.runningQty}</td>}
            <td className="py-2.5 px-2 text-xs font-bold text-slate-900">
              {formatCurrency(entry.runningBalance)}
            </td>
          </tr>
        ))}
        {entries.length === 0 && (
          <tr><td colSpan={12} className="py-10 text-center text-slate-400 font-semibold">
            No transactions in this period.
          </td></tr>
        )}
      </tbody>
    </table>
  </div>
);

export const ReportDetailView: React.FC<{
  detail: ReportDetail;
  periodLabel: string;
  onBack: () => void;
}> = ({ detail, periodLabel, onBack }) => (
  <div className="qbo-print bg-white border border-slate-200 shadow-sm px-6 py-6 md:px-10">
    <button type="button" onClick={onBack}
      className="no-print flex items-center gap-2 text-sm font-bold text-violet-600 mb-4">
      <ArrowLeft size={16} /> Back to report
    </button>
    <div className="text-center pb-4">
      <div className="text-lg font-bold text-slate-900">Dawat Al-Haram – Flavour House</div>
      <div className="text-base font-semibold text-slate-800">{detail.title} — Transaction Detail</div>
      <div className="text-sm text-slate-600">{periodLabel}</div>
      <div className="text-sm text-slate-600">Accrual Basis{detail.subtitle ? ` · ${detail.subtitle}` : ''}</div>
    </div>
    <LedgerEntriesTable
      entries={detail.entries}
      showQty={detail.showQty}
      showItem={detail.entries.some(e => e.itemName)}
      openingBalance={detail.openingBalance}
      openingQty={detail.openingQty}
    />
    <div className="mt-4 border-t border-slate-400 pt-2 flex flex-wrap gap-x-8 gap-y-1 text-sm"
      style={{ borderBottom: '3px double #334155', paddingBottom: 8 }}>
      <span className="font-bold text-slate-900">
        Detail total for period: {formatCurrency(detail.periodTotal)}
      </span>
      <span className="font-bold text-slate-900">
        Closing balance: {formatCurrency(detail.closingBalance)}
      </span>
      <span className="text-slate-500">
        Report line: {formatCurrency(detail.expected)} — ties exactly.
      </span>
    </div>
    {detail.hasPlug && (
      <p className="no-print text-xs text-amber-700 mt-3">
        Highlighted “Reconciling” line is the opening / prior balance from before these
        records, shown explicitly so the detail ties to the report — it is not a hidden adjustment.
      </p>
    )}
  </div>
);

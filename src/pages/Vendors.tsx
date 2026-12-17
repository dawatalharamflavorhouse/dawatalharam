import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  ArrowLeft, Building2, Edit2, FileDown, Plus, Printer, Search, Trash2, X,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import { useAuth } from '../contexts/AuthContext';
import { db } from '../lib/db';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import { useShopPermissions } from '../lib/permissions';
import {
  vendorDeleteBlockReason, vendorLedger, vendorSummaries, type Vendor,
} from '../lib/vendors';
import { loadAndAdoptVendors, saveVendors } from '../lib/vendorService';
import LoadingSpinner from '../components/ui/LoadingSpinner';

// Vendors (QBO/Xero style) + vendor ledger. Open balances tie to Accounts
// Payable; existing free-text vendor names are adopted into the master.

const inputCls = 'px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 w-full';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';

const blankVendor = (): Vendor => ({
  id: crypto.randomUUID(), name: '', phone: '', email: '', address: '',
  terms: 'Net 30', notes: '', active: true, createdAt: new Date().toISOString(),
});

const Vendors: React.FC = () => {
  const { shopId } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const isCashier = !useShopPermissions().canEditExpenses;
  const [vendors, setVendors] = useState<Vendor[] | null>(null);
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Vendor | null>(null);
  const [ledgerVendor, setLedgerVendor] = useState<string | null>(searchParams.get('vendor'));
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);

  const expensesRaw = useLiveQuery(
    () => (shopId ? db.expenses.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const expenses = useMemo(() => expensesRaw || [], [expensesRaw]);

  const reload = useCallback(async () => {
    if (!shopId || expensesRaw === undefined) return;
    try {
      setVendors(await loadAndAdoptVendors(shopId, expenses));
    } catch (e: any) {
      toast.error(friendlyError(e, 'Vendors could not be loaded.'));
      setVendors([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId, expensesRaw === undefined]);

  useEffect(() => { void reload(); }, [reload]);

  const summaries = useMemo(
    () => vendorSummaries(vendors || [], expenses), [vendors, expenses]);
  const totalPayable = summaries.reduce((a, s) => a + s.openBalance, 0);
  const filtered = summaries.filter(s =>
    !search.trim()
    || `${s.vendor.name} ${s.vendor.phone} ${s.vendor.email}`
      .toLowerCase().includes(search.trim().toLowerCase()));

  const persist = async (next: Vendor[]) => {
    if (!shopId) return;
    await saveVendors(shopId, next);
    setVendors(next);
  };

  const saveVendor = async () => {
    if (!editing || busy) return;
    const name = editing.name.trim();
    if (!name) { toast.error('Vendor name is required.'); return; }
    const duplicate = (vendors || []).some(v =>
      v.id !== editing.id && v.name.toLowerCase() === name.toLowerCase());
    if (duplicate) { toast.error(`Vendor "${name}" already exists.`); return; }
    setBusy(true);
    try {
      const isNew = !(vendors || []).some(v => v.id === editing.id);
      await persist(isNew
        ? [...(vendors || []), { ...editing, name }]
        : (vendors || []).map(v => (v.id === editing.id ? { ...editing, name } : v)));
      setEditing(null);
      toast.success(isNew ? `Vendor "${name}" created.` : `Vendor "${name}" updated.`);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The vendor could not be saved.'));
    } finally { setBusy(false); }
  };

  const toggleActive = async (vendor: Vendor) => {
    if (busy) return;
    setBusy(true);
    try {
      await persist((vendors || []).map(v =>
        (v.id === vendor.id ? { ...v, active: !v.active } : v)));
      toast.success(vendor.active
        ? `"${vendor.name}" deactivated. History and ledger stay intact.`
        : `"${vendor.name}" reactivated.`);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The vendor could not be updated.'));
    } finally { setBusy(false); }
  };

  const deleteVendor = async (vendor: Vendor) => {
    if (busy) return;
    const block = vendorDeleteBlockReason(vendor, expenses);
    if (block) { toast.error(block, { duration: 8000 }); return; }
    if (!window.confirm(`Delete vendor "${vendor.name}"? It has no transactions.`)) return;
    setBusy(true);
    try {
      await persist((vendors || []).filter(v => v.id !== vendor.id));
      toast.success(`Vendor "${vendor.name}" deleted.`);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The vendor could not be deleted.'));
    } finally { setBusy(false); }
  };

  if (vendors === null || expensesRaw === undefined) return <LoadingSpinner />;

  // ---- vendor ledger -------------------------------------------------------
  if (ledgerVendor) {
    const summary = summaries.find(s =>
      s.vendor.name.toLowerCase() === ledgerVendor.toLowerCase());
    const entries = vendorLedger(ledgerVendor, expenses, { from, to });
    const exportExcel = () => {
      const wb = XLSX.utils.book_new();
      const sheet = XLSX.utils.aoa_to_sheet([
        ['Dawat Al-Haram – Flavour House'],
        [`Vendor Ledger — ${ledgerVendor}`],
        ['Date', 'Type', 'Reference', 'Category / Item summary', 'Debit (paid)', 'Credit (billed)', 'Running Balance'],
        ...entries.map(e => [e.date, e.type, e.reference, e.summary, e.debit, e.credit, e.runningBalance]),
      ]);
      XLSX.utils.book_append_sheet(wb, sheet, 'Vendor Ledger');
      XLSX.writeFile(wb, `Vendor_Ledger_${ledgerVendor.replace(/[^a-z0-9]+/gi, '_')}.xlsx`);
    };
    return (
      <div className="space-y-5 animate-in fade-in duration-300 pb-16">
        <header className="flex flex-wrap items-center gap-3">
          <button type="button" aria-label="Back to Vendors" onClick={() => setLedgerVendor(null)}
            className="p-2 hover:bg-slate-100 rounded-lg text-slate-500"><ArrowLeft size={20} /></button>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">{ledgerVendor}</h1>
            <p className="text-slate-500 text-sm">
              Vendor ledger · balance owed ties to Accounts Payable
              {summary?.vendor.phone ? ` · ${summary.vendor.phone}` : ''}
              {summary?.vendor.email ? ` · ${summary.vendor.email}` : ''}
            </p>
          </div>
          <div className="ml-auto flex gap-2 print:hidden">
            <button type="button" onClick={exportExcel}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl text-sm">
              <FileDown size={16} /> Export Excel
            </button>
            <button type="button" onClick={() => window.print()}
              className="flex items-center gap-1.5 px-4 py-2.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl text-sm">
              <Printer size={16} /> Print
            </button>
          </div>
        </header>

        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          {[
            ['Balance due', formatCurrency(summary?.openBalance || 0)],
            ['Overdue', formatCurrency(summary?.overdue || 0)],
            ['Total billed', formatCurrency(summary?.totalBilled || 0)],
            ['Total paid', formatCurrency(summary?.totalPaid || 0)],
          ].map(([label, value]) => (
            <div key={label} className="glass-card p-5">
              <p className={labelCls}>{label}</p>
              <p className="text-2xl font-bold text-slate-900">{value}</p>
            </div>
          ))}
        </div>

        <div className="glass-card p-4 flex flex-wrap gap-3 print:hidden">
          <div>
            <label className={labelCls}>From</label>
            <input type="date" className={inputCls} value={from} onChange={e => setFrom(e.target.value)} />
          </div>
          <div>
            <label className={labelCls}>To</label>
            <input type="date" className={inputCls} value={to} onChange={e => setTo(e.target.value)} />
          </div>
          {(from || to) && (
            <button type="button" onClick={() => { setFrom(''); setTo(''); }}
              className="self-end px-4 py-2.5 text-sm font-bold text-slate-500 hover:text-rose-600">
              Clear
            </button>
          )}
        </div>

        <div className="glass-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200">
                  {['Date', 'Type', 'Reference', 'Category / Item summary', 'Debit (paid)', 'Credit (billed)', 'Running Balance'].map(h => (
                    <th key={h} className={cn('px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest',
                      h.includes('Debit') || h.includes('Credit') || h.includes('Balance') ? 'text-right' : '')}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entries.map((e, i) => (
                  <tr key={`${e.expenseId}-${e.type}-${i}`}
                    onClick={() => navigate(`/expenses?tab=bills&expense=${e.expenseId}`)}
                    className="hover:bg-violet-50/50 cursor-pointer">
                    <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">{e.date}</td>
                    <td className="px-4 py-3 text-sm font-semibold text-slate-700 whitespace-nowrap">{e.type}</td>
                    <td className="px-4 py-3 text-sm text-slate-500">{e.reference}</td>
                    <td className="px-4 py-3 text-sm text-slate-600">{e.summary}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{e.debit ? formatCurrency(e.debit) : '—'}</td>
                    <td className="px-4 py-3 text-right text-slate-700">{e.credit ? formatCurrency(e.credit) : '—'}</td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(e.runningBalance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {entries.length === 0 && (
            <p className="py-14 text-center text-slate-400 font-medium">
              No transactions for this vendor in the selected period.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ---- vendor list ---------------------------------------------------------
  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <Building2 size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Vendors</h1>
            <p className="text-slate-500 text-sm">
              Total payable {formatCurrency(totalPayable)} · click a vendor for its ledger.
              {' '}<Link to="/expenses?tab=bills" className="font-bold text-violet-600 hover:text-violet-700">Open Bills</Link>
            </p>
            {isCashier && <p className="text-slate-400 text-xs mt-0.5">View only — vendors are managed by the admin.</p>}
          </div>
        </div>
        {!isCashier && (
          <button type="button" onClick={() => setEditing(blankVendor())}
            className="ml-auto flex items-center gap-2 px-6 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl shadow-lg shadow-violet-600/20 text-sm">
            <Plus size={18} /> New Vendor
          </button>
        )}
      </header>

      <div className="glass-card p-4">
        <div className="relative">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search vendor, phone, email…"
            className="w-full pl-12 pr-4 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-violet-500/30" />
        </div>
      </div>

      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                {['Vendor', 'Contact', 'Open Balance', 'Overdue', 'Last Bill', 'Last Payment', 'Status', ''].map(h => (
                  <th key={h} className={cn('px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest',
                    (h === 'Open Balance' || h === 'Overdue') && 'text-right')}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map(s => (
                <tr key={s.vendor.id} onClick={() => setLedgerVendor(s.vendor.name)}
                  className="hover:bg-violet-50/50 cursor-pointer">
                  <td className="px-4 py-3">
                    <span className="block font-bold text-slate-900">{s.vendor.name}</span>
                    <span className="block text-xs text-slate-400">
                      {s.vendor.terms} · {s.transactionCount} transaction(s)
                    </span>
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-600">
                    {s.vendor.phone || s.vendor.email || s.vendor.address || '—'}
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(s.openBalance)}</td>
                  <td className={cn('px-4 py-3 text-right font-bold', s.overdue > 0 ? 'text-rose-600' : 'text-slate-400')}>
                    {formatCurrency(s.overdue)}
                  </td>
                  <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">{s.lastBillDate || '—'}</td>
                  <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">{s.lastPaymentDate || '—'}</td>
                  <td className="px-4 py-3">
                    <span className={cn('px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest',
                      s.vendor.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                      {s.vendor.active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                    {!isCashier && (
                      <div className="flex items-center justify-end gap-1">
                        <button type="button" title="Edit vendor" disabled={busy}
                          onClick={() => setEditing({ ...s.vendor })}
                          className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600">
                          <Edit2 size={17} />
                        </button>
                        <button type="button" disabled={busy}
                          onClick={() => toggleActive(s.vendor)}
                          className="px-3 py-2 text-xs font-bold rounded-lg bg-white border border-slate-300 text-slate-600 hover:border-amber-400">
                          {s.vendor.active ? 'Deactivate' : 'Reactivate'}
                        </button>
                        <button type="button" title="Delete vendor" disabled={busy}
                          onClick={() => deleteVendor(s.vendor)}
                          className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                          <Trash2 size={17} />
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length === 0 && (
          <p className="py-14 text-center text-slate-400 font-medium px-6">
            No vendors yet. Vendors from existing bills appear here automatically,
            or create one with New Vendor.
          </p>
        )}
      </div>

      {editing && !isCashier && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-start justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl w-full max-w-2xl shadow-2xl overflow-hidden my-6">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <h2 className="text-xl font-bold text-slate-900">
                {(vendors || []).some(v => v.id === editing.id) ? 'Edit vendor' : 'New vendor'}
              </h2>
              <button type="button" aria-label="Close" onClick={() => setEditing(null)}
                className="p-2 hover:bg-slate-100 rounded-xl text-slate-400"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls}>Vendor name *</label>
                  <input className={inputCls} value={editing.name} autoFocus
                    onChange={e => setEditing({ ...editing, name: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Phone</label>
                  <input className={inputCls} value={editing.phone}
                    onChange={e => setEditing({ ...editing, phone: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Email</label>
                  <input className={inputCls} value={editing.email}
                    onChange={e => setEditing({ ...editing, email: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Default terms</label>
                  <select className={inputCls} value={editing.terms}
                    onChange={e => setEditing({ ...editing, terms: e.target.value })}>
                    {['Due on receipt', 'Net 15', 'Net 30', 'Net 60'].map(t => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                </div>
                <div className="md:col-span-2">
                  <label className={labelCls}>Address</label>
                  <input className={inputCls} value={editing.address}
                    onChange={e => setEditing({ ...editing, address: e.target.value })} />
                </div>
                <div className="md:col-span-2">
                  <label className={labelCls}>Notes</label>
                  <input className={inputCls} value={editing.notes}
                    onChange={e => setEditing({ ...editing, notes: e.target.value })} />
                </div>
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setEditing(null)}
                  className="flex-1 h-12 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl">
                  Cancel
                </button>
                <button type="button" disabled={busy} onClick={saveVendor}
                  className="flex-1 h-12 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl disabled:opacity-50">
                  {busy ? 'Saving…' : 'Save vendor'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Vendors;

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock, Edit2, Pause, Play, Plus, Repeat, Trash2, X, Zap,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import VendorSelect from '../vendors/VendorSelect';
import type { ActorMeta } from '../../lib/financeAccounts';
import { inventoryItemOptions } from '../../lib/inventoryPurchaseService';
import { parseAccrual } from '../../lib/accrual';
import {
  collectExistingKeys, frequencyLabel, nextOccurrenceDate, templateEnded,
  templateTotal, type RecurringFrequency, type RecurringTemplate,
} from '../../lib/recurring';
import {
  deleteAccrualEntry, generateDueRecurring, loadTemplates,
  removePendingAccruals, saveTemplates,
} from '../../lib/recurringService';

// Recurring bills (QBO/Xero style): templates auto-create a normal bill on
// each schedule date (catch-up on app load). Accrual: expense on bill date,
// AP credited, payment only reduces AP/cash; item lines capitalise to
// inventory. Optional period-end accrual for bills arriving after the period.

const inputCls = 'px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 w-full';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';
const todayStr = () => new Date().toISOString().slice(0, 10);
const TERMS_DAYS: Record<string, number> = {
  'Due on receipt': 0, 'Net 15': 15, 'Net 30': 30, 'Net 60': 60,
};

interface Props {
  shopId: string;
  isCashier: boolean;
  categories: string[];
  products: any[];
  expenses: any[];
  buildActor: () => ActorMeta;
}

const blankTemplate = (): RecurringTemplate => ({
  id: crypto.randomUUID(), name: '', vendor: '',
  categoryLines: [{ category: 'Rent', description: '', amount: 0 }],
  itemLines: [], frequency: 'monthly', interval: 1,
  startDate: todayStr(), endType: 'never', dueDays: 30, terms: 'Net 30',
  memo: '', active: true, accrueAtPeriodEnd: false,
  createdAt: new Date().toISOString(),
});

const RecurringPanel: React.FC<Props> = ({
  shopId, isCashier, categories, products, expenses, buildActor,
}) => {
  const [templates, setTemplates] = useState<RecurringTemplate[] | null>(null);
  const [editing, setEditing] = useState<RecurringTemplate | null>(null);
  const [busy, setBusy] = useState(false);
  const ranRef = useRef(false);

  const existing = useMemo(() => collectExistingKeys(expenses), [expenses]);
  const itemOptions = useMemo(() => inventoryItemOptions(products), [products]);
  const pendingAccruals = useMemo(() => expenses
    .map(e => ({ expense: e, accrual: parseAccrual(e.description) }))
    .filter(x => x.accrual && x.accrual.kind === 'accrual'
      && !existing.reversalKeys.has(x.accrual.key)
      && !existing.billKeys.has(x.accrual.key)),
  [expenses, existing]);

  const reload = useCallback(async () => {
    try {
      setTemplates(await loadTemplates(shopId));
    } catch (e: any) {
      toast.error(friendlyError(e, 'Recurring bills could not be loaded.'));
      setTemplates([]);
    }
  }, [shopId]);

  // Auto-create due bills when the Expenses area opens (admin only; the
  // app-wide runner in Layout covers other screens).
  useEffect(() => {
    void reload();
    if (isCashier || ranRef.current || !navigator.onLine) return;
    ranRef.current = true;
    generateDueRecurring({ shopId, actor: buildActor() })
      .then(r => {
        if (r.billsCreated > 0) {
          toast.success(`Recurring: ${r.billsCreated} bill(s) auto-created — ${r.createdNames.join(', ')}`);
        }
        if (r.accrualsCreated > 0) {
          toast.success(`Recurring: ${r.accrualsCreated} period-end accrual(s) recorded to Accrued Expenses.`);
        }
      })
      .catch(e => toast.error(friendlyError(e, 'Recurring bills check failed.'), { duration: 8000 }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shopId]);

  const persist = async (next: RecurringTemplate[]) => {
    await saveTemplates(shopId, next);
    setTemplates(next);
  };

  const saveTemplate = async () => {
    if (!editing || busy) return;
    const t: RecurringTemplate = {
      ...editing,
      name: editing.name.trim(), vendor: editing.vendor.trim(),
      categoryLines: editing.categoryLines.filter(l => l.category && l.amount > 0),
      itemLines: editing.itemLines.filter(l => l.productId && l.qty > 0),
      dueDays: TERMS_DAYS[editing.terms] ?? editing.dueDays,
    };
    if (!t.name) { toast.error('Template name is required (e.g. Shop Rent).'); return; }
    if (!t.vendor) { toast.error('Vendor is required.'); return; }
    if (t.categoryLines.length === 0 && t.itemLines.length === 0) {
      toast.error('Add at least one Category line or Item line.'); return;
    }
    const total = templateTotal(t);
    if (!(total > 0) || Math.abs(total - Math.round(total)) > 0.01) {
      toast.error(`Recurring bill total must be whole rupees above 0 (currently Rs ${total}).`); return;
    }
    if (t.endType === 'date' && (!t.endDate || t.endDate < t.startDate)) {
      toast.error('End date must be on/after the first bill date.'); return;
    }
    if (t.endType === 'occurrences' && !(Number(t.maxOccurrences) > 0)) {
      toast.error('Enter how many bills to create.'); return;
    }
    setBusy(true);
    try {
      const isNew = !(templates || []).some(x => x.id === t.id);
      if (!isNew) await removePendingAccruals(shopId, t.id);
      const next = isNew
        ? [...(templates || []), t]
        : (templates || []).map(x => (x.id === t.id ? t : x));
      await persist(next);
      setEditing(null);
      toast.success(isNew ? `Recurring bill "${t.name}" created.` : `Recurring bill "${t.name}" updated.`);
      const r = await generateDueRecurring({ shopId, actor: buildActor() });
      if (r.billsCreated > 0) {
        toast.success(`Auto-created ${r.billsCreated} due bill(s): ${r.createdNames.join(', ')} — see Bills tab.`);
      }
      if (r.accrualsCreated > 0) {
        toast.success(`${r.accrualsCreated} period-end accrual(s) recorded to Accrued Expenses.`);
      }
    } catch (e: any) {
      toast.error(friendlyError(e, 'The recurring bill could not be saved.'), { duration: 8000 });
    } finally { setBusy(false); }
  };

  const togglePause = async (t: RecurringTemplate) => {
    if (busy) return;
    setBusy(true);
    try {
      if (t.active) {
        const removed = await removePendingAccruals(shopId, t.id);
        await persist((templates || []).map(x => (x.id === t.id ? { ...x, active: false } : x)));
        toast.success(`"${t.name}" paused. No further bills will auto-create.`
          + (removed ? ` ${removed} pending accrual(s) reversed.` : ''));
      } else {
        await persist((templates || []).map(x => (x.id === t.id ? { ...x, active: true } : x)));
        const r = await generateDueRecurring({ shopId, actor: buildActor() });
        toast.success(`"${t.name}" resumed.`
          + (r.billsCreated ? ` ${r.billsCreated} due bill(s) auto-created.` : ''));
      }
    } catch (e: any) {
      toast.error(friendlyError(e, 'The recurring bill could not be updated.'));
    } finally { setBusy(false); }
  };

  const deleteTemplate = async (t: RecurringTemplate) => {
    if (busy) return;
    if (!window.confirm(
      `Delete recurring bill "${t.name}"?\nFuture bills will not auto-create. `
      + 'Bills already created stay as normal bills; any pending period-end accrual is reversed.')) return;
    setBusy(true);
    try {
      const removed = await removePendingAccruals(shopId, t.id);
      await persist((templates || []).filter(x => x.id !== t.id));
      toast.success(`"${t.name}" deleted.`
        + (removed ? ` ${removed} pending accrual(s) reversed.` : ''));
    } catch (e: any) {
      toast.error(friendlyError(e, 'The recurring bill could not be deleted.'));
    } finally { setBusy(false); }
  };

  const createNextNow = async (t: RecurringTemplate) => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await generateDueRecurring({
        shopId, actor: buildActor(), forceNextTemplateId: t.id,
      });
      toast.success(r.billsCreated > 0
        ? `Bill created: ${r.createdNames.join(', ')} — see Bills tab.`
        : 'No next bill to create (schedule finished or already created).');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The bill could not be created.'), { duration: 8000 });
    } finally { setBusy(false); }
  };

  const removeAccrual = async (expenseId: string, label: string) => {
    if (busy) return;
    if (!window.confirm(
      `Delete accrual "${label}"?\nIts expense leaves that period's P&L and Accrued Expenses is reduced. `
      + 'It will regenerate on the next check if the template is still active.')) return;
    setBusy(true);
    try {
      await deleteAccrualEntry(shopId, expenseId);
      toast.success('Accrual deleted: expense and Accrued Expenses reversed.');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The accrual could not be deleted.'));
    } finally { setBusy(false); }
  };

  if (templates === null) {
    return <div className="glass-card p-8 text-center text-slate-500">Loading recurring bills…</div>;
  }

  const today = todayStr();
  const soonLimit = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Repeat size={20} /> Recurring bills
          </h2>
          <p className="text-sm text-slate-500">
            Auto-created on the schedule date (catch-up if the app was closed). Expense hits
            P&amp;L on the bill date, payable in Accounts Payable until paid.
          </p>
          {isCashier && <p className="text-xs text-slate-400 mt-0.5">View only — recurring bills are managed by the admin.</p>}
        </div>
        {!isCashier && (
          <button type="button" onClick={() => setEditing(blankTemplate())}
            className="ml-auto flex items-center gap-2 px-5 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm">
            <Plus size={17} /> New recurring bill
          </button>
        )}
      </div>

      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                {['Name / Vendor', 'Frequency', 'Next bill', 'Last created', 'Amount', 'Status', ''].map(h => (
                  <th key={h} className={cn('px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest',
                    h === 'Amount' && 'text-right')}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {templates.map(t => {
                const last = existing.lastBillDateByTemplate.get(t.id);
                const next = nextOccurrenceDate(t, last || undefined);
                const ended = templateEnded(t, existing, today);
                const status = !t.active ? 'Paused' : ended ? 'Ended' : 'Active';
                const dueSoon = t.active && !ended && next !== null && next <= soonLimit;
                return (
                  <tr key={t.id} className={cn('hover:bg-violet-50/50', dueSoon && 'bg-amber-50/70')}>
                    <td className="px-4 py-3">
                      <span className="block font-bold text-slate-900">{t.name}</span>
                      <span className="block text-xs text-slate-500">
                        {t.vendor}
                        {t.accrueAtPeriodEnd && (
                          <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">
                            Accrue at period end
                          </span>
                        )}
                        {t.itemLines.length > 0 && (
                          <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">Items</span>
                        )}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-600 whitespace-nowrap">
                      {frequencyLabel(t)}
                      <span className="block text-xs text-slate-400">from {t.startDate} · {t.terms}</span>
                    </td>
                    <td className="px-4 py-3 text-sm whitespace-nowrap">
                      {ended || !next
                        ? <span className="text-slate-400">—</span>
                        : (
                          <span className={cn('font-semibold', dueSoon ? 'text-amber-700' : 'text-slate-700')}>
                            {next}{dueSoon && next >= today ? ' · due soon' : ''}
                          </span>
                        )}
                    </td>
                    <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">
                      {last || 'Not yet'}
                      {existing.billCountByTemplate.get(t.id)
                        ? <span className="block text-xs text-slate-400">{existing.billCountByTemplate.get(t.id)} created</span>
                        : null}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(templateTotal(t))}</td>
                    <td className="px-4 py-3">
                      <span className={cn('px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest',
                        status === 'Active' ? 'bg-emerald-100 text-emerald-700'
                          : status === 'Paused' ? 'bg-amber-100 text-amber-700'
                            : 'bg-slate-100 text-slate-500')}>
                        {status}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      {!isCashier && (
                        <div className="flex items-center justify-end gap-1">
                          {t.active && !ended && (
                            <button type="button" title="Create next bill now" disabled={busy}
                              onClick={() => createNextNow(t)}
                              className="flex items-center gap-1 px-3 py-2 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg disabled:opacity-50">
                              <Zap size={14} /> Create now
                            </button>
                          )}
                          <button type="button" title={t.active ? 'Pause' : 'Resume'} disabled={busy}
                            onClick={() => togglePause(t)}
                            className="p-2 hover:bg-amber-50 rounded-lg text-slate-400 hover:text-amber-600">
                            {t.active ? <Pause size={17} /> : <Play size={17} />}
                          </button>
                          <button type="button" title="Edit" disabled={busy}
                            onClick={() => setEditing(JSON.parse(JSON.stringify(t)))}
                            className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600">
                            <Edit2 size={17} />
                          </button>
                          <button type="button" title="Delete" disabled={busy}
                            onClick={() => deleteTemplate(t)}
                            className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                            <Trash2 size={17} />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {templates.length === 0 && (
          <div className="py-14 text-center px-6">
            <CalendarClock className="mx-auto text-slate-300" size={36} />
            <p className="text-slate-400 font-medium mt-3">
              No recurring bills yet. Create one for rent, utilities, internet — it will
              auto-create the bill on each schedule date.
            </p>
          </div>
        )}
      </div>

      {pendingAccruals.length > 0 && (
        <section className="glass-card overflow-hidden">
          <h3 className="px-5 py-4 font-bold text-slate-900 border-b border-slate-100">
            Pending period-end accruals
            <span className="ml-2 text-xs font-semibold text-slate-400">
              expense already in P&amp;L · liability in Accrued Expenses · reverses when the bill arrives
            </span>
          </h3>
          <ul className="divide-y divide-slate-100">
            {pendingAccruals.map(({ expense, accrual }) => (
              <li key={expense.id} className="px-5 py-3 flex items-center gap-3 text-sm text-slate-600">
                <span>
                  <b className="text-slate-900">{accrual!.templateName}</b>
                  {' '}— {formatCurrency(Number(expense.amount) || 0)} accrued {(expense.expenseDate || '').slice(0, 10)},
                  bill due {accrual!.occurrenceDate} ({accrual!.vendor})
                </span>
                {!isCashier && (
                  <button type="button" title="Delete accrual" disabled={busy}
                    onClick={() => removeAccrual(expense.id, accrual!.templateName)}
                    className="ml-auto p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                    <Trash2 size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {editing && !isCashier && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-start justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-3xl w-full max-w-3xl shadow-2xl overflow-hidden my-6">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <h2 className="text-xl font-bold text-slate-900">
                  {(templates || []).some(x => x.id === editing.id) ? 'Edit recurring bill' : 'New recurring bill'}
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  The bill auto-creates on each schedule date. Set the first bill date to today
                  to see it appear in the Bills tab immediately.
                </p>
              </div>
              <button type="button" aria-label="Close" onClick={() => setEditing(null)}
                className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 shrink-0"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div>
                  <label className={labelCls}>Template name</label>
                  <input className={inputCls} value={editing.name} autoFocus
                    placeholder="e.g. Shop Rent, Electricity, Internet"
                    onChange={e => setEditing({ ...editing, name: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Vendor</label>
                  <VendorSelect className={inputCls} value={editing.vendor}
                    placeholder="Select vendor…"
                    onChange={vendor => setEditing({ ...editing, vendor })} />
                </div>
                <div>
                  <label className={labelCls}>Frequency</label>
                  <div className="flex gap-2">
                    <select className={inputCls} value={editing.frequency}
                      onChange={e => setEditing({ ...editing, frequency: e.target.value as RecurringFrequency })}>
                      <option value="weekly">Weekly</option>
                      <option value="monthly">Monthly</option>
                      <option value="quarterly">Quarterly</option>
                      <option value="yearly">Yearly</option>
                    </select>
                    <input className={inputCls} type="number" min="1" step="1" title="Every N periods"
                      value={editing.interval}
                      onChange={e => setEditing({ ...editing, interval: Math.max(1, Number(e.target.value) || 1) })} />
                  </div>
                  <p className="text-xs text-slate-400 mt-1">Every {editing.interval} period(s) — {frequencyLabel(editing)}</p>
                </div>
                <div>
                  <label className={labelCls}>First bill date</label>
                  <input className={inputCls} type="date" value={editing.startDate}
                    onChange={e => setEditing({ ...editing, startDate: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Ends</label>
                  <select className={inputCls} value={editing.endType}
                    onChange={e => setEditing({ ...editing, endType: e.target.value as RecurringTemplate['endType'] })}>
                    <option value="never">Never</option>
                    <option value="date">On end date</option>
                    <option value="occurrences">After N bills</option>
                  </select>
                </div>
                {editing.endType === 'date' && (
                  <div>
                    <label className={labelCls}>End date</label>
                    <input className={inputCls} type="date" value={editing.endDate || ''}
                      onChange={e => setEditing({ ...editing, endDate: e.target.value })} />
                  </div>
                )}
                {editing.endType === 'occurrences' && (
                  <div>
                    <label className={labelCls}>Number of bills</label>
                    <input className={inputCls} type="number" min="1" step="1"
                      value={editing.maxOccurrences || ''}
                      onChange={e => setEditing({ ...editing, maxOccurrences: Number(e.target.value) || undefined })} />
                  </div>
                )}
                <div>
                  <label className={labelCls}>Terms (due date)</label>
                  <select className={inputCls} value={editing.terms}
                    onChange={e => setEditing({
                      ...editing, terms: e.target.value,
                      dueDays: TERMS_DAYS[e.target.value] ?? editing.dueDays,
                    })}>
                    {Object.keys(TERMS_DAYS).map(term => <option key={term} value={term}>{term}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Memo</label>
                  <input className={inputCls} value={editing.memo}
                    placeholder="Shown on each generated bill"
                    onChange={e => setEditing({ ...editing, memo: e.target.value })} />
                </div>
              </div>

              <label className="flex items-start gap-3 bg-teal-50/70 border border-teal-200 rounded-2xl p-4 cursor-pointer">
                <input type="checkbox" className="mt-1" checked={editing.accrueAtPeriodEnd}
                  onChange={e => setEditing({ ...editing, accrueAtPeriodEnd: e.target.checked })} />
                <span>
                  <span className="block font-bold text-slate-900 text-sm">Accrue at period end (accrual accounting)</span>
                  <span className="block text-xs text-slate-500 mt-0.5">
                    For bills arriving after the period (e.g. December utilities billed 5 January):
                    expense is recorded at period-end against Accrued Expenses, then reversed when
                    the bill auto-creates — counted once, in the correct period.
                  </span>
                </span>
              </label>

              <section>
                <h3 className="font-bold text-slate-900 mb-2">Category details
                  <span className="text-xs font-semibold text-slate-400"> — expense accounts, hit P&amp;L on bill date</span>
                </h3>
                <div className="space-y-2">
                  {editing.categoryLines.map((line, i) => (
                    <div key={i} className="grid grid-cols-[1fr_1fr_140px_36px] gap-2">
                      <select className={inputCls} value={line.category}
                        onChange={e => setEditing({
                          ...editing,
                          categoryLines: editing.categoryLines.map((l, j) => (j === i ? { ...l, category: e.target.value } : l)),
                        })}>
                        {[...new Set([line.category, ...categories])].filter(Boolean).map(c => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                      <input className={inputCls} value={line.description} placeholder="Description"
                        onChange={e => setEditing({
                          ...editing,
                          categoryLines: editing.categoryLines.map((l, j) => (j === i ? { ...l, description: e.target.value } : l)),
                        })} />
                      <input className={inputCls} type="number" min="0" step="1" value={line.amount || ''}
                        placeholder="Amount"
                        onChange={e => setEditing({
                          ...editing,
                          categoryLines: editing.categoryLines.map((l, j) => (j === i ? { ...l, amount: Number(e.target.value) || 0 } : l)),
                        })} />
                      <button type="button" aria-label="Remove line"
                        onClick={() => setEditing({
                          ...editing, categoryLines: editing.categoryLines.filter((_, j) => j !== i),
                        })}
                        className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  ))}
                </div>
                <button type="button"
                  onClick={() => setEditing({
                    ...editing,
                    categoryLines: [...editing.categoryLines, { category: categories[0] || 'Miscellaneous', description: '', amount: 0 }],
                  })}
                  className="mt-2 text-sm font-bold text-violet-600 hover:text-violet-700">
                  + Add category line
                </button>
              </section>

              <section>
                <h3 className="font-bold text-slate-900 mb-2">Item details
                  <span className="text-xs font-semibold text-slate-400"> — stock purchase, capitalised to inventory (not expense)</span>
                </h3>
                {itemOptions.length === 0
                  ? <p className="text-sm text-slate-400">No inventory items yet — create items in Inventory Items or inside a Bill first.</p>
                  : (
                    <>
                      <div className="space-y-2">
                        {editing.itemLines.map((line, i) => (
                          <div key={i} className="grid grid-cols-[1fr_1fr_100px_100px_36px] gap-2">
                            <select className={inputCls} value={line.productId}
                              onChange={e => {
                                const opt = itemOptions.find(o => o.id === e.target.value);
                                setEditing({
                                  ...editing,
                                  itemLines: editing.itemLines.map((l, j) => (j === i
                                    ? { ...l, productId: e.target.value, name: opt?.name || '', unit: opt?.unit || 'kg' }
                                    : l)),
                                });
                              }}>
                              <option value="">Select item…</option>
                              {itemOptions.map(o => (
                                <option key={o.id} value={o.id}>{o.name} ({o.unit})</option>
                              ))}
                            </select>
                            <input className={inputCls} value={line.description || ''} placeholder="Description"
                              onChange={e => setEditing({
                                ...editing,
                                itemLines: editing.itemLines.map((l, j) => (j === i ? { ...l, description: e.target.value } : l)),
                              })} />
                            <input className={inputCls} type="number" min="0" step="any" value={line.qty || ''}
                              placeholder={`Qty (${line.unit})`}
                              onChange={e => setEditing({
                                ...editing,
                                itemLines: editing.itemLines.map((l, j) => (j === i ? { ...l, qty: Number(e.target.value) || 0 } : l)),
                              })} />
                            <input className={inputCls} type="number" min="0" step="any" value={line.rate || ''}
                              placeholder="Rate"
                              onChange={e => setEditing({
                                ...editing,
                                itemLines: editing.itemLines.map((l, j) => (j === i ? { ...l, rate: Number(e.target.value) || 0 } : l)),
                              })} />
                            <button type="button" aria-label="Remove item line"
                              onClick={() => setEditing({
                                ...editing, itemLines: editing.itemLines.filter((_, j) => j !== i),
                              })}
                              className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                              <Trash2 size={16} />
                            </button>
                          </div>
                        ))}
                      </div>
                      <button type="button"
                        onClick={() => setEditing({
                          ...editing,
                          itemLines: [...editing.itemLines, { productId: '', name: '', unit: 'kg', qty: 0, rate: 0 }],
                        })}
                        className="mt-2 text-sm font-bold text-violet-600 hover:text-violet-700">
                        + Add item line
                      </button>
                    </>
                  )}
              </section>

              <div className="flex items-center justify-between border-t border-slate-100 pt-4">
                <span className="text-sm font-semibold text-slate-500">
                  Bill total each occurrence
                </span>
                <span className="text-2xl font-extrabold text-slate-900">
                  {formatCurrency(templateTotal(editing))}
                </span>
              </div>
              <div className="flex gap-3">
                <button type="button" onClick={() => setEditing(null)}
                  className="flex-1 h-12 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl">
                  Cancel
                </button>
                <button type="button" disabled={busy} onClick={saveTemplate}
                  className="flex-1 h-12 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl disabled:opacity-50">
                  {busy ? 'Saving…' : 'Save recurring bill'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default RecurringPanel;

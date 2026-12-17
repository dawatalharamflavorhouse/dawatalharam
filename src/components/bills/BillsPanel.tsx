import React, { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Plus, X, Search, Trash2, Edit2, ChevronDown, ChevronUp, AlertTriangle } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { db, type ExpenseRow, type FinanceAccountRow } from '../../lib/db';
import { buildActorMeta } from '../../lib/actor';
import { formatCurrency, cn } from '../../lib/utils';
import { recordPayout, reverseFinanceTransaction, type ActorMeta } from '../../lib/financeAccounts';
import { validateBillEdit } from '../../lib/editDelete';
import { serializeBill, toBill, type Bill } from '../../lib/bills';
import InventoryPurchaseFields, {
  emptyPurchaseLine, purchaseDraftTotal, type PurchaseLineDraft,
} from '../inventory/InventoryPurchaseFields';
import {
  adjustInventoryBill, inventoryItemOptions, recordInventoryPurchase, reverseInventoryPurchase,
} from '../../lib/inventoryPurchaseService';
import { purchaseSummary } from '../../lib/inventory';
import { friendlyError } from '../../lib/errors';

// Bills = Accounts Payable. Expense is recognised once on the bill date
// (accrual); payments reduce payable + cash/bank only, never P&L again.

const inputCls = 'w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-400';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest';

const statusCls: Record<Bill['status'], string> = {
  'Unpaid': 'bg-amber-100 text-amber-700',
  'Partially Paid': 'bg-blue-100 text-blue-700',
  'Paid': 'bg-emerald-100 text-emerald-700',
  'Overdue': 'bg-rose-100 text-rose-700',
};

const todayStr = () => new Date().toISOString().slice(0, 10);

const BillsPanel: React.FC<{
  expenses: ExpenseRow[];
  accounts: FinanceAccountRow[];
  categories: string[];
  isCashier: boolean;
  products: any[];
}> = ({ expenses, accounts, categories, isCashier, products }) => {
  const { shopId, currentUser, userRole } = useAuth();
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [showAdd, setShowAdd] = useState(false);
  const [payFor, setPayFor] = useState<Bill | null>(null);
  const [editingBill, setEditingBill] = useState<Bill | null>(null);
  const [editPayment, setEditPayment] = useState<{ bill: Bill; payment: Bill['data']['payments'][number] } | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    vendor: '', billDate: todayStr(), dueDate: '', category: 'Utilities',
    description: '', amount: '', kind: 'expense' as 'expense' | 'inventory',
  });
  const inventoryItems = useMemo(() => inventoryItemOptions(products), [products]);
  const [purchaseLines, setPurchaseLines] = useState<PurchaseLineDraft[]>([]);
  const [pay, setPay] = useState({ amount: '', accountId: '', date: todayStr(), note: '' });

  const bills = useMemo(() => {
    const list = expenses.map(e => toBill(e)).filter((b): b is Bill => !!b);
    return list.sort((a, b) => {
      const openDiff = Number(a.balance <= 0) - Number(b.balance <= 0);
      if (openDiff !== 0) return openDiff;
      return (a.data.dueDate || '9999').localeCompare(b.data.dueDate || '9999');
    });
  }, [expenses]);

  const filtered = bills.filter(b =>
    (statusFilter === 'all' || b.status === statusFilter)
    && (!search.trim()
      || b.data.vendor.toLowerCase().includes(search.toLowerCase())
      || b.data.description.toLowerCase().includes(search.toLowerCase())
      || b.category.toLowerCase().includes(search.toLowerCase())));

  const totalPayable = bills.reduce((acc, b) => acc + Math.max(0, b.balance), 0);
  const overdueTotal = bills.filter(b => b.status === 'Overdue')
    .reduce((acc, b) => acc + Math.max(0, b.balance), 0);
  const openCount = bills.filter(b => b.balance > 0).length;

  const buildActor = (): ActorMeta => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
      actorName: raw.actorName,
    };
  };

  const openEdit = (bill: Bill) => {
    setEditingBill(bill);
    setForm({
      vendor: bill.data.vendor, billDate: bill.billDate.slice(0, 10),
      dueDate: bill.data.dueDate || '', category: bill.category,
      description: bill.data.description || '', amount: String(bill.total),
      kind: bill.data.kind === 'inventory' ? 'inventory' : 'expense',
    });
    setPurchaseLines((bill.data.purchaseLines || []).map(l => ({
      productId: l.productId, qty: String(l.qty), rate: String(l.rate),
    })));
    setShowAdd(true);
  };

  const closeBillForm = () => {
    setShowAdd(false);
    setEditingBill(null);
    setForm({ vendor: '', billDate: todayStr(), dueDate: '', category: 'Utilities', description: '', amount: '', kind: 'expense' });
    setPurchaseLines([]);
  };

  const updateBill = async () => {
    if (!shopId || !editingBill || saving) return;
    const bill = editingBill;
    if (!form.vendor.trim()) { toast.error('Vendor / payee is required.'); return; }
    if (!form.billDate) { toast.error('Bill date is required.'); return; }
    setSaving(true);
    try {
      if (bill.data.kind === 'inventory') {
        const lines = purchaseLines
          .filter(l => l.productId && (parseFloat(l.qty) || 0) > 0)
          .map(l => ({ productId: l.productId, qty: parseFloat(l.qty) || 0, rate: parseFloat(l.rate) || 0 }));
        if (lines.length === 0) { toast.error('Add at least one inventory item with quantity and rate.'); return; }
        const expenseRow = expenses.find(e => e.id === bill.id);
        if (!expenseRow) throw new Error('Bill record not found locally. Refresh and try again.');
        const result = await adjustInventoryBill({
          shopId, actor: buildActor(), expense: expenseRow,
          vendor: form.vendor, description: form.description.trim() || undefined,
          date: form.billDate, dueDate: form.dueDate || form.billDate, lines,
        });
        toast.success(`Bill updated: total ${formatCurrency(result.total)}, paid ${formatCurrency(bill.paid)}, balance ${formatCurrency(Math.max(0, result.total - bill.paid))}. Stock/WAC adjusted.`);
      } else {
        const amount = Number(form.amount);
        if (!Number.isInteger(amount)) { toast.error('Bill amount must be whole rupees.'); return; }
        const invalid = validateBillEdit(amount, bill.paid);
        if (invalid) { toast.error(invalid); return; }
        const updatedData = {
          ...bill.data, vendor: form.vendor.trim(),
          dueDate: form.dueDate || form.billDate,
          description: form.description.trim(),
        };
        const now = new Date().toISOString();
        const billDateIso = new Date(`${form.billDate}T00:00:00`).toISOString();
        const { error } = await supabase.from('expenses')
          .update({
            category: form.category, amount, expenseDate: billDateIso,
            description: serializeBill(updatedData), updatedAt: now,
          })
          .eq('id', bill.id);
        if (error) throw new Error(error.message);
        const local = await db.expenses.get(bill.id);
        if (local) {
          await db.expenses.put({
            ...local, category: form.category, amount, expenseDate: billDateIso,
            description: serializeBill(updatedData), updatedAt: now,
          });
        }
        toast.success(`Bill updated: total ${formatCurrency(amount)}, paid ${formatCurrency(bill.paid)}, balance ${formatCurrency(Math.max(0, amount - bill.paid))}. P&L expense follows the new total/date.`);
      }
      closeBillForm();
    } catch (e: any) {
      toast.error(friendlyError(e, 'The bill could not be updated.'));
    } finally { setSaving(false); }
  };

  const createBill = async () => {
    if (editingBill) { await updateBill(); return; }
    if (!shopId || saving) return;
    if (form.kind === 'inventory') {
      if (!form.vendor.trim()) { toast.error('Vendor / supplier is required.'); return; }
      if (!form.billDate) { toast.error('Bill date is required.'); return; }
      const lines = purchaseLines
        .filter(l => l.productId && (parseFloat(l.qty) || 0) > 0)
        .map(l => ({ productId: l.productId, qty: parseFloat(l.qty) || 0, rate: parseFloat(l.rate) || 0 }));
      if (lines.length === 0) { toast.error('Add at least one inventory item with quantity and rate.'); return; }
      setSaving(true);
      try {
        const result = await recordInventoryPurchase({
          shopId, actor: buildActor(), vendor: form.vendor,
          description: form.description.trim() || undefined,
          date: form.billDate, dueDate: form.dueDate || form.billDate,
          lines, payment: { kind: 'bill' },
        });
        toast.success(`Inventory purchase bill recorded: ${formatCurrency(result.total)} payable to ${form.vendor.trim()}. Stock updated at weighted average cost; no P&L expense.`);
        setShowAdd(false);
        setForm({ vendor: '', billDate: todayStr(), dueDate: '', category: 'Utilities', description: '', amount: '', kind: 'expense' });
        setPurchaseLines([]);
      } catch (e: any) {
        toast.error(friendlyError(e, 'The inventory purchase bill could not be saved.'));
      } finally { setSaving(false); }
      return;
    }
    const amount = Number(form.amount);
    if (!form.vendor.trim()) { toast.error('Vendor / payee is required.'); return; }
    if (!(amount > 0) || !Number.isInteger(amount)) {
      toast.error('Bill amount must be whole rupees above 0.'); return;
    }
    if (!form.billDate) { toast.error('Bill date is required.'); return; }
    setSaving(true);
    try {
      const actor = buildActor();
      const now = new Date().toISOString();
      const billDateIso = new Date(`${form.billDate}T00:00:00`).toISOString();
      const row: ExpenseRow = {
        id: crypto.randomUUID(),
        shopId,
        category: form.category,
        description: serializeBill({
          vendor: form.vendor.trim(),
          dueDate: form.dueDate || form.billDate,
          description: form.description.trim(),
          payments: [],
        }),
        amount,
        expenseDate: billDateIso,
        paidFromAccountId: null,
        createdAtClient: billDateIso,
        createdAt: now,
        updatedAt: now,
        actorName: actor.actorName,
        actorRole: actor.actorRole,
        createdBy: actor.createdBy,
      } as ExpenseRow;
      const { error } = await supabase.from('expenses').insert(row as any);
      if (error) throw new Error(error.message);
      await db.expenses.put(row);
      toast.success(`Bill recorded: ${formatCurrency(amount)} payable to ${form.vendor.trim()}. Expense recognised on ${form.billDate}.`);
      setShowAdd(false);
      setForm({ vendor: '', billDate: todayStr(), dueDate: '', category: 'Utilities', description: '', amount: '', kind: 'expense' });
    } catch (e: any) {
      toast.error(friendlyError(e, 'The bill could not be saved.'));
    } finally { setSaving(false); }
  };

  const openPay = (bill: Bill) => {
    setPayFor(bill);
    setPay({
      amount: String(Math.max(0, bill.balance)),
      accountId: accounts[0]?.id || '',
      date: todayStr(), note: '',
    });
  };

  const recordPayment = async () => {
    if (!shopId || !payFor || saving) return;
    const amount = Number(pay.amount);
    const account = accounts.find(a => a.id === pay.accountId);
    if (!(amount > 0) || !Number.isInteger(amount)) {
      toast.error('Payment amount must be whole rupees above 0.'); return;
    }
    if (amount > payFor.balance) {
      toast.error(`Payment exceeds bill balance ${formatCurrency(payFor.balance)}. Overpayment is not allowed.`);
      return;
    }
    if (!account) { toast.error('Select the cash/bank account to pay from.'); return; }
    if (amount > Math.round(Number(account.balance) || 0)) {
      toast.error(`Insufficient balance in ${account.name} (available: ${formatCurrency(Number(account.balance) || 0)}).`);
      return;
    }
    setSaving(true);
    try {
      // 1) Cash/bank out through the existing finance ledger (payout).
      const { txId } = await recordPayout({
        shopId,
        accountId: account.id,
        amount,
        paidTo: payFor.data.vendor || 'Vendor',
        category: 'supplierPayment',
        description: payFor.data.kind === 'inventory'
          ? `Inventory purchase payment: ${payFor.data.vendor} — ${purchaseSummary(payFor.data.purchaseLines || [])} (bill ${payFor.id.slice(-6).toUpperCase()})`
          : `Bill payment: ${payFor.data.vendor} — ${payFor.data.description || payFor.category} (bill ${payFor.id.slice(-6).toUpperCase()})`,
        notes: pay.note.trim() || null,
        occurredAt: new Date(`${pay.date}T00:00:00`).toISOString(),
        actor: buildActor(),
      });
      // 2) Append to the bill's payment history (payable reduces; no new expense).
      const updatedData = {
        ...payFor.data,
        payments: [...payFor.data.payments, {
          id: crypto.randomUUID(), amount, accountId: account.id,
          accountName: account.name, date: pay.date, note: pay.note.trim(), txId,
        }],
      };
      const now = new Date().toISOString();
      const { error } = await supabase.from('expenses')
        .update({ description: serializeBill(updatedData), updatedAt: now })
        .eq('id', payFor.id);
      if (error) {
        toast.error(`Payment was recorded from ${account.name}, but the bill history could not be updated: ${error.message}. Tell your admin before paying again.`, { duration: 12000 });
        return;
      }
      const local = await db.expenses.get(payFor.id);
      if (local) await db.expenses.put({ ...local, description: serializeBill(updatedData), updatedAt: now });
      const remaining = payFor.balance - amount;
      toast.success(remaining <= 0
        ? `Bill fully paid. ${formatCurrency(amount)} paid from ${account.name}.`
        : `Partial payment recorded. Remaining payable ${formatCurrency(remaining)}.`);
      setPayFor(null);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be recorded.'));
    } finally { setSaving(false); }
  };

  const reversePayment = async (bill: Bill, payment: Bill['data']['payments'][number]) => {
    if (!shopId) throw new Error('Shop not loaded.');
    if (payment.txId) {
      await reverseFinanceTransaction({
        shopId, originalTxId: payment.txId,
        reason: `Bill payment reversed (edit/delete): ${bill.data.vendor} Rs ${payment.amount} on ${payment.date}`,
        actor: buildActor(),
      });
    }
  };

  const deletePayment = async (bill: Bill, payment: Bill['data']['payments'][number]) => {
    if (!shopId || saving) return;
    if (!window.confirm(
      `Delete payment of ${formatCurrency(payment.amount)} on ${payment.date} from ${payment.accountName}?\n`
      + `Cash/bank will be restored and the bill balance will increase by ${formatCurrency(payment.amount)}.`)) return;
    setSaving(true);
    try {
      await reversePayment(bill, payment);
      const updatedData = {
        ...bill.data,
        payments: bill.data.payments.filter(p => p.id !== payment.id),
      };
      const now = new Date().toISOString();
      const { error } = await supabase.from('expenses')
        .update({ description: serializeBill(updatedData), updatedAt: now })
        .eq('id', bill.id);
      if (error) throw new Error(error.message);
      const local = await db.expenses.get(bill.id);
      if (local) await db.expenses.put({ ...local, description: serializeBill(updatedData), updatedAt: now });
      toast.success('Payment deleted: cash/bank restored, payable increased.');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be deleted.'));
    } finally { setSaving(false); }
  };

  const saveEditedPayment = async () => {
    if (!shopId || !editPayment || saving) return;
    const { bill, payment } = editPayment;
    const amount = Number(pay.amount);
    const account = accounts.find(a => a.id === pay.accountId);
    if (!(amount > 0) || !Number.isInteger(amount)) {
      toast.error('Payment amount must be whole rupees above 0.'); return;
    }
    if (amount > bill.balance + payment.amount) {
      toast.error(`Payment cannot exceed bill total ${formatCurrency(bill.total)} (other payments ${formatCurrency(bill.paid - payment.amount)}).`);
      return;
    }
    if (!account) { toast.error('Select the cash/bank account.'); return; }
    if (!window.confirm(
      `Edit payment ${formatCurrency(payment.amount)} (${payment.date}, ${payment.accountName}) `
      + `to ${formatCurrency(amount)} (${pay.date}, ${account.name})? The old payment is reversed and the new one recorded.`)) return;
    setSaving(true);
    try {
      await reversePayment(bill, payment);
      const { txId } = await recordPayout({
        shopId, accountId: account.id, amount,
        paidTo: bill.data.vendor || 'Vendor', category: 'supplierPayment',
        description: bill.data.kind === 'inventory'
          ? `Inventory purchase payment: ${bill.data.vendor} — ${purchaseSummary(bill.data.purchaseLines || [])} (bill ${bill.id.slice(-6).toUpperCase()})`
          : `Bill payment: ${bill.data.vendor} — ${bill.data.description || bill.category} (bill ${bill.id.slice(-6).toUpperCase()})`,
        notes: pay.note.trim() || null,
        occurredAt: new Date(`${pay.date}T00:00:00`).toISOString(),
        actor: buildActor(),
      });
      const updatedData = {
        ...bill.data,
        payments: bill.data.payments.map(p => p.id === payment.id
          ? { ...p, amount, accountId: account.id, accountName: account.name, date: pay.date, note: pay.note.trim(), txId }
          : p),
      };
      const now = new Date().toISOString();
      const { error } = await supabase.from('expenses')
        .update({ description: serializeBill(updatedData), updatedAt: now })
        .eq('id', bill.id);
      if (error) throw new Error(error.message);
      const local = await db.expenses.get(bill.id);
      if (local) await db.expenses.put({ ...local, description: serializeBill(updatedData), updatedAt: now });
      toast.success('Payment updated: old payment reversed, new payment recorded.');
      setEditPayment(null);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be edited.'));
    } finally { setSaving(false); }
  };

  const deleteBill = async (bill: Bill) => {
    if (!shopId || saving) return;
    const isInventory = bill.data.kind === 'inventory';
    const paymentsNote = bill.data.payments.length > 0
      ? `\n\n${bill.data.payments.length} payment(s) totalling ${formatCurrency(bill.paid)} will be reversed first `
        + `(${bill.data.payments.map(p => `${formatCurrency(p.amount)} on ${p.date} from ${p.accountName}`).join('; ')}), restoring cash/bank.`
      : '';
    if (!window.confirm(
      `Delete bill from ${bill.data.vendor} (${formatCurrency(bill.total)})?\n`
      + (isInventory
        ? 'Purchased stock will be reversed and the payable removed.'
        : 'Its expense will leave the P&L and the payable will be removed.')
      + paymentsNote)) return;
    setSaving(true);
    try {
      for (const payment of bill.data.payments) {
        await reversePayment(bill, payment);
      }
      if (isInventory) {
        const expenseRow = expenses.find(e => e.id === bill.id);
        if (!expenseRow) throw new Error('Bill record not found locally. Refresh and try again.');
        await reverseInventoryPurchase({
          shopId, actor: buildActor(), expense: expenseRow, paymentsAlreadyReversed: true,
        });
        toast.success('Inventory purchase bill deleted: payments reversed, stock reversed, payable removed.');
        return;
      }
      const { error } = await supabase.from('expenses').delete().eq('id', bill.id);
      if (error) throw new Error(error.message);
      await db.expenses.delete(bill.id);
      toast.success('Bill deleted: payments reversed, payable and P&L expense removed.');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The bill could not be deleted.'));
    } finally { setSaving(false); }
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
        <div className="glass-card p-6 border-l-4 border-l-amber-500">
          <p className={labelCls}>Total Payable (Accounts Payable)</p>
          <p className="text-3xl font-bold text-amber-600 mt-1">{formatCurrency(totalPayable)}</p>
          <p className="text-slate-400 text-xs mt-1">{openCount} open bill(s)</p>
        </div>
        <div className="glass-card p-6 border-l-4 border-l-rose-500">
          <p className={labelCls}>Overdue Payable</p>
          <p className="text-3xl font-bold text-rose-600 mt-1">{formatCurrency(overdueTotal)}</p>
          <p className="text-slate-400 text-xs mt-1">{bills.filter(b => b.status === 'Overdue').length} overdue bill(s)</p>
        </div>
        <div className="glass-card p-6 border-l-4 border-l-emerald-500">
          <p className={labelCls}>Paid Bills</p>
          <p className="text-3xl font-bold text-emerald-600 mt-1">{bills.filter(b => b.status === 'Paid').length}</p>
          <p className="text-slate-400 text-xs mt-1">Expense counted once, on bill date</p>
        </div>
      </div>

      <div className="glass-card p-4 flex flex-col md:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search vendor, description or category..."
            className="w-full pl-12 pr-4 py-3 bg-slate-50 border border-slate-200 rounded-xl text-slate-900 text-sm focus:outline-none focus:ring-2 focus:ring-violet-500/20" />
        </div>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)}
          className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-slate-900 text-sm">
          <option value="all">All Statuses</option>
          {['Unpaid', 'Partially Paid', 'Paid', 'Overdue'].map(s => <option key={s} value={s}>{s}</option>)}
        </select>
        {!isCashier && (
          <button type="button" onClick={() => setShowAdd(true)}
            className="flex items-center justify-center gap-2 px-6 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl uppercase tracking-wider text-sm">
            <Plus size={20} /> Add Bill
          </button>
        )}
      </div>
      {isCashier && (
        <p className="text-sm font-semibold text-slate-500 flex items-center gap-2">
          <AlertTriangle size={16} /> Bills are managed by the admin. You can view payable balances here.
        </p>
      )}

      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[820px]">
            <thead>
              <tr className="bg-slate-50/50 border-b border-slate-100">
                {['Vendor', 'Category / Description', 'Bill Date', 'Due Date', 'Total', 'Paid', 'Balance', 'Status', ''].map(h => (
                  <th key={h} className="px-5 py-4 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map(bill => (
                <React.Fragment key={bill.id}>
                  <tr className="hover:bg-slate-50/50">
                    <td className="px-5 py-4 font-bold text-slate-900">{bill.data.vendor}</td>
                    <td className="px-5 py-4 text-sm text-slate-600">
                      <span className="font-semibold text-slate-800">{bill.category}</span>
                      {bill.data.kind === 'inventory' && (
                        <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">Inventory Purchase</span>
                      )}
                      <span className="block text-xs text-slate-400">
                        {bill.data.kind === 'inventory'
                          ? purchaseSummary(bill.data.purchaseLines || [])
                          : bill.data.description}
                      </span>
                    </td>
                    <td className="px-5 py-4 text-sm text-slate-500">{bill.billDate.slice(0, 10)}</td>
                    <td className={cn('px-5 py-4 text-sm font-semibold', bill.status === 'Overdue' ? 'text-rose-600' : 'text-slate-500')}>
                      {bill.data.dueDate || '-'}
                    </td>
                    <td className="px-5 py-4 text-sm font-bold text-slate-900">{formatCurrency(bill.total)}</td>
                    <td className="px-5 py-4 text-sm text-emerald-600 font-semibold">{formatCurrency(bill.paid)}</td>
                    <td className="px-5 py-4 text-sm font-bold text-amber-700">{formatCurrency(Math.max(0, bill.balance))}</td>
                    <td className="px-5 py-4">
                      <span className={cn('px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest', statusCls[bill.status])}>
                        {bill.status}
                      </span>
                    </td>
                    <td className="px-5 py-4">
                      <div className="flex items-center justify-end gap-2">
                        <button type="button" aria-label="Payment history"
                          onClick={() => setExpandedId(expandedId === bill.id ? null : bill.id)}
                          className="p-2 hover:bg-slate-100 rounded-lg text-slate-400">
                          {expandedId === bill.id ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </button>
                        {!isCashier && bill.balance > 0 && (
                          <button type="button" onClick={() => openPay(bill)}
                            className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg uppercase tracking-wider">
                            Pay
                          </button>
                        )}
                        {!isCashier && (
                          <>
                            <button type="button" aria-label="Edit bill" title="Edit bill"
                              onClick={() => openEdit(bill)}
                              className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600">
                              <Edit2 size={18} />
                            </button>
                            <button type="button" aria-label="Delete bill" title="Delete bill"
                              onClick={() => deleteBill(bill)}
                              className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                              <Trash2 size={18} />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                  {expandedId === bill.id && (
                    <tr className="bg-slate-50/60">
                      <td colSpan={9} className="px-5 py-4">
                        <p className={labelCls}>Payment History</p>
                        {bill.data.payments.length === 0
                          ? <p className="text-sm text-slate-500 mt-2">No payments yet. Full {formatCurrency(bill.total)} is payable.</p>
                          : (
                            <ul className="mt-2 space-y-1.5">
                              {bill.data.payments.map(p => (
                                <li key={p.id} className="text-sm text-slate-600 flex items-center gap-2">
                                  <span>
                                    <b className="text-slate-900">{formatCurrency(p.amount)}</b> on {p.date} from {p.accountName}
                                    {p.note && <span className="text-slate-400"> — {p.note}</span>}
                                  </span>
                                  {!isCashier && (
                                    <>
                                      <button type="button" aria-label="Edit payment" title="Edit payment"
                                        className="p-1 hover:bg-violet-50 rounded text-slate-400 hover:text-violet-600"
                                        onClick={() => {
                                          setEditPayment({ bill, payment: p });
                                          setPay({ amount: String(p.amount), accountId: p.accountId, date: p.date, note: p.note || '' });
                                        }}>
                                        <Edit2 size={15} />
                                      </button>
                                      <button type="button" aria-label="Delete payment" title="Delete payment"
                                        className="p-1 hover:bg-rose-50 rounded text-slate-400 hover:text-rose-600"
                                        onClick={() => deletePayment(bill, p)}>
                                        <Trash2 size={15} />
                                      </button>
                                    </>
                                  )}
                                </li>
                              ))}
                            </ul>
                          )}
                      </td>
                    </tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length === 0 && (
          <div className="py-16 text-center text-slate-400 font-medium">
            No bills yet. Add a bill when an expense is incurred but not yet paid.
          </div>
        )}
      </div>

      {showAdd && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <h2 className="text-xl font-bold text-slate-900">{editingBill ? `Edit Bill — ${editingBill.data.vendor}` : 'Add Bill (Payable)'}</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  {editingBill
                    ? `Paid so far ${formatCurrency(editingBill.paid)} — total cannot go below that. Payments and history are kept.`
                    : form.kind === 'inventory'
                    ? 'Inventory in now at weighted average cost; pay supplier later in full or parts. No P&L expense.'
                    : 'Expense hits P&L on bill date; pay later in full or parts.'}
                </p>
              </div>
              <button type="button" onClick={closeBillForm} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              {!editingBill && (
              <div className="flex bg-slate-100 rounded-2xl p-1">
                {([['expense', 'Expense Bill'], ['inventory', 'Inventory Purchase']] as const).map(([key, label]) => (
                  <button key={key} type="button"
                    onClick={() => {
                      setForm({ ...form, kind: key });
                      if (key === 'inventory' && purchaseLines.length === 0) {
                        setPurchaseLines([emptyPurchaseLine(inventoryItems)]);
                      }
                    }}
                    className={cn('flex-1 px-3 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl',
                      form.kind === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
                    {label}
                  </button>
                ))}
              </div>
              )}
              <div>
                <label className={labelCls}>Vendor / Payee</label>
                <input className={inputCls} value={form.vendor} autoFocus placeholder="e.g. City Gas Co"
                  onChange={e => setForm({ ...form, vendor: e.target.value })} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Bill Date</label>
                  <input className={inputCls} type="date" value={form.billDate}
                    onChange={e => setForm({ ...form, billDate: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Due Date</label>
                  <input className={inputCls} type="date" value={form.dueDate}
                    onChange={e => setForm({ ...form, dueDate: e.target.value })} />
                </div>
              </div>
              {form.kind === 'inventory' ? (
                <InventoryPurchaseFields items={inventoryItems} lines={purchaseLines} onChange={setPurchaseLines} />
              ) : (
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Expense Account</label>
                  <select className={inputCls} value={form.category}
                    onChange={e => setForm({ ...form, category: e.target.value })}>
                    {categories.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Total Amount (Rs)</label>
                  <input className={inputCls} type="number" min="1" step="1" value={form.amount} placeholder="50000"
                    onChange={e => setForm({ ...form, amount: e.target.value })} />
                </div>
              </div>
              )}
              <div>
                <label className={labelCls}>Description</label>
                <textarea className={cn(inputCls, 'h-20 resize-none')} value={form.description}
                  placeholder="What is this bill for?"
                  onChange={e => setForm({ ...form, description: e.target.value })} />
              </div>
              <button type="button" onClick={createBill} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
                {saving ? 'Saving...' : editingBill
                  ? 'Save Bill Changes'
                  : form.kind === 'inventory'
                    ? `Record Purchase Bill (${formatCurrency(purchaseDraftTotal(purchaseLines))} payable)`
                    : 'Record Bill'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editPayment && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Edit Payment — {editPayment.bill.data.vendor}</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Old payment {formatCurrency(editPayment.payment.amount)} on {editPayment.payment.date} from {editPayment.payment.accountName} will be reversed, then the new payment recorded.
                </p>
              </div>
              <button type="button" onClick={() => setEditPayment(null)} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 shrink-0"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Payment Amount (Rs)</label>
                  <input className={inputCls} type="number" min="1" step="1" value={pay.amount} autoFocus
                    onChange={e => setPay({ ...pay, amount: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Payment Date</label>
                  <input className={inputCls} type="date" value={pay.date}
                    onChange={e => setPay({ ...pay, date: e.target.value })} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Pay From (Cash / Bank)</label>
                <select className={inputCls} value={pay.accountId}
                  onChange={e => setPay({ ...pay, accountId: e.target.value })}>
                  {accounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(Number(a.balance) || 0)})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Note (optional)</label>
                <input className={inputCls} value={pay.note}
                  onChange={e => setPay({ ...pay, note: e.target.value })} />
              </div>
              <button type="button" onClick={saveEditedPayment} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
                {saving ? 'Saving...' : 'Save Payment Changes'}
              </button>
            </div>
          </div>
        </div>
      )}

      {payFor && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Pay Bill — {payFor.data.vendor}</h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Balance {formatCurrency(payFor.balance)} of {formatCurrency(payFor.total)}. Payment reduces payable + cash/bank only; expense was already counted on {payFor.billDate.slice(0, 10)}.
                </p>
              </div>
              <button type="button" onClick={() => setPayFor(null)} className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 shrink-0"><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Payment Amount (Rs)</label>
                  <input className={inputCls} type="number" min="1" step="1" value={pay.amount} autoFocus
                    onChange={e => setPay({ ...pay, amount: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Payment Date</label>
                  <input className={inputCls} type="date" value={pay.date}
                    onChange={e => setPay({ ...pay, date: e.target.value })} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Pay From (Cash / Bank)</label>
                <select className={inputCls} value={pay.accountId}
                  onChange={e => setPay({ ...pay, accountId: e.target.value })}>
                  {accounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(Number(a.balance) || 0)})</option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Note (optional)</label>
                <input className={inputCls} value={pay.note} placeholder="Cheque no, transfer ref..."
                  onChange={e => setPay({ ...pay, note: e.target.value })} />
              </div>
              <button type="button" onClick={recordPayment} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
                {saving ? 'Recording...' : 'Record Payment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default BillsPanel;

import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ChevronDown, DollarSign, Edit2, Eye, FileDown, Plus,
  Search, Trash2, X,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import toast from 'react-hot-toast';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { useAuth } from '../contexts/AuthContext';
import { buildActorMeta } from '../lib/actor';
import { toDisplayDate } from '../lib/dates';
import ConfirmBulkDeleteModal from '../components/ui/ConfirmBulkDeleteModal';
import { reauthenticateForSensitiveAction, requiresPasswordReauth } from '../lib/secureAction';
import { friendlyError } from '../lib/errors';
import { MAX_DELETE_AT_ONCE, REASONS, useShopPermissions } from '../lib/permissions';
import { db, type ExpenseRow, type FinanceAccountRow } from '../lib/db';
import { supabase } from '../lib/supabase';
import { syncFinanceFromCloud } from '../lib/sync';
import { useData } from '../contexts/DataContext';
import { useExpenseAccountNames } from '../hooks/useCoa';
import TransactionForm from '../components/bills/TransactionForm';
import * as XLSX from 'xlsx';
import { Link } from 'react-router-dom';
import RecurringPanel from '../components/bills/RecurringPanel';
import { isAccrualExpense } from '../lib/accrual';
import {
  expenseCategoryBreakdown, expenseCategoryLabel, expenseMemo, expensePayee,
  isBillExpense, parseBillData, serializeBill, toBill, type Bill,
} from '../lib/bills';
import { isStaffFoodExpense } from '../lib/staffFood';
import { parseExpenseTxn } from '../lib/categoryLines';
import { isInventoryPurchaseExpense, parseInventoryPurchase, purchaseLineSearchText, purchaseSummary } from '../lib/inventory';
import { billMatchesFilter, expensesSummary, type BillFilter } from '../lib/qboList';
import { reverseInventoryPurchase } from '../lib/inventoryPurchaseService';
import {
  canWriteFinanceAccount, deleteExpenseWithAccount, recordPayout,
  reverseFinanceTransaction, type ActorMeta,
} from '../lib/financeAccounts';

// QBO/Xero-style Expenses: unified transaction list (Expenses | Bills tabs,
// Xero status chips, summary cards), full-page Expense/Bill screens with
// Category details + Item details, read view, Pay Bill panel.
// Accounting unchanged: accrual, AP partial payments, item lines
// capitalised to inventory at WAC, edit/delete reverse exactly.

const MASS_DELETE_MESSAGE =
  `For safety, at most ${MAX_DELETE_AT_ONCE} expenses can be deleted at once. Nothing was deleted: select ${MAX_DELETE_AT_ONCE} or fewer and try again.`;

const inputCls = 'px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';
const todayStr = () => new Date().toISOString().slice(0, 10);

const statusCls = (status: string): string =>
  status === 'Paid' ? 'bg-emerald-100 text-emerald-700'
  : status === 'Overdue' ? 'bg-rose-100 text-rose-700'
  : status === 'Partially Paid' ? 'bg-blue-100 text-blue-700'
  : 'bg-amber-100 text-amber-700';

type Screen =
  | { name: 'list' }
  | { name: 'form'; kind: 'expense' | 'bill'; expense?: ExpenseRow }
  | { name: 'view'; expenseId: string };

interface ListRow {
  key: string;
  date: string;
  type: 'Expense' | 'Bill' | 'Bill Payment';
  payee: string;
  category: string;
  status: string;
  amount: number;
  balanceDue: number | null;
  expense?: ExpenseRow;
  bill?: Bill;
  payment?: Bill['data']['payments'][number];
}

const Expenses: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  const { products } = useData();
  const isCashier = !useShopPermissions().canEditExpenses;
  const needsPassword = requiresPasswordReauth(currentUser);

  const expensesRaw = useLiveQuery(
    () => (shopId ? db.expenses.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const allAccounts = useLiveQuery(() => db.financeAccounts.toArray(), []);

  useEffect(() => {
    if (!shopId || !navigator.onLine) return;
    void syncFinanceFromCloud(shopId);
  }, [shopId]);

  const [screen, setScreen] = useState<Screen>({ name: 'list' });
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get('tab');
  const [tab, setTab] = useState<'expenses' | 'bills' | 'recurring'>(
    tabParam === 'bills' || tabParam === 'recurring' ? tabParam : 'expenses');
  useEffect(() => {
    if (tabParam === 'bills' || tabParam === 'recurring') setTab(tabParam);
    else if (tabParam === 'expenses') setTab('expenses');
  }, [tabParam]);
  const expenseParam = searchParams.get('expense');
  useEffect(() => {
    if (expenseParam) setScreen({ name: 'view', expenseId: expenseParam });
  }, [expenseParam]);
  const [billFilter, setBillFilter] = useState<BillFilter>('all');
  const [search, setSearch] = useState('');
  const [datePreset, setDatePreset] = useState('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [showBulkDelete, setShowBulkDelete] = useState(false);
  const [deleteTyped, setDeleteTyped] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [payFor, setPayFor] = useState<Bill | null>(null);
  const [editPayment, setEditPayment] = useState<{ bill: Bill; payment: Bill['data']['payments'][number] } | null>(null);
  const [pay, setPay] = useState({ amount: '', accountId: '', date: todayStr(), note: '' });

  const allRows = expensesRaw || [];
  const bills = useMemo(
    () => allRows.map(e => toBill(e)).filter((b): b is Bill => !!b),
    [expensesRaw],
  );
  const paidExpenses = useMemo(
    // Period-end accrual entries are not paid expenses (no cash movement);
    // they show under Recurring and in Reports/COA Accrued Expenses.
    () => allRows.filter(e => !isBillExpense(e) && !isAccrualExpense(e) && !isStaffFoodExpense(e)),
    [expensesRaw],
  );
  const summary = useMemo(
    () => expensesSummary(bills, paidExpenses),
    [bills, paidExpenses],
  );

  const writableAccounts = useMemo(() => {
    if (!shopId) return [];
    const order: Record<string, number> = { shopCash: 0, primaryOnline: 1, secondaryBank: 2 };
    return (allAccounts || [])
      .filter(a => !a.isArchived && canWriteFinanceAccount(a, shopId, !isCashier))
      .sort((a, b) => {
        const ownDiff = Number(a.ownerShopId !== shopId) - Number(b.ownerShopId !== shopId);
        if (ownDiff !== 0) return ownDiff;
        const typeDiff = (order[a.type] ?? 9) - (order[b.type] ?? 9);
        if (typeDiff !== 0) return typeDiff;
        return a.name.localeCompare(b.name);
      });
  }, [allAccounts, shopId, isCashier]);

  const accountById = useMemo(
    () => new Map<string, FinanceAccountRow>((allAccounts || []).map(a => [a.id, a])),
    [allAccounts],
  );

  const coaExpenseAccounts = useExpenseAccountNames(shopId);
  const categories = useMemo(() => [...new Set([
    ...coaExpenseAccounts,
    ...allRows.flatMap(e => expenseCategoryBreakdown(e).map(l => l.category)),
  ])].filter(c => c && c !== 'Inventory Purchase').sort((a, b) => a.localeCompare(b)),
  [coaExpenseAccounts, expensesRaw]);

  const buildActor = (): ActorMeta => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
      actorName: raw.actorName,
    };
  };

  const dateRange = useMemo(() => {
    const now = new Date();
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    switch (datePreset) {
      case 'thisMonth': return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(now) };
      case 'lastMonth': return {
        from: iso(new Date(now.getFullYear(), now.getMonth() - 1, 1)),
        to: iso(new Date(now.getFullYear(), now.getMonth(), 0)),
      };
      case 'last30': return { from: iso(new Date(now.getTime() - 30 * 86400000)), to: iso(now) };
      case 'custom': return { from: fromDate, to: toDate };
      default: return { from: '', to: '' };
    }
  }, [datePreset, fromDate, toDate]);

  const inRange = (date: string) =>
    (!dateRange.from || date >= dateRange.from) && (!dateRange.to || date <= dateRange.to);
  const matchesSearch = (text: string) =>
    !search.trim() || text.toLowerCase().includes(search.trim().toLowerCase());

  const rows: ListRow[] = useMemo(() => {
    const list: ListRow[] = [];
    if (tab === 'bills') {
      for (const bill of bills) {
        if (!billMatchesFilter(bill, billFilter)) continue;
        const date = bill.billDate.slice(0, 10);
        if (!inRange(date)) continue;
        const expense = allRows.find(e => e.id === bill.id);
        const category = expense ? expenseCategoryLabel(expense) : bill.category;
        if (!matchesSearch(`${bill.data.vendor} ${category} ${bill.data.description} ${bill.data.billNo || ''} ${purchaseLineSearchText(bill.data.purchaseLines)}`)) continue;
        list.push({
          key: bill.id, date, type: 'Bill', payee: bill.data.vendor,
          category, status: bill.status, amount: bill.total,
          balanceDue: Math.max(0, bill.balance), expense, bill,
        });
      }
      return list.sort((a, b) => b.date.localeCompare(a.date));
    }
    if (tab === 'recurring') return list;
    for (const expense of paidExpenses) {
      const date = (toDisplayDate(expense.expenseDate, expense.createdAtClient) || new Date())
        .toISOString().slice(0, 10);
      if (!inRange(date)) continue;
      const payee = expensePayee(expense);
      const category = expenseCategoryLabel(expense);
      if (!matchesSearch(`${payee} ${category} ${expenseMemo(expense)} ${purchaseLineSearchText(parseInventoryPurchase(expense.description)?.lines)}`)) continue;
      list.push({
        key: expense.id, date, type: 'Expense', payee: payee || '—',
        category, status: 'Paid', amount: Number(expense.amount) || 0,
        balanceDue: null, expense,
      });
    }
    for (const bill of bills) {
      for (const payment of bill.data.payments) {
        if (!inRange(payment.date)) continue;
        if (!matchesSearch(`${bill.data.vendor} Bill Payment ${payment.note}`)) continue;
        list.push({
          key: `${bill.id}:${payment.id}`, date: payment.date, type: 'Bill Payment',
          payee: bill.data.vendor, category: 'Accounts Payable', status: 'Paid',
          amount: payment.amount, balanceDue: null,
          expense: allRows.find(e => e.id === bill.id), bill, payment,
        });
      }
    }
    return list.sort((a, b) => b.date.localeCompare(a.date));
  }, [tab, bills, paidExpenses, billFilter, search, dateRange, expensesRaw]);

  const billsSummary = useMemo(() => {
    const now = new Date();
    const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    const today = now.toISOString().slice(0, 10);
    let paidThisMonth = 0;
    for (const bill of bills) {
      for (const p of bill.data.payments) {
        if (p.date >= monthStart && p.date <= today) paidThisMonth += p.amount;
      }
    }
    return {
      totalPayable: summary.unpaidTotal,
      dueBills: bills.filter(b => b.balance > 0 && b.data.dueDate && b.data.dueDate <= today).length,
      overdueTotal: summary.overdueTotal,
      overdueCount: summary.overdueCount,
      paidThisMonth: Math.round(paidThisMonth * 100) / 100,
    };
  }, [bills, summary]);

  const exportBillsExcel = () => {
    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Dawat Al-Haram – Flavour House'],
      ['Bills'],
      ['Bill #', 'Vendor', 'Date', 'Due', 'Amount', 'Paid', 'Balance', 'Status'],
      ...bills.map(b => [
        b.data.billNo || b.id.slice(-6).toUpperCase(), b.data.vendor,
        b.billDate.slice(0, 10), b.data.dueDate, b.total, b.paid,
        Math.max(0, b.balance), b.status,
      ]),
    ]);
    XLSX.utils.book_append_sheet(wb, sheet, 'Bills');
    XLSX.writeFile(wb, 'Dawat_Al_Haram_Bills.xlsx');
  };

  const chipCounts = useMemo(() => ({
    all: bills.length,
    awaiting: bills.filter(b => billMatchesFilter(b, 'awaiting')).length,
    overdue: bills.filter(b => billMatchesFilter(b, 'overdue')).length,
    paid: bills.filter(b => billMatchesFilter(b, 'paid')).length,
  }), [bills]);

  // ---- delete (expense / bill) with reversal impact -----------------------
  const deleteTransaction = async (expense: ExpenseRow) => {
    if (isCashier || !shopId || busy) return;
    const bill = toBill(expense);
    const isInv = isInventoryPurchaseExpense(expense) || bill?.data.kind === 'inventory';
    const paymentsNote = bill && bill.data.payments.length > 0
      ? `\n\n${bill.data.payments.length} payment(s) totalling ${formatCurrency(bill.paid)} will be reversed first `
        + `(${bill.data.payments.map(p => `${formatCurrency(p.amount)} on ${p.date} from ${p.accountName}`).join('; ')}), restoring cash/bank.`
      : '';
    const impact = bill
      ? `Delete bill from ${bill.data.vendor} (${formatCurrency(bill.total)})?\n`
        + (isInv
          ? 'Purchased stock will be reversed, category expense lines will leave the P&L and the payable will be removed.'
          : 'Its expense will leave the P&L and the payable will be removed.')
        + paymentsNote
      : isInv
        ? `Delete this expense (${formatCurrency(Number(expense.amount) || 0)})?\nPurchased stock will be reversed and the payment account refunded.`
        : `Delete this expense (${formatCurrency(Number(expense.amount) || 0)})?\nThe payment account will be refunded and the expense will leave the P&L.`;
    if (!window.confirm(impact)) return;
    setBusy(true);
    try {
      const actor = buildActor();
      if (bill) {
        for (const payment of bill.data.payments) {
          if (payment.txId) {
            await reverseFinanceTransaction({
              shopId, originalTxId: payment.txId,
              reason: `Bill payment reversed (bill deleted): ${bill.data.vendor} Rs ${payment.amount} on ${payment.date}`,
              actor,
            });
          }
        }
        if (isInv) {
          await reverseInventoryPurchase({ shopId, actor, expense, paymentsAlreadyReversed: true });
        } else {
          const { error } = await supabase.from('expenses').delete().eq('id', bill.id);
          if (error) throw new Error(error.message);
          await db.expenses.delete(bill.id);
        }
        toast.success('Bill deleted: payments reversed, payable removed.');
      } else if (isInv) {
        await reverseInventoryPurchase({ shopId, actor, expense });
        toast.success('Expense deleted: stock reversed and account refunded.');
      } else {
        await deleteExpenseWithAccount({ shopId, expenseId: expense.id, actor, existingExpense: expense });
        toast.success('Expense deleted and account refunded.');
      }
      setScreen({ name: 'list' });
    } catch (e: any) {
      toast.error(friendlyError(e, 'The transaction could not be deleted.'), { duration: 8000 });
    } finally { setBusy(false); }
  };

  const handleBulkDelete = async () => {
    if (isCashier || !shopId || busy) return;
    if (selectedIds.length > MAX_DELETE_AT_ONCE) { toast.error(MASS_DELETE_MESSAGE); return; }
    setBusy(true);
    try {
      if (needsPassword && currentUser) {
        await reauthenticateForSensitiveAction(currentUser, deletePassword);
      }
      const actor = buildActor();
      for (const id of selectedIds) {
        const exp = paidExpenses.find(e => e.id === id);
        if (!exp) continue;
        if (isInventoryPurchaseExpense(exp)) {
          await reverseInventoryPurchase({ shopId, actor, expense: exp });
        } else {
          await deleteExpenseWithAccount({ shopId, expenseId: id, actor, existingExpense: exp });
        }
      }
      toast.success(`Deleted ${selectedIds.length} expense(s)`);
      setSelectedIds([]);
      setShowBulkDelete(false);
      setDeleteTyped('');
      setDeletePassword('');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The selected expenses could not be deleted.'));
    } finally { setBusy(false); }
  };

  // ---- pay bill / payment edit-delete -------------------------------------
  const openPay = (bill: Bill) => {
    setPayFor(bill);
    setPay({ amount: String(Math.max(0, bill.balance)), accountId: writableAccounts[0]?.id || '', date: todayStr(), note: '' });
  };

  const payoutDescription = (bill: Bill) => {
    const hasCategory = (bill.data.categoryLines?.length || 0) > 0;
    return bill.data.kind === 'inventory' && !hasCategory
      ? `Inventory purchase payment: ${bill.data.vendor} — ${purchaseSummary(bill.data.purchaseLines || [])} (bill ${bill.id.slice(-6).toUpperCase()})`
      : `Bill payment: ${bill.data.vendor} — ${bill.data.description || bill.category} (bill ${bill.id.slice(-6).toUpperCase()})`;
  };

  const saveBillData = async (bill: Bill, data: Bill['data']) => {
    const now = new Date().toISOString();
    const { error } = await supabase.from('expenses')
      .update({ description: serializeBill(data), updatedAt: now }).eq('id', bill.id);
    if (error) throw new Error(error.message);
    const local = await db.expenses.get(bill.id);
    if (local) await db.expenses.put({ ...local, description: serializeBill(data), updatedAt: now });
  };

  const recordPayment = async () => {
    if (!shopId || !payFor || busy) return;
    const amount = Number(pay.amount);
    const account = writableAccounts.find(a => a.id === pay.accountId);
    if (!(amount > 0) || !Number.isInteger(amount)) { toast.error('Payment amount must be whole rupees above 0.'); return; }
    if (amount > payFor.balance) { toast.error(`Payment exceeds bill balance ${formatCurrency(payFor.balance)}. Overpayment is not allowed.`); return; }
    if (!account) { toast.error('Select the cash/bank account to pay from.'); return; }
    if (amount > Math.round(Number(account.balance) || 0)) {
      toast.error(`Insufficient balance in ${account.name} (available: ${formatCurrency(Number(account.balance) || 0)}).`);
      return;
    }
    setBusy(true);
    try {
      const { txId } = await recordPayout({
        shopId, accountId: account.id, amount,
        paidTo: payFor.data.vendor || 'Vendor', category: 'supplierPayment',
        description: payoutDescription(payFor),
        notes: pay.note.trim() || null,
        occurredAt: new Date(`${pay.date}T00:00:00`).toISOString(),
        actor: buildActor(),
      });
      try {
        await saveBillData(payFor, {
          ...payFor.data,
          payments: [...payFor.data.payments, {
            id: crypto.randomUUID(), amount, accountId: account.id,
            accountName: account.name, date: pay.date, note: pay.note.trim(), txId,
          }],
        });
      } catch (e: any) {
        toast.error(`Payment was recorded from ${account.name}, but the bill history could not be updated: ${e.message}. Tell your admin before paying again.`, { duration: 12000 });
        return;
      }
      const remaining = payFor.balance - amount;
      toast.success(remaining <= 0
        ? `Bill fully paid. ${formatCurrency(amount)} paid from ${account.name}.`
        : `Partial payment recorded. Remaining payable ${formatCurrency(remaining)}.`);
      setPayFor(null);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be recorded.'));
    } finally { setBusy(false); }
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
    if (!shopId || busy) return;
    if (!window.confirm(
      `Delete payment of ${formatCurrency(payment.amount)} on ${payment.date} from ${payment.accountName}?\n`
      + `Cash/bank will be restored and the bill balance will increase by ${formatCurrency(payment.amount)}.`)) return;
    setBusy(true);
    try {
      await reversePayment(bill, payment);
      await saveBillData(bill, {
        ...bill.data, payments: bill.data.payments.filter(p => p.id !== payment.id),
      });
      toast.success('Payment deleted: cash/bank restored, payable increased.');
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be deleted.'));
    } finally { setBusy(false); }
  };

  const saveEditedPayment = async () => {
    if (!shopId || !editPayment || busy) return;
    const { bill, payment } = editPayment;
    const amount = Number(pay.amount);
    const account = writableAccounts.find(a => a.id === pay.accountId);
    if (!(amount > 0) || !Number.isInteger(amount)) { toast.error('Payment amount must be whole rupees above 0.'); return; }
    if (amount > bill.balance + payment.amount) {
      toast.error(`Payment cannot exceed bill total ${formatCurrency(bill.total)} (other payments ${formatCurrency(bill.paid - payment.amount)}).`);
      return;
    }
    if (!account) { toast.error('Select the cash/bank account.'); return; }
    if (!window.confirm(
      `Edit payment ${formatCurrency(payment.amount)} (${payment.date}, ${payment.accountName}) `
      + `to ${formatCurrency(amount)} (${pay.date}, ${account.name})? The old payment is reversed and the new one recorded.`)) return;
    setBusy(true);
    try {
      await reversePayment(bill, payment);
      const { txId } = await recordPayout({
        shopId, accountId: account.id, amount,
        paidTo: bill.data.vendor || 'Vendor', category: 'supplierPayment',
        description: payoutDescription(bill),
        notes: pay.note.trim() || null,
        occurredAt: new Date(`${pay.date}T00:00:00`).toISOString(),
        actor: buildActor(),
      });
      await saveBillData(bill, {
        ...bill.data,
        payments: bill.data.payments.map(p => p.id === payment.id
          ? { ...p, amount, accountId: account.id, accountName: account.name, date: pay.date, note: pay.note.trim(), txId }
          : p),
      });
      toast.success('Payment updated: old payment reversed, new payment recorded.');
      setEditPayment(null);
    } catch (e: any) {
      toast.error(friendlyError(e, 'The payment could not be edited.'));
    } finally { setBusy(false); }
  };

  if (expensesRaw === undefined || allAccounts === undefined) return <LoadingSpinner />;

  if (screen.name === 'form') {
    return (
      <TransactionForm
        key={`${screen.kind}-${screen.expense?.id || 'new'}`}
        kind={screen.kind}
        expense={screen.expense}
        accounts={writableAccounts}
        categories={categories}
        products={products}
        isCashier={isCashier}
        onClose={() => setScreen({ name: 'list' })}
        onSaved={() => { /* live query refreshes the list */ }}
      />
    );
  }

  if (screen.name === 'view') {
    const expense = allRows.find(e => e.id === screen.expenseId);
    if (!expense) {
      return (
        <div className="glass-card p-8 text-center text-slate-500">
          Transaction not found.
          <button type="button" className="ml-2 font-bold text-violet-600"
            onClick={() => setScreen({ name: 'list' })}>Back to Expenses</button>
        </div>
      );
    }
    const bill = toBill(expense);
    const purchase = parseInventoryPurchase(expense.description);
    const txn = parseExpenseTxn(expense.description);
    const catLines = expenseCategoryBreakdown(expense);
    const itemLines = bill?.data.purchaseLines || purchase?.lines || [];
    const total = Number(expense.amount) || 0;
    return (
      <div className="space-y-5 animate-in fade-in duration-300 pb-16">
        <header className="flex flex-wrap items-center gap-3">
          <button type="button" aria-label="Back" onClick={() => setScreen({ name: 'list' })}
            className="p-2 hover:bg-slate-100 rounded-lg text-slate-500"><ArrowLeft size={20} /></button>
          <div>
            <h1 className="text-2xl font-bold text-slate-900">
              {bill ? `Bill — ${bill.data.vendor}` : `Expense${expensePayee(expense) ? ` — ${expensePayee(expense)}` : ''}`}
            </h1>
            <p className="text-slate-500 text-sm">
              {(expense.expenseDate || '').slice(0, 10)}
              {bill?.data.billNo ? ` · Bill no. ${bill.data.billNo}` : ''}
              {bill ? ` · Due ${bill.data.dueDate || '-'}${bill.data.terms ? ` (${bill.data.terms})` : ''}` : ''}
              {!bill && expense.paidFromAccountId
                ? ` · Paid from ${accountById.get(expense.paidFromAccountId)?.name || 'account'}`
                : ''}
              {txn?.paymentMethod || purchase?.paymentMethod
                ? ` · ${txn?.paymentMethod || purchase?.paymentMethod}` : ''}
              {txn?.refNo || purchase?.refNo ? ` · Ref ${txn?.refNo || purchase?.refNo}` : ''}
            </p>
          </div>
          <span className={cn('px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider',
            statusCls(bill ? bill.status : 'Paid'))}>
            {bill ? bill.status : 'Paid'}
          </span>
          {bill?.data.recurring && (
            <span className="px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider bg-amber-100 text-amber-700">
              Recurring: {bill.data.recurring.templateName}
            </span>
          )}
          {!isCashier && (
            <div className="ml-auto flex gap-2">
              {bill && bill.balance > 0 && (
                <button type="button" onClick={() => openPay(bill)}
                  className="px-5 py-2.5 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm">
                  Pay bill
                </button>
              )}
              <button type="button"
                onClick={() => setScreen({ name: 'form', kind: bill ? 'bill' : 'expense', expense })}
                className="flex items-center gap-1.5 px-5 py-2.5 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl text-sm">
                <Edit2 size={16} /> Edit
              </button>
              <button type="button" onClick={() => deleteTransaction(expense)}
                className="flex items-center gap-1.5 px-5 py-2.5 bg-white border border-rose-300 text-rose-600 font-bold rounded-xl text-sm">
                <Trash2 size={16} /> Delete
              </button>
            </div>
          )}
        </header>

        {catLines.length > 0 && (
          <section className="glass-card overflow-hidden">
            <h2 className="px-5 py-4 font-bold text-slate-900 border-b border-slate-100">Category details</h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left">
                <thead><tr className="bg-slate-50 border-b border-slate-100">
                  {['#', 'Category', 'Description', 'Amount'].map(h => (
                    <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                  ))}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {catLines.map((l, i) => (
                    <tr key={i}>
                      <td className="px-4 py-3 text-slate-400 font-bold">{i + 1}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{l.category}</td>
                      <td className="px-4 py-3 text-slate-600">{l.description || '—'}</td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {itemLines.length > 0 && (
          <section className="glass-card overflow-hidden border-2 border-teal-200">
            <h2 className="px-5 py-4 font-bold text-slate-900 border-b border-teal-100 bg-teal-50/60">
              Item details <span className="text-xs font-semibold text-teal-700">— inventory, not expense</span>
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-left">
                <thead><tr className="bg-slate-50 border-b border-slate-100">
                  {['#', 'Item', 'Description', 'Qty', 'Rate', 'Amount'].map(h => (
                    <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                  ))}
                </tr></thead>
                <tbody className="divide-y divide-slate-100">
                  {itemLines.map((l, i) => (
                    <tr key={i}>
                      <td className="px-4 py-3 text-slate-400 font-bold">{i + 1}</td>
                      <td className="px-4 py-3 font-semibold text-slate-900">{l.name}</td>
                      <td className="px-4 py-3 text-slate-600">{l.description || '—'}</td>
                      <td className="px-4 py-3 text-right text-slate-700">{l.qty} {l.unit}</td>
                      <td className="px-4 py-3 text-right text-slate-700">{formatCurrency(l.rate)}</td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="glass-card p-5">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div>
              <p className={labelCls}>Memo</p>
              <p className="text-sm text-slate-700">{expenseMemo(expense) || '—'}</p>
            </div>
            <div className="space-y-2 text-sm lg:pl-16">
              <div className="flex justify-between items-baseline">
                <span className="font-bold text-slate-900">Total amount</span>
                <span className="text-3xl font-extrabold text-slate-900">{formatCurrency(total)}</span>
              </div>
              {bill && (
                <>
                  <div className="flex justify-between text-slate-500 font-semibold">
                    <span>Amount paid</span><span>{formatCurrency(bill.paid)}</span>
                  </div>
                  <div className="flex justify-between font-bold text-amber-700">
                    <span>Balance due</span><span>{formatCurrency(Math.max(0, bill.balance))}</span>
                  </div>
                </>
              )}
            </div>
          </div>
        </section>

        {bill && (
          <section className="glass-card overflow-hidden">
            <h2 className="px-5 py-4 font-bold text-slate-900 border-b border-slate-100">Payments</h2>
            {bill.data.payments.length === 0
              ? <p className="px-5 py-4 text-sm text-slate-500">No payments yet. Full {formatCurrency(bill.total)} is payable.</p>
              : (
                <ul className="divide-y divide-slate-100">
                  {bill.data.payments.map(p => (
                    <li key={p.id} className="px-5 py-3 flex items-center gap-2 text-sm text-slate-600">
                      <span>
                        <b className="text-slate-900">{formatCurrency(p.amount)}</b> on {p.date} from {p.accountName}
                        {p.note && <span className="text-slate-400"> — {p.note}</span>}
                      </span>
                      {!isCashier && (
                        <span className="ml-auto flex gap-1">
                          <button type="button" aria-label="Edit payment" title="Edit payment"
                            className="p-1.5 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600"
                            onClick={() => {
                              setEditPayment({ bill, payment: p });
                              setPay({ amount: String(p.amount), accountId: p.accountId, date: p.date, note: p.note || '' });
                            }}><Edit2 size={16} /></button>
                          <button type="button" aria-label="Delete payment" title="Delete payment"
                            className="p-1.5 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600"
                            onClick={() => deletePayment(bill, p)}><Trash2 size={16} /></button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              )}
          </section>
        )}
        {payPanel()}
      </div>
    );
  }

  function payPanel() {
    const active = payFor || editPayment?.bill;
    if (!active) return null;
    const isEdit = !!editPayment;
    return (
      <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
        <div className="bg-white rounded-3xl w-full max-w-md shadow-2xl overflow-hidden max-h-[92vh] overflow-y-auto">
          <div className="p-6 border-b border-slate-100 flex items-center justify-between bg-slate-50/50">
            <div>
              <h2 className="text-xl font-bold text-slate-900">
                {isEdit ? 'Edit payment' : 'Pay bill'} — {active.data.vendor}
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                {isEdit
                  ? `Old payment ${formatCurrency(editPayment!.payment.amount)} on ${editPayment!.payment.date} will be reversed, then the new payment recorded.`
                  : `Balance ${formatCurrency(active.balance)} of ${formatCurrency(active.total)}. Payment reduces payable + cash/bank only.`}
              </p>
            </div>
            <button type="button" aria-label="Close"
              onClick={() => { setPayFor(null); setEditPayment(null); }}
              className="p-2 hover:bg-slate-100 rounded-xl text-slate-400 shrink-0"><X size={20} /></button>
          </div>
          <div className="p-6 space-y-4">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Payment amount (Rs)</label>
                <input className={cn(inputCls, 'w-full')} type="number" min="1" step="1" autoFocus
                  value={pay.amount} onChange={e => setPay({ ...pay, amount: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Payment date</label>
                <input className={cn(inputCls, 'w-full')} type="date"
                  value={pay.date} onChange={e => setPay({ ...pay, date: e.target.value })} />
              </div>
            </div>
            <div>
              <label className={labelCls}>Payment account (Cash / Bank)</label>
              <select className={cn(inputCls, 'w-full')} value={pay.accountId}
                onChange={e => setPay({ ...pay, accountId: e.target.value })}>
                {writableAccounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(Number(a.balance) || 0)})</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Reference / note (optional)</label>
              <input className={cn(inputCls, 'w-full')} value={pay.note}
                placeholder="Cheque no, transfer ref..."
                onChange={e => setPay({ ...pay, note: e.target.value })} />
            </div>
            <button type="button" disabled={busy}
              onClick={isEdit ? saveEditedPayment : recordPayment}
              className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
              {busy ? 'Recording...' : isEdit ? 'Save payment changes' : 'Record payment'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const selectableIds = rows.filter(r => r.type === 'Expense' && r.expense).map(r => r.expense!.id);

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-4">
          <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
            <DollarSign size={24} />
          </div>
          <div>
            <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Expenses</h1>
            <p className="text-slate-500 text-sm">
              Bills payable later; expenses paid now. Purchasing stock? Use Item details inside the bill/expense.
            </p>
            {isCashier && <p className="text-slate-400 text-xs mt-0.5">{REASONS.editExpenses}</p>}
          </div>
        </div>
        <div className="ml-auto relative">
          <button type="button" onClick={() => setNewMenuOpen(o => !o)}
            className="flex items-center gap-2 px-6 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl shadow-lg shadow-violet-600/20 text-sm">
            <Plus size={18} /> New transaction <ChevronDown size={16} />
          </button>
          {newMenuOpen && (
            <div className="absolute right-0 mt-2 w-56 bg-white border border-slate-200 rounded-2xl shadow-xl z-40 overflow-hidden">
              <button type="button"
                onClick={() => { setNewMenuOpen(false); setScreen({ name: 'form', kind: 'expense' }); }}
                className="w-full text-left px-5 py-3.5 hover:bg-violet-50">
                <span className="block font-bold text-slate-900 text-sm">Expense</span>
                <span className="block text-xs text-slate-500">Paid now from cash/bank</span>
              </button>
              {!isCashier && (
                <button type="button"
                  onClick={() => { setNewMenuOpen(false); setScreen({ name: 'form', kind: 'bill' }); }}
                  className="w-full text-left px-5 py-3.5 hover:bg-violet-50 border-t border-slate-100">
                  <span className="block font-bold text-slate-900 text-sm">Bill</span>
                  <span className="block text-xs text-slate-500">Payable later, in full or parts</span>
                </button>
              )}
              <button type="button"
                onClick={() => { setNewMenuOpen(false); setTab('recurring'); }}
                className="w-full text-left px-5 py-3.5 hover:bg-violet-50 border-t border-slate-100">
                <span className="block font-bold text-slate-900 text-sm">Recurring bill</span>
                <span className="block text-xs text-slate-500">Auto-creates on schedule (rent, utilities…)</span>
              </button>
            </div>
          )}
        </div>
      </header>

      {tab === 'bills' ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="glass-card p-5 border-l-4 border-l-amber-500">
            <p className={labelCls}>Total Payable</p>
            <p className="text-3xl font-bold text-amber-600">{formatCurrency(billsSummary.totalPayable)}</p>
            <p className="text-slate-400 text-xs mt-1">Accounts Payable</p>
          </div>
          <button type="button" onClick={() => setBillFilter('awaiting')}
            className="glass-card p-5 text-left border-l-4 border-l-violet-500 hover:shadow-md transition-shadow">
            <p className={labelCls}>Due Bills</p>
            <p className="text-3xl font-bold text-slate-900">{billsSummary.dueBills}</p>
            <p className="text-slate-400 text-xs mt-1">Due today or earlier, still open</p>
          </button>
          <button type="button" onClick={() => setBillFilter('overdue')}
            className="glass-card p-5 text-left border-l-4 border-l-rose-500 hover:shadow-md transition-shadow">
            <p className={labelCls}>Overdue</p>
            <p className="text-3xl font-bold text-rose-600">{formatCurrency(billsSummary.overdueTotal)}</p>
            <p className="text-slate-400 text-xs mt-1">{billsSummary.overdueCount} overdue bill(s)</p>
          </button>
          <div className="glass-card p-5 border-l-4 border-l-emerald-500">
            <p className={labelCls}>Paid This Month</p>
            <p className="text-3xl font-bold text-emerald-600">{formatCurrency(billsSummary.paidThisMonth)}</p>
            <p className="text-slate-400 text-xs mt-1">Bill payments this month</p>
          </div>
        </div>
      ) : (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <button type="button" onClick={() => { setTab('bills'); setBillFilter('awaiting'); }}
          className="glass-card p-5 text-left border-l-4 border-l-amber-500 hover:shadow-md transition-shadow">
          <p className={labelCls}>Unpaid bills</p>
          <p className="text-3xl font-bold text-amber-600">{formatCurrency(summary.unpaidTotal)}</p>
          <p className="text-slate-400 text-xs mt-1">{summary.unpaidCount} open bill(s) · Accounts Payable</p>
        </button>
        <button type="button" onClick={() => { setTab('bills'); setBillFilter('overdue'); }}
          className="glass-card p-5 text-left border-l-4 border-l-rose-500 hover:shadow-md transition-shadow">
          <p className={labelCls}>Overdue</p>
          <p className="text-3xl font-bold text-rose-600">{formatCurrency(summary.overdueTotal)}</p>
          <p className="text-slate-400 text-xs mt-1">{summary.overdueCount} overdue bill(s)</p>
        </button>
        <div className="glass-card p-5 border-l-4 border-l-emerald-500">
          <p className={labelCls}>Paid last 30 days</p>
          <p className="text-3xl font-bold text-emerald-600">{formatCurrency(summary.paidLast30Total)}</p>
          <p className="text-slate-400 text-xs mt-1">Expenses + bill payments</p>
        </div>
      </div>

      )}

      <div className="flex flex-wrap items-center gap-3">
        <div className="flex bg-slate-100 border border-slate-200 rounded-2xl p-1">
          {([['expenses', 'Expenses'], ['bills', 'Bills'], ['recurring', 'Recurring']] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setTab(key)}
              className={cn('px-6 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl transition-all',
                tab === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600')}>
              {label}
            </button>
          ))}
        </div>
        {tab === 'bills' && (
          <>
          <div className="flex flex-wrap gap-2">
            {([
              ['all', `All (${chipCounts.all})`],
              ['awaiting', `Awaiting payment (${chipCounts.awaiting})`],
              ['overdue', `Overdue (${chipCounts.overdue})`],
              ['paid', `Paid (${chipCounts.paid})`],
            ] as Array<[BillFilter, string]>).map(([key, label]) => (
              <button key={key} type="button" onClick={() => setBillFilter(key)}
                className={cn('px-4 py-2 rounded-full text-xs font-bold border transition-all',
                  billFilter === key
                    ? 'bg-violet-600 text-white border-violet-600'
                    : 'bg-white text-slate-500 border-slate-300 hover:border-violet-400')}>
                {label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex flex-wrap gap-2">
            <Link to="/vendors"
              className="px-4 py-2 rounded-full text-xs font-bold border bg-white text-slate-600 border-slate-300 hover:border-violet-400">
              Vendors
            </Link>
            <button type="button" onClick={exportBillsExcel}
              className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold border bg-white text-slate-600 border-slate-300 hover:border-violet-400">
              <FileDown size={14} /> Export Excel
            </button>
            {!isCashier && (
              <button type="button" onClick={() => setScreen({ name: 'form', kind: 'bill' })}
                className="flex items-center gap-1.5 px-4 py-2 rounded-full text-xs font-bold bg-violet-600 hover:bg-violet-700 text-white">
                <Plus size={14} /> Add Bill
              </button>
            )}
          </div>
          </>
        )}
      </div>

      {tab === 'recurring' && shopId ? (
        <RecurringPanel
          shopId={shopId}
          isCashier={isCashier}
          categories={categories}
          products={products}
          expenses={allRows}
          buildActor={buildActor}
        />
      ) : (<>
      <div className="glass-card p-4 flex flex-col lg:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={18} />
          <input value={search} onChange={e => setSearch(e.target.value)}
            placeholder="Search payee, category, memo, bill no, item..."
            className="w-full pl-12 pr-4 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-violet-500/30" />
        </div>
        <select value={datePreset} onChange={e => setDatePreset(e.target.value)} className={inputCls}>
          <option value="all">All dates</option>
          <option value="thisMonth">This month</option>
          <option value="lastMonth">Last month</option>
          <option value="last30">Last 30 days</option>
          <option value="custom">Custom</option>
        </select>
        {datePreset === 'custom' && (
          <>
            <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className={inputCls} aria-label="From date" />
            <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className={inputCls} aria-label="To date" />
          </>
        )}
        {!isCashier && tab === 'expenses' && selectedIds.length > 0 && (
          <button type="button" onClick={() => setShowBulkDelete(true)}
            disabled={selectedIds.length > MAX_DELETE_AT_ONCE}
            title={selectedIds.length > MAX_DELETE_AT_ONCE ? REASONS.tooManyToDelete : undefined}
            className="px-4 py-2.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg text-sm font-bold disabled:opacity-50">
            Delete selected ({selectedIds.length})
          </button>
        )}
      </div>
      {isCashier && tab === 'bills' && (
        <p className="text-sm font-semibold text-slate-500 flex items-center gap-2">
          <AlertTriangle size={16} /> Bills are managed by the admin. You can view payable balances here.
        </p>
      )}

      <div className="glass-card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[920px] text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200">
                {!isCashier && tab === 'expenses' && (
                  <th className="px-4 py-3 w-10">
                    <input type="checkbox" aria-label="Select all expenses"
                      checked={selectableIds.length > 0 && selectedIds.length === selectableIds.length}
                      onChange={e => setSelectedIds(e.target.checked ? selectableIds : [])} />
                  </th>
                )}
                {(tab === 'bills'
                  ? ['Bill #', 'Date', 'Vendor', 'Category / Account', 'Status', 'Amount', 'Paid', 'Balance due', '']
                  : ['Date', 'Type', 'Payee', 'Category / Account', 'Status', 'Amount', 'Balance due', '']
                ).map(h => (
                  <th key={h} className={cn('px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest',
                    (h === 'Amount' || h === 'Balance due') && 'text-right')}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map(row => (
                <tr key={row.key}
                  onClick={() => row.expense && setScreen({ name: 'view', expenseId: row.expense.id })}
                  className="hover:bg-violet-50/50 cursor-pointer">
                  {!isCashier && tab === 'expenses' && (
                    <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                      {row.type === 'Expense' && row.expense && (
                        <input type="checkbox" aria-label="Select expense"
                          checked={selectedIds.includes(row.expense.id)}
                          onChange={e => setSelectedIds(prev => e.target.checked
                            ? [...new Set([...prev, row.expense!.id])]
                            : prev.filter(id => id !== row.expense!.id))} />
                      )}
                    </td>
                  )}
                  {tab === 'bills' && (
                    <td className="px-4 py-3 text-sm font-semibold text-slate-700 whitespace-nowrap">
                      {row.bill?.data.billNo || row.key.slice(-6).toUpperCase()}
                    </td>
                  )}
                  <td className="px-4 py-3 text-sm text-slate-500 whitespace-nowrap">{row.date}</td>
                  {tab !== 'bills' && (
                    <td className="px-4 py-3 text-sm font-semibold text-slate-700 whitespace-nowrap">{row.type}</td>
                  )}
                  <td className="px-4 py-3 font-bold text-slate-900">{row.payee}</td>
                  <td className="px-4 py-3 text-sm text-slate-600">
                    {row.category}
                    {row.bill?.data.recurring && (
                      <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-700">
                        Recurring: {row.bill.data.recurring.templateName}
                      </span>
                    )}
                    {row.expense && (isInventoryPurchaseExpense(row.expense) || row.bill?.data.kind === 'inventory') && (
                      <span className="ml-2 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-teal-100 text-teal-700">Items</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className={cn('px-2.5 py-1 rounded-full text-[10px] font-bold uppercase tracking-widest', statusCls(row.status))}>
                      {row.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-bold text-slate-900">{formatCurrency(row.amount)}</td>
                  {tab === 'bills' && (
                    <td className="px-4 py-3 text-right text-slate-600">{formatCurrency(row.bill?.paid || 0)}</td>
                  )}
                  <td className="px-4 py-3 text-right font-bold text-amber-700">
                    {row.balanceDue === null ? '—' : formatCurrency(row.balanceDue)}
                  </td>
                  <td className="px-4 py-3" onClick={e => e.stopPropagation()}>
                    <div className="flex items-center justify-end gap-1">
                      {row.expense && (
                        <button type="button" aria-label="View" title="View"
                          onClick={() => setScreen({ name: 'view', expenseId: row.expense!.id })}
                          className="p-2 hover:bg-slate-100 rounded-lg text-slate-400 hover:text-violet-600">
                          <Eye size={17} />
                        </button>
                      )}
                      {!isCashier && row.bill && row.type === 'Bill' && row.bill.balance > 0 && (
                        <button type="button" onClick={() => openPay(row.bill!)}
                          className="px-4 py-2 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg uppercase tracking-wider">
                          Pay
                        </button>
                      )}
                      {!isCashier && row.expense && row.type !== 'Bill Payment' && (
                        <>
                          <button type="button" aria-label="Edit" title="Edit"
                            onClick={() => setScreen({
                              name: 'form', kind: row.bill ? 'bill' : 'expense', expense: row.expense,
                            })}
                            className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600">
                            <Edit2 size={17} />
                          </button>
                          <button type="button" aria-label="Delete" title="Delete"
                            onClick={() => deleteTransaction(row.expense!)}
                            className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                            <Trash2 size={17} />
                          </button>
                        </>
                      )}
                      {!isCashier && row.type === 'Bill Payment' && row.bill && row.payment && (
                        <>
                          <button type="button" aria-label="Edit payment" title="Edit payment"
                            onClick={() => {
                              setEditPayment({ bill: row.bill!, payment: row.payment! });
                              setPay({
                                amount: String(row.payment!.amount), accountId: row.payment!.accountId,
                                date: row.payment!.date, note: row.payment!.note || '',
                              });
                            }}
                            className="p-2 hover:bg-violet-50 rounded-lg text-slate-400 hover:text-violet-600">
                            <Edit2 size={17} />
                          </button>
                          <button type="button" aria-label="Delete payment" title="Delete payment"
                            onClick={() => deletePayment(row.bill!, row.payment!)}
                            className="p-2 hover:bg-rose-50 rounded-lg text-slate-400 hover:text-rose-600">
                            <Trash2 size={17} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rows.length === 0 && (
          <div className="py-16 text-center px-6">
            <p className="text-slate-400 font-medium">
              {tab === 'bills'
                ? 'No bills here. Use New transaction → Bill when payment is pending — add stock in Item details.'
                : 'No expenses here. Use New transaction → Expense — add stock purchases in Item details.'}
            </p>
          </div>
        )}
      </div>

      </>)}
      {payPanel()}
      {!isCashier && (
        <ConfirmBulkDeleteModal
          open={showBulkDelete}
          count={selectedIds.length}
          title="Delete selected expenses?"
          busy={busy}
          typedConfirm={deleteTyped}
          onTypedConfirmChange={setDeleteTyped}
          requirePassword={needsPassword}
          password={deletePassword}
          onPasswordChange={setDeletePassword}
          onClose={() => {
            if (busy) return;
            setShowBulkDelete(false);
            setDeleteTyped('');
            setDeletePassword('');
          }}
          onConfirm={handleBulkDelete}
        />
      )}
    </div>
  );
};

export default Expenses;

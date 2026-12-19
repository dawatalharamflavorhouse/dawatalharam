import React, { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowLeft, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext';
import { supabase } from '../../lib/supabase';
import { db, type ExpenseRow, type FinanceAccountRow } from '../../lib/db';
import { buildActorMeta } from '../../lib/actor';
import { formatCurrency, cn } from '../../lib/utils';
import { friendlyError } from '../../lib/errors';
import { validateBillEdit } from '../../lib/editDelete';
import {
  expenseCategoryBreakdown, parseBillData, serializeBill, toBill,
} from '../../lib/bills';
import {
  categoryLinesTotal, parseExpenseTxn, serializeExpenseTxn, type CategoryLine,
} from '../../lib/categoryLines';
import { parseInventoryPurchase, serializeInventoryPurchase } from '../../lib/inventory';
import { BILL_TERMS, dueDateForTerms } from '../../lib/qboList';
import {
  adjustInventoryBill, inventoryItemOptions, recordInventoryPurchase,
  reverseInventoryPurchase, type PurchaseInputLine,
} from '../../lib/inventoryPurchaseService';
import { createInventoryItem } from '../../lib/inventoryItemCreate';
import { INGREDIENT_UNITS } from '../../lib/recipes';
import {
  deleteExpenseWithAccount, recordExpenseWithAccount, updateExpenseWithAccount,
  type ActorMeta,
} from '../../lib/financeAccounts';
import type { InventoryItemOption } from '../inventory/InventoryPurchaseFields';
import VendorSelect from '../vendors/VendorSelect';

// QBO/Xero-style transaction screen for Expense and Bill.
// Category details = P&L expense lines split by COA account.
// Item details = inventory purchases, ALWAYS shown: "Purchasing stock?
// Add it in Item details — it goes to inventory, not expense."
// Accounting is unchanged: accrual, bill = AP with partial payments,
// item lines capitalised at weighted average cost, edit/delete reverse.

const inputCls = 'w-full px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30 focus:border-violet-500';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';
const todayStr = () => new Date().toISOString().slice(0, 10);
const PAYMENT_METHODS = ['Cash', 'Bank transfer', 'Card', 'Cheque'];

interface CategoryDraft { category: string; description: string; amount: string }
interface ItemDraft { productId: string; description: string; qty: string; rate: string }

export interface TransactionFormProps {
  kind: 'expense' | 'bill';
  /** Existing row when editing. */
  expense?: ExpenseRow;
  accounts: FinanceAccountRow[];
  categories: string[];
  products: any[];
  isCashier: boolean;
  onClose: () => void;
  onSaved: () => void;
}

const TransactionForm: React.FC<TransactionFormProps> = ({
  kind, expense, accounts, categories, products, isCashier, onClose, onSaved,
}) => {
  const { shopId, currentUser, userRole } = useAuth();
  const isEditing = !!expense;
  const bill = expense ? toBill(expense) : null;
  const billData = expense ? parseBillData(expense.description) : null;
  const purchaseData = expense ? parseInventoryPurchase(expense.description) : null;
  const txnData = expense ? parseExpenseTxn(expense.description) : null;
  const shopCash = accounts.find(a => a.type === 'shopCash' && a.ownerShopId === shopId) ?? accounts[0];

  const initialCategoryLines = (): CategoryDraft[] => {
    if (!expense) return [{ category: categories[0] || 'Miscellaneous', description: '', amount: '' }];
    const lines = expenseCategoryBreakdown(expense);
    return lines.length
      ? lines.map(l => ({ category: l.category, description: l.description, amount: String(l.amount) }))
      : [];
  };
  const initialItemLines = (): ItemDraft[] => {
    const lines = billData?.purchaseLines || purchaseData?.lines || [];
    return lines.map(l => ({
      productId: l.productId, description: l.description || '',
      qty: String(l.qty), rate: String(l.rate),
    }));
  };

  const [payee, setPayee] = useState(billData?.vendor || purchaseData?.vendor || txnData?.payee || '');
  const [accountId, setAccountId] = useState(
    expense?.paidFromAccountId ?? (kind === 'expense' ? shopCash?.id ?? '' : ''));
  const [date, setDate] = useState(
    expense?.expenseDate ? expense.expenseDate.slice(0, 10) : todayStr());
  const [terms, setTerms] = useState(billData?.terms || 'Net 30');
  const [dueDate, setDueDate] = useState(
    billData?.dueDate || dueDateForTerms(todayStr(), 'Net 30'));
  const [billNo, setBillNo] = useState(billData?.billNo || '');
  const [paymentMethod, setPaymentMethod] = useState(
    txnData?.paymentMethod || purchaseData?.paymentMethod || 'Cash');
  const [refNo, setRefNo] = useState(txnData?.refNo || purchaseData?.refNo || '');
  const [memo, setMemo] = useState(
    billData?.description || purchaseData?.description || txnData?.memo
    || (!billData && !purchaseData && !txnData ? expense?.description || '' : ''));
  const [categoryLines, setCategoryLines] = useState<CategoryDraft[]>(initialCategoryLines);
  const [itemLines, setItemLines] = useState<ItemDraft[]>(initialItemLines);
  const [createdItems, setCreatedItems] = useState<InventoryItemOption[]>([]);
  const [newItemFor, setNewItemFor] = useState<number | null>(null);
  const [newItem, setNewItem] = useState({ name: '', kind: 'ingredient' as 'ingredient' | 'readyMade', unit: 'kg' });
  const [creatingItem, setCreatingItem] = useState(false);
  const [saving, setSaving] = useState(false);

  const itemOptions = useMemo(() => {
    const base = inventoryItemOptions(products);
    const merged = [...base];
    for (const item of createdItems) {
      if (!merged.some(i => i.id === item.id)) merged.push(item);
    }
    return merged.sort((a, b) => a.name.localeCompare(b.name));
  }, [products, createdItems]);

  const catTotal = categoryLinesTotal(categoryLines.map(l => ({
    category: l.category, description: l.description, amount: parseFloat(l.amount) || 0,
  })));
  const itemTotal = Math.round(itemLines.reduce(
    (a, l) => a + (parseFloat(l.qty) || 0) * (parseFloat(l.rate) || 0), 0) * 100) / 100;
  const total = Math.round((catTotal + itemTotal) * 100) / 100;
  const selectedAccount = accounts.find(a => a.id === accountId) ?? null;
  const oldAmount = expense ? Math.round(Number(expense.amount) || 0) : 0;
  const effectiveAvailable = selectedAccount
    ? Math.round(Number(selectedAccount.balance) || 0)
      + (expense?.paidFromAccountId === selectedAccount.id ? oldAmount : 0)
    : 0;
  const exceedsAvailable = kind === 'expense' && !!selectedAccount && total > effectiveAvailable;

  const buildActor = (): ActorMeta => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
      actorName: raw.actorName,
    };
  };

  const resetForNew = () => {
    setPayee(''); setBillNo(''); setRefNo(''); setMemo('');
    setDate(todayStr());
    setDueDate(dueDateForTerms(todayStr(), terms));
    setCategoryLines([{ category: categories[0] || 'Miscellaneous', description: '', amount: '' }]);
    setItemLines([]);
  };

  const createInlineItem = async () => {
    if (!shopId || newItemFor === null || creatingItem) return;
    if (!newItem.name.trim()) { toast.error('Item name is required.'); return; }
    setCreatingItem(true);
    try {
      const created = await createInventoryItem({
        shopId, name: newItem.name, kind: newItem.kind, unit: newItem.unit, categories,
      });
      setCreatedItems(prev => [...prev, {
        id: created.id, name: created.name, unit: created.unit,
        itemKind: created.kind, stock: 0, wac: 0,
      }]);
      setItemLines(prev => prev.map((l, i) => (i === newItemFor ? { ...l, productId: created.id } : l)));
      toast.success(created.existed
        ? `${created.name} already existed — selected. Ledger account Inventory - ${created.name}.`
        : `${created.name} created with ledger account Inventory - ${created.name}. Now enter qty and rate to purchase it.`);
      setNewItemFor(null);
      setNewItem({ name: '', kind: 'ingredient', unit: 'kg' });
    } catch (e: any) {
      toast.error(friendlyError(e, 'The item could not be created.'));
    } finally { setCreatingItem(false); }
  };

  const save = async (andNew: boolean) => {
    if (!shopId || saving) return;
    const actor = buildActor();
    const vendor = payee.trim();
    if (kind === 'bill' && !vendor) { toast.error('Vendor is required for a bill.'); return; }
    if (!date) { toast.error(kind === 'bill' ? 'Bill date is required.' : 'Payment date is required.'); return; }

    const cleanCat: CategoryLine[] = categoryLines
      .filter(l => l.category && (parseFloat(l.amount) || 0) > 0)
      .map(l => ({
        category: l.category, description: l.description.trim(),
        amount: Math.round((parseFloat(l.amount) || 0) * 100) / 100,
      }));
    const cleanItems: PurchaseInputLine[] = itemLines
      .filter(l => l.productId && (parseFloat(l.qty) || 0) > 0)
      .map(l => ({
        productId: l.productId, description: l.description.trim(),
        qty: parseFloat(l.qty) || 0, rate: parseFloat(l.rate) || 0,
      }));
    if (itemLines.some(l => (parseFloat(l.qty) || 0) > 0 && !l.productId)) {
      toast.error('Select an inventory item (or create a new one) for every item line with quantity.');
      return;
    }
    if (cleanCat.length === 0 && cleanItems.length === 0) {
      toast.error('Add at least one Category details or Item details line.');
      return;
    }
    if (!(total > 0) || Math.abs(total - Math.round(total)) > 0.01) {
      toast.error(`Total must be whole rupees above 0 (currently Rs ${total}). Adjust amounts/rates.`);
      return;
    }
    const totalWhole = Math.round(total);
    if (kind === 'expense') {
      if (!accountId && !(isEditing && expense?.paidFromAccountId == null && cleanItems.length === 0)) {
        toast.error('Select a payment account.'); return;
      }
      if (isCashier && selectedAccount && selectedAccount.type !== 'shopCash') {
        toast.error('Cashiers can only pay from Shop Cash.'); return;
      }
      if (exceedsAvailable && selectedAccount) {
        toast.error(`Insufficient balance in ${selectedAccount.name} (available: ${formatCurrency(effectiveAvailable)}).`);
        return;
      }
    }
    if (kind === 'bill' && bill) {
      const invalid = validateBillEdit(totalWhole, bill.paid);
      if (invalid) { toast.error(invalid); return; }
    }
    const wasInventory = !!(billData?.kind === 'inventory' || purchaseData);
    if (isEditing && wasInventory && !window.confirm(
      `Save edited ${kind} (${formatCurrency(totalWhole)})? The old inventory purchase will be `
      + 'reversed (stock/WAC corrected) and the new lines applied. If purchased stock was '
      + 'already consumed, the edit is blocked and nothing changes.')) return;

    setSaving(true);
    try {
      const dateIso = new Date(`${date}T00:00:00`).toISOString();
      const memoText = memo.trim();
      if (cleanItems.length > 0) {
        // Item details present: inventory purchase flow (mixed with category).
        if (kind === 'bill' && expense && billData?.kind === 'inventory') {
          const result = await adjustInventoryBill({
            shopId, actor, expense, vendor,
            description: memoText || undefined, date,
            dueDate: dueDate || date, lines: cleanItems,
            categoryLines: cleanCat, billNo: billNo.trim(), terms,
          });
          toast.success(`Bill updated: total ${formatCurrency(result.total)}, balance ${formatCurrency(Math.max(0, result.total - (bill?.paid || 0)))}. Stock/WAC adjusted.`);
        } else if (kind === 'bill' && expense && billData) {
          // Plain bill gains item lines: stock in first, then convert row in
          // place so payments/AP history are preserved.
          const recorded = await recordInventoryPurchase({
            shopId, actor, vendor: vendor || 'Supplier',
            description: memoText || undefined, date, lines: cleanItems,
            payment: { kind: 'unpaid' },
          });
          const updatedData = {
            ...billData, vendor, dueDate: dueDate || date, description: memoText,
            kind: 'inventory' as const, purchaseLines: recorded.lines,
            ...(cleanCat.length ? { categoryLines: cleanCat } : { categoryLines: undefined }),
            billNo: billNo.trim() || undefined, terms,
          };
          const now = new Date().toISOString();
          const { error } = await supabase.from('expenses').update({
            amount: totalWhole, expenseDate: dateIso,
            category: cleanCat[0]?.category || 'Inventory Purchase',
            description: serializeBill(updatedData), updatedAt: now,
          }).eq('id', expense.id);
          if (error) throw new Error(`Stock was added but the bill could not be updated: ${error.message}. Tell your admin before saving again.`);
          const local = await db.expenses.get(expense.id);
          if (local) await db.expenses.put({
            ...local, amount: totalWhole, expenseDate: dateIso,
            category: cleanCat[0]?.category || 'Inventory Purchase',
            description: serializeBill(updatedData), updatedAt: now,
          });
          toast.success(`Bill updated: ${formatCurrency(totalWhole)} payable, stock added at weighted average cost.`);
        } else if (kind === 'expense' && expense && purchaseData) {
          await reverseInventoryPurchase({ shopId, actor, expense });
          const result = await recordInventoryPurchase({
            shopId, actor, vendor: vendor || 'Supplier',
            description: memoText || undefined, date, lines: cleanItems,
            payment: { kind: 'paid', accountId },
            categoryLines: cleanCat, paymentMethod, refNo: refNo.trim(),
          });
          toast.success(`Expense updated: ${formatCurrency(result.total)} paid, stock/WAC corrected. Item lines are inventory, not P&L expense.`);
        } else if (kind === 'expense' && expense) {
          // Plain paid expense gains item lines: stock in, then update row.
          const recorded = await recordInventoryPurchase({
            shopId, actor, vendor: vendor || 'Supplier',
            description: memoText || undefined, date, lines: cleanItems,
            payment: { kind: 'unpaid' },
          });
          await updateExpenseWithAccount({
            shopId, expenseId: expense.id,
            category: cleanCat[0]?.category || 'Inventory Purchase',
            description: serializeInventoryPurchase({
              vendor: vendor || 'Supplier', description: memoText, lines: recorded.lines,
              ...(cleanCat.length ? { categoryLines: cleanCat } : {}),
              paymentMethod, ...(refNo.trim() ? { refNo: refNo.trim() } : {}),
            }),
            amount: totalWhole, expenseDate: dateIso,
            accountId: accountId || null, actor, existingExpense: expense,
          });
          toast.success(`Expense updated: ${formatCurrency(totalWhole)} paid, stock added at weighted average cost.`);
        } else {
          const result = await recordInventoryPurchase({
            shopId, actor, vendor: vendor || 'Supplier',
            description: memoText || undefined, date,
            dueDate: kind === 'bill' ? (dueDate || date) : undefined,
            lines: cleanItems,
            payment: kind === 'bill' ? { kind: 'bill' } : { kind: 'paid', accountId },
            categoryLines: cleanCat,
            billNo: billNo.trim(), terms, paymentMethod, refNo: refNo.trim(),
          });
          toast.success(kind === 'bill'
            ? `Bill recorded: ${formatCurrency(result.total)} payable to ${vendor}. Stock in at weighted average cost; item lines are not P&L expense.`
            : `Expense recorded: ${formatCurrency(result.total)} paid from ${selectedAccount?.name || 'account'}. Stock in at weighted average cost.`);
        }
      } else if (kind === 'bill') {
        // Category-only bill.
        if (expense && billData?.kind === 'inventory') {
          const result = await adjustInventoryBill({
            shopId, actor, expense, vendor,
            description: memoText || undefined, date,
            dueDate: dueDate || date, lines: [],
            categoryLines: cleanCat, billNo: billNo.trim(), terms,
          });
          toast.success(`Bill updated: total ${formatCurrency(result.total)}. Item lines removed, stock reversed.`);
        } else if (expense && billData) {
          const updatedData = {
            ...billData, vendor, dueDate: dueDate || date, description: memoText,
            categoryLines: cleanCat, billNo: billNo.trim() || undefined, terms,
          };
          const now = new Date().toISOString();
          const { error } = await supabase.from('expenses').update({
            category: cleanCat[0].category, amount: totalWhole, expenseDate: dateIso,
            description: serializeBill(updatedData), updatedAt: now,
          }).eq('id', expense.id);
          if (error) throw new Error(error.message);
          const local = await db.expenses.get(expense.id);
          if (local) await db.expenses.put({
            ...local, category: cleanCat[0].category, amount: totalWhole,
            expenseDate: dateIso, description: serializeBill(updatedData), updatedAt: now,
          });
          toast.success(`Bill updated: total ${formatCurrency(totalWhole)}, balance ${formatCurrency(Math.max(0, totalWhole - (bill?.paid || 0)))}.`);
        } else {
          const now = new Date().toISOString();
          const row: ExpenseRow = {
            id: crypto.randomUUID(), shopId,
            category: cleanCat[0].category,
            description: serializeBill({
              vendor, dueDate: dueDate || date, description: memoText, payments: [],
              categoryLines: cleanCat,
              ...(billNo.trim() ? { billNo: billNo.trim() } : {}), terms,
            }),
            amount: totalWhole, expenseDate: dateIso, paidFromAccountId: null,
            createdAtClient: dateIso, createdAt: now, updatedAt: now,
            actorName: actor.actorName, actorRole: actor.actorRole, createdBy: actor.createdBy,
          } as ExpenseRow;
          const { error } = await supabase.from('expenses').insert(row as any);
          if (error) throw new Error(error.message);
          await db.expenses.put(row);
          toast.success(`Bill recorded: ${formatCurrency(totalWhole)} payable to ${vendor}. Expense recognised on ${date}.`);
        }
      } else {
        // Category-only paid expense.
        const description = serializeExpenseTxn({
          payee: vendor, paymentMethod, refNo: refNo.trim(),
          memo: memoText, categoryLines: cleanCat,
        });
        if (expense && purchaseData) {
          await reverseInventoryPurchase({ shopId, actor, expense });
          await recordExpenseWithAccount({
            shopId, category: cleanCat[0].category, description,
            amount: totalWhole, expenseDate: dateIso, accountId, actor,
          });
          toast.success('Expense updated: old inventory purchase reversed, expense recorded.');
        } else if (expense) {
          await updateExpenseWithAccount({
            shopId, expenseId: expense.id, category: cleanCat[0].category,
            description, amount: totalWhole, expenseDate: dateIso,
            accountId: accountId || null, actor, existingExpense: expense,
          });
          toast.success('Expense updated successfully.');
        } else {
          await recordExpenseWithAccount({
            shopId, category: cleanCat[0].category, description,
            amount: totalWhole, expenseDate: dateIso, accountId, actor,
          });
          toast.success(`Expense recorded: ${formatCurrency(totalWhole)} paid from ${selectedAccount?.name || 'account'}.`);
        }
      }
      if (andNew && !isEditing) {
        resetForNew();
        onSaved();
      } else {
        onSaved();
        onClose();
      }
    } catch (e: any) {
      toast.error(friendlyError(e, `The ${kind} could not be saved. Please try again.`), { duration: 8000 });
    } finally { setSaving(false); }
  };

  const title = kind === 'bill'
    ? (isEditing ? `Bill — ${payee || 'Vendor'}` : 'Bill')
    : (isEditing ? 'Expense' : 'Expense');

  return (
    <div className="space-y-5 animate-in fade-in duration-300 pb-16">
      <header className="flex items-center gap-3">
        <button type="button" onClick={onClose} aria-label="Back"
          className="p-2 hover:bg-slate-100 rounded-lg text-slate-500"><ArrowLeft size={20} /></button>
        <div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          <p className="text-slate-500 text-sm">
            {kind === 'bill'
              ? 'Expense on bill date; pay later in full or parts (Accounts Payable).'
              : 'Paid now from cash/bank.'}
          </p>
        </div>
        {bill && (
          <span className={cn('ml-auto px-3 py-1.5 rounded-full text-xs font-bold uppercase tracking-wider',
            bill.status === 'Paid' ? 'bg-emerald-100 text-emerald-700'
            : bill.status === 'Overdue' ? 'bg-rose-100 text-rose-700'
            : bill.status === 'Partially Paid' ? 'bg-blue-100 text-blue-700'
            : 'bg-amber-100 text-amber-700')}>
            {bill.status} · Balance {formatCurrency(Math.max(0, bill.balance))}
          </span>
        )}
      </header>

      <section className="glass-card p-5">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div>
            <label className={labelCls}>{kind === 'bill' ? 'Vendor' : 'Payee'}</label>
            <VendorSelect className={inputCls} value={payee}
              placeholder={kind === 'bill' ? 'Select vendor…' : 'Select payee…'}
              onChange={setPayee} />
          </div>
          {kind === 'expense' ? (
            <>
              <div>
                <label className={labelCls}>Payment account</label>
                <select className={inputCls} value={accountId} disabled={isCashier}
                  onChange={e => setAccountId(e.target.value)}>
                  {expense?.paidFromAccountId == null && isEditing && (
                    <option value="">Legacy (Unlinked)</option>
                  )}
                  {accounts.map(a => {
                    const avail = Math.round(Number(a.balance) || 0)
                      + (expense?.paidFromAccountId === a.id ? oldAmount : 0);
                    return <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(avail)})</option>;
                  })}
                </select>
                {isCashier && <p className="text-[11px] text-slate-500 mt-1">Cashiers pay from Shop Cash only.</p>}
                {exceedsAvailable && selectedAccount && (
                  <p className="text-xs font-semibold text-rose-600 mt-1">
                    Exceeds {selectedAccount.name} balance ({formatCurrency(effectiveAvailable)}).
                  </p>
                )}
              </div>
              <div>
                <label className={labelCls}>Payment date</label>
                <input className={inputCls} type="date" value={date} onChange={e => setDate(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Payment method</label>
                <select className={inputCls} value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)}>
                  {PAYMENT_METHODS.map(m => <option key={m} value={m}>{m}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Ref no. (optional)</label>
                <input className={inputCls} value={refNo} placeholder="Cheque / transfer ref"
                  onChange={e => setRefNo(e.target.value)} />
              </div>
            </>
          ) : (
            <>
              <div>
                <label className={labelCls}>Bill date</label>
                <input className={inputCls} type="date" value={date}
                  onChange={e => {
                    setDate(e.target.value);
                    if (!isEditing) setDueDate(dueDateForTerms(e.target.value, terms));
                  }} />
              </div>
              <div>
                <label className={labelCls}>Terms</label>
                <select className={inputCls} value={terms}
                  onChange={e => { setTerms(e.target.value); setDueDate(dueDateForTerms(date, e.target.value)); }}>
                  {BILL_TERMS.map(t => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Due date</label>
                <input className={inputCls} type="date" value={dueDate} onChange={e => setDueDate(e.target.value)} />
              </div>
              <div>
                <label className={labelCls}>Bill no. (optional)</label>
                <input className={inputCls} value={billNo} placeholder="Supplier bill / invoice no."
                  onChange={e => setBillNo(e.target.value)} />
              </div>
            </>
          )}
        </div>
        {bill && bill.paid > 0 && (
          <p className="mt-4 text-sm font-semibold text-slate-600 bg-slate-50 border border-slate-200 rounded-xl px-4 py-3">
            Amount paid {formatCurrency(bill.paid)} · Balance due {formatCurrency(Math.max(0, bill.balance))}
            <span className="text-slate-400 font-medium"> — total cannot go below amount paid.</span>
          </p>
        )}
      </section>

      {/* Category details */}
      <section className="glass-card overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
          <div>
            <h2 className="font-bold text-slate-900">Category details</h2>
            <p className="text-xs text-slate-500">Expense accounts — hits Profit &amp; Loss on {kind === 'bill' ? 'bill' : 'payment'} date.</p>
          </div>
          <span className="text-sm font-bold text-slate-700">{formatCurrency(catTotal)}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-100">
                {['#', 'Category', 'Description', 'Amount', ''].map(h => (
                  <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {categoryLines.map((line, idx) => (
                <tr key={idx}>
                  <td className="px-4 py-2.5 text-sm text-slate-400 font-bold">{idx + 1}</td>
                  <td className="px-4 py-2.5 min-w-[200px]">
                    <select className={inputCls} value={line.category}
                      onChange={e => setCategoryLines(prev => prev.map((l, i) => i === idx ? { ...l, category: e.target.value } : l))}>
                      {[...new Set([line.category, ...categories])].filter(Boolean)
                        .map(c => <option key={c} value={c}>{c}</option>)}
                    </select>
                  </td>
                  <td className="px-4 py-2.5 min-w-[200px]">
                    <input className={inputCls} value={line.description} placeholder="Description"
                      onChange={e => setCategoryLines(prev => prev.map((l, i) => i === idx ? { ...l, description: e.target.value } : l))} />
                  </td>
                  <td className="px-4 py-2.5 w-40">
                    <input className={cn(inputCls, 'text-right')} type="number" min="0" step="1"
                      value={line.amount} placeholder="0"
                      onChange={e => setCategoryLines(prev => prev.map((l, i) => i === idx ? { ...l, amount: e.target.value } : l))} />
                  </td>
                  <td className="px-4 py-2.5 w-12">
                    <button type="button" aria-label="Remove category line"
                      onClick={() => setCategoryLines(prev => prev.filter((_, i) => i !== idx))}
                      className="p-2 text-rose-500 hover:bg-rose-50 rounded-lg"><Trash2 size={17} /></button>
                  </td>
                </tr>
              ))}
              {categoryLines.length === 0 && (
                <tr><td colSpan={5} className="px-4 py-4 text-sm text-slate-400">No category lines. Add one for a P&amp;L expense, or use Item details only for a stock purchase.</td></tr>
              )}
            </tbody>
          </table>
        </div>
        <div className="px-5 py-3 border-t border-slate-100">
          <button type="button"
            onClick={() => setCategoryLines(prev => [...prev, { category: categories[0] || 'Miscellaneous', description: '', amount: '' }])}
            className="flex items-center gap-1.5 text-sm font-bold text-violet-600 hover:text-violet-700">
            <Plus size={16} /> Add lines
          </button>
        </div>
      </section>

      {/* Item details — always visible */}
      <section className="glass-card overflow-hidden border-2 border-teal-200">
        <div className="px-5 py-4 border-b border-teal-100 bg-teal-50/60 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-bold text-slate-900">Item details</h2>
            <p className="text-xs font-semibold text-teal-700">
              Purchasing stock? Add it here — it goes to inventory, not expense.
            </p>
          </div>
          <span className="text-sm font-bold text-slate-700">{formatCurrency(itemTotal)}</span>
        </div>
        {itemLines.length === 0 ? (
          <div className="px-5 py-5">
            <p className="text-sm text-slate-500 mb-3">
              {itemOptions.length === 0
                ? 'No inventory items yet. Add an item line and create your first item (e.g. Chicken, Rice) right here, or in the Inventory Items tab.'
                : 'Buying chicken, rice, naan or other stock? Add the item, quantity and rate — stock and weighted average cost update on save.'}
            </p>
            <button type="button"
              onClick={() => setItemLines([{ productId: itemOptions[0]?.id || '', description: '', qty: '', rate: '' }])}
              className="flex items-center gap-2 px-5 py-3 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-xl text-sm">
              <Plus size={18} /> Add item
            </button>
          </div>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[880px] text-left">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-100">
                    {['#', 'Item', 'Description', 'Qty', 'Rate', 'Amount', ''].map(h => (
                      <th key={h} className="px-4 py-3 text-[10px] font-bold text-slate-400 uppercase tracking-widest">{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {itemLines.map((line, idx) => {
                    const item = itemOptions.find(i => i.id === line.productId);
                    const amount = (parseFloat(line.qty) || 0) * (parseFloat(line.rate) || 0);
                    return (
                      <React.Fragment key={idx}>
                        <tr>
                          <td className="px-4 py-2.5 text-sm text-slate-400 font-bold">{idx + 1}</td>
                          <td className="px-4 py-2.5 min-w-[260px]">
                            <select className={inputCls} value={line.productId}
                              onChange={e => {
                                if (e.target.value === '__new__') {
                                  if (isCashier) {
                                    toast.error('Only the admin can create a new inventory item. Ask admin to create it, then select it here.');
                                    return;
                                  }
                                  setNewItemFor(idx); return;
                                }
                                setItemLines(prev => prev.map((l, i) => i === idx ? { ...l, productId: e.target.value } : l));
                              }}>
                              <option value="">Select item...</option>
                              <option value="__new__">+ New inventory item</option>
                              {(['ingredient', 'readyMade'] as const).map(k => {
                                const group = itemOptions.filter(i => i.itemKind === k);
                                if (!group.length) return null;
                                return (
                                  <optgroup key={k} label={k === 'ingredient' ? 'Ingredients' : 'Ready-made products'}>
                                    {group.map(i => (
                                      <option key={i.id} value={i.id}>
                                        {i.name} ({i.unit}) — in hand {i.stock}
                                      </option>
                                    ))}
                                  </optgroup>
                                );
                              })}
                            </select>
                            {item && (
                              <p className="text-[11px] font-semibold text-slate-400 mt-1">
                                In hand {item.stock} {item.unit} · WAC {formatCurrency(item.wac)}/{item.unit} · Ledger: Inventory - {item.name}
                              </p>
                            )}
                          </td>
                          <td className="px-4 py-2.5 min-w-[200px]">
                            <input className={inputCls} value={line.description} placeholder="Description"
                              onChange={e => setItemLines(prev => prev.map((l, i) => i === idx ? { ...l, description: e.target.value } : l))} />
                          </td>
                          <td className="px-4 py-2.5 w-32">
                            <input className={cn(inputCls, 'text-right')} type="number" min="0" step="0.001"
                              value={line.qty} placeholder="Qty"
                              onChange={e => setItemLines(prev => prev.map((l, i) => i === idx ? { ...l, qty: e.target.value } : l))} />
                            <p className="text-[11px] text-slate-400 mt-1 text-right">{item?.unit || ''}</p>
                          </td>
                          <td className="px-4 py-2.5 w-36">
                            <input className={cn(inputCls, 'text-right')} type="number" min="0" step="0.01"
                              value={line.rate} placeholder="Rate"
                              onChange={e => setItemLines(prev => prev.map((l, i) => i === idx ? { ...l, rate: e.target.value } : l))} />
                          </td>
                          <td className="px-4 py-2.5 w-36 text-right font-extrabold text-slate-900">
                            {formatCurrency(Math.round(amount * 100) / 100)}
                          </td>
                          <td className="px-4 py-2.5 w-12">
                            <button type="button" aria-label="Remove item line"
                              onClick={() => setItemLines(prev => prev.filter((_, i) => i !== idx))}
                              className="p-2 text-rose-500 hover:bg-rose-50 rounded-lg"><Trash2 size={17} /></button>
                          </td>
                        </tr>
                        {newItemFor === idx && (
                          <tr className="bg-teal-50/70">
                            <td colSpan={7} className="px-4 py-4">
                              <p className="font-bold text-slate-900 text-sm mb-1">New inventory item</p>
                              <p className="text-xs text-slate-500 mb-3">
                                Created with its own ledger account (Inventory - name) and COGS account, then purchased in this same {kind}.
                              </p>
                              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                                <div>
                                  <label className={labelCls}>Item name</label>
                                  <input className={inputCls} value={newItem.name} autoFocus
                                    placeholder="e.g. Chicken"
                                    onChange={e => setNewItem({ ...newItem, name: e.target.value })} />
                                </div>
                                <div>
                                  <label className={labelCls}>Type</label>
                                  <select className={inputCls} value={newItem.kind}
                                    onChange={e => setNewItem({
                                      ...newItem,
                                      kind: e.target.value as 'ingredient' | 'readyMade',
                                      unit: e.target.value === 'readyMade' ? 'piece' : 'kg',
                                    })}>
                                    <option value="ingredient">Ingredient</option>
                                    <option value="readyMade">Ready-made product</option>
                                  </select>
                                </div>
                                <div>
                                  <label className={labelCls}>Unit</label>
                                  <select className={inputCls} value={newItem.unit}
                                    onChange={e => setNewItem({ ...newItem, unit: e.target.value })}>
                                    {INGREDIENT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                                  </select>
                                </div>
                                <div className="flex items-end gap-2">
                                  <button type="button" onClick={createInlineItem} disabled={creatingItem}
                                    className="flex-1 px-4 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-lg text-sm disabled:opacity-50">
                                    {creatingItem ? 'Creating...' : 'Create item'}
                                  </button>
                                  <button type="button" aria-label="Cancel new item"
                                    onClick={() => setNewItemFor(null)}
                                    className="p-2.5 hover:bg-slate-100 rounded-lg text-slate-400"><X size={18} /></button>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="px-5 py-3 border-t border-slate-100">
              <button type="button"
                onClick={() => setItemLines(prev => [...prev, { productId: itemOptions[0]?.id || '', description: '', qty: '', rate: '' }])}
                className="flex items-center gap-1.5 text-sm font-bold text-teal-700 hover:text-teal-800">
                <Plus size={16} /> Add item
              </button>
            </div>
          </>
        )}
      </section>

      <section className="glass-card p-5">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div>
            <label className={labelCls}>Memo</label>
            <textarea className={cn(inputCls, 'h-24 resize-none')} value={memo}
              placeholder={kind === 'bill' ? 'What is this bill for?' : 'What was this expense for?'}
              onChange={e => setMemo(e.target.value)} />
          </div>
          <div className="space-y-2 text-sm lg:pl-16">
            <div className="flex justify-between text-slate-500 font-semibold">
              <span>Category details total</span><span>{formatCurrency(catTotal)}</span>
            </div>
            <div className="flex justify-between text-slate-500 font-semibold">
              <span>Item details total (inventory)</span><span>{formatCurrency(itemTotal)}</span>
            </div>
            <div className="flex justify-between items-baseline border-t-2 border-slate-200 pt-3">
              <span className="font-bold text-slate-900">Total amount</span>
              <span className="text-3xl font-extrabold text-slate-900">{formatCurrency(total)}</span>
            </div>
            {bill && (
              <>
                <div className="flex justify-between text-slate-500 font-semibold">
                  <span>Amount paid</span><span>{formatCurrency(bill.paid)}</span>
                </div>
                <div className="flex justify-between font-bold text-amber-700">
                  <span>Balance due</span><span>{formatCurrency(Math.max(0, total - bill.paid))}</span>
                </div>
              </>
            )}
          </div>
        </div>
      </section>

      <footer className="flex flex-wrap gap-3 justify-end sticky bottom-0 bg-slate-50/90 backdrop-blur py-4">
        <button type="button" onClick={onClose}
          className="px-6 py-3 bg-white border border-slate-300 text-slate-700 font-bold rounded-xl text-sm">
          Cancel
        </button>
        {!isEditing && (
          <button type="button" onClick={() => save(true)} disabled={saving || exceedsAvailable}
            className="px-6 py-3 bg-white border-2 border-violet-600 text-violet-700 font-bold rounded-xl text-sm disabled:opacity-50">
            Save and new
          </button>
        )}
        <button type="button" onClick={() => save(false)} disabled={saving || exceedsAvailable}
          className="px-8 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl text-sm shadow-lg shadow-violet-600/20 disabled:opacity-50">
          {saving ? 'Saving...' : isEditing ? 'Save changes' : kind === 'bill' ? 'Save bill' : 'Save expense'}
        </button>
      </footer>
    </div>
  );
};

export default TransactionForm;

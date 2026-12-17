import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { BookOpen, Plus, Search, X, Check, PackagePlus, AlertTriangle } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import { fetchAllPages } from '../lib/fetchAllPages';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import {
  ACCOUNT_TYPES, accountBalances, cogsAccounts, ensureItemAccounts, inventoryAccounts,
  itemAccountId, linkForItem, reportSection,
  type AccountType, type CoaAccount, type CoaDocument,
} from '../lib/coa';
import { accountLedger, type LedgerEntry } from '../lib/ledger';
import { isCoaConfigProduct, loadCoa, saveCoa } from '../lib/coaStore';
import { coaDeleteBlockReason, inventoryItemDeleteBlockReason } from '../lib/editDelete';
import type { AccountingData } from '../lib/accounting';
import { readyMadeProducts } from '../lib/accounting';
import {
  INGREDIENT_CATEGORY, INGREDIENT_UNITS, READY_MADE_CATEGORY, ingredientValue,
  isIngredient, parseRecipe, purchasedStock, purchasedValue, serializeRecipe,
} from '../lib/recipes';

// Chart of Accounts (QBO-style). Balances are computed from the same records
// as Reports, so COA and reports always tie. Inventory items are created
// here and linked to an Inventory account + COGS account; purchases debit
// the inventory account, sales credit it through COGS at weighted average.

const inputCls = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-violet-500/20';
const labelCls = 'block text-[11px] font-bold uppercase tracking-widest text-slate-400 mb-1.5';

const ChartOfAccounts: React.FC = () => {
  const { shopId } = useAuth();
  const [data, setData] = useState<(AccountingData & { inventoryLogs?: any[] }) | null>(null);
  const [ledgerFor, setLedgerFor] = useState<CoaAccount | null>(null);
  const [coa, setCoa] = useState<CoaDocument | null>(null);
  const [rowId, setRowId] = useState<string | null>(null);
  const [storageOk, setStorageOk] = useState(true);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [showInactive, setShowInactive] = useState(false);
  const [saving, setSaving] = useState(false);
  const [accountForm, setAccountForm] = useState<null | {
    id?: string; name: string; type: AccountType; detailType: string; parentId: string;
  }>(null);
  const [itemForm, setItemForm] = useState<null | {
    name: string; kind: 'ingredient' | 'readyMade'; unit: string;
    openingQty: string; openingRate: string; sellingPrice: string;
    inventoryAccountId: string; cogsAccountId: string; newSubAccount: string;
  }>(null);

  const load = async () => {
    if (!shopId) return;
    setLoading(true);
    try {
      const fetchTable = (table: string, filterCol = 'shopId') =>
        fetchAllPages<any>((from, to) =>
          supabase.from(table).select('*').eq(filterCol, shopId).range(from, to));
      const [sales, expenses, customers, products, accounts, financeTxs, inventoryLogs] = await Promise.all([
        fetchTable('sales'), fetchTable('expenses'), fetchTable('customers'),
        fetchTable('products'), fetchTable('finance_accounts', 'ownerShopId'),
        fetchTable('finance_transactions'), fetchTable('inventory_logs'),
      ]);
      setData({ sales, expenses, customers, products, accounts, financeTxs, inventoryLogs });
      const categories = [...new Set(expenses.map((e: any) => e.category).filter(Boolean))];
      const result = await loadCoa(shopId, categories);
      // Every inventory item gets its own ledger account (Inventory - Rice).
      const itemList = [
        ...products.filter(isIngredient).map((p: any) => ({ id: p.id, name: p.name, kind: 'ingredient' as const })),
        ...readyMadeProducts(products).map((p: any) => ({ id: p.id, name: p.name, kind: 'readyMade' as const })),
      ];
      const ensured = ensureItemAccounts(result.coa, itemList);
      setCoa(ensured.coa);
      setRowId(result.rowId);
      setStorageOk(result.storageOk);
      if (ensured.changed && result.storageOk) {
        try {
          const id = await saveCoa(shopId, result.rowId, ensured.coa);
          setRowId(id);
        } catch (e) {
          console.warn('[COA] item ledger accounts could not be saved yet', e);
          setStorageOk(false);
        }
      }
    } catch (e: any) {
      toast.error(e?.message || 'Chart of Accounts could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [shopId]);

  const balances = useMemo(() => {
    if (!data || !coa) return {} as Record<string, number>;
    const now = new Date();
    const start = new Date(now.getFullYear(), now.getMonth(), 1);
    return accountBalances(data, coa, start, now);
  }, [data, coa]);

  const persist = async (next: CoaDocument, success: string) => {
    if (!shopId || saving) return;
    setSaving(true);
    try {
      const id = await saveCoa(shopId, rowId, next);
      setRowId(id);
      setCoa(next);
      setStorageOk(true);
      toast.success(success);
    } catch (e: any) {
      toast.error(e?.message || 'Could not save. Check connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  const saveAccount = async () => {
    if (!coa || !accountForm) return;
    const name = accountForm.name.trim();
    if (!name) { toast.error('Account name is required.'); return; }
    const duplicate = coa.accounts.some(a =>
      a.name.toLowerCase() === name.toLowerCase() && a.id !== accountForm.id);
    if (duplicate) { toast.error(`An account named "${name}" already exists.`); return; }
    let accounts: CoaAccount[];
    if (accountForm.id) {
      accounts = coa.accounts.map(a => a.id === accountForm.id
        ? { ...a, name, type: a.system ? a.type : accountForm.type,
            detailType: accountForm.detailType.trim() || a.type,
            ...(accountForm.parentId ? { parentId: accountForm.parentId } : { parentId: undefined }) }
        : a);
    } else {
      accounts = [...coa.accounts, {
        id: `acc-${crypto.randomUUID().slice(0, 8)}`, name, type: accountForm.type,
        detailType: accountForm.detailType.trim() || accountForm.type,
        ...(accountForm.parentId ? { parentId: accountForm.parentId } : {}),
        active: true,
      }];
    }
    await persist({ ...coa, accounts }, accountForm.id ? 'Account updated.' : `Account "${name}" created — it is now available in Expenses and Reports.`);
    setAccountForm(null);
  };

  const toggleActive = async (account: CoaAccount) => {
    if (!coa || account.system) return;
    const accounts = coa.accounts.map(a => a.id === account.id ? { ...a, active: !a.active } : a);
    await persist({ ...coa, accounts }, account.active ? `"${account.name}" deactivated.` : `"${account.name}" reactivated.`);
  };

  const deleteAccount = async (account: CoaAccount) => {
    if (!coa) return;
    const reason = coaDeleteBlockReason({
      system: account.system,
      balance: balances[account.id] || 0,
      childCount: coa.accounts.filter(a => a.parentId === account.id).length,
      linkedItemCount: Object.values(coa.itemLinks)
        .filter((l: any) => l.inventoryAccountId === account.id || l.cogsAccountId === account.id).length,
      transactionCount: (data?.expenses || []).filter((e: any) => e.category === account.name).length,
    });
    if (reason) {
      if (!account.system && account.active
        && window.confirm(`"${account.name}" cannot be deleted.\n\n${reason}\n\nDeactivate it instead? It will be hidden from selects and reports lists.`)) {
        await toggleActive(account);
      } else {
        toast.error(reason, { duration: 8000 });
      }
      return;
    }
    if (!window.confirm(`Delete account "${account.name}" (${account.type})? It has no balance or transactions. This cannot be undone.`)) return;
    await persist(
      { ...coa, accounts: coa.accounts.filter(a => a.id !== account.id) },
      `Account "${account.name}" deleted.`,
    );
  };

  const editItem = async (product: any) => {
    if (!coa || saving) return;
    const name = window.prompt('Item name', product.name)?.trim();
    if (!name) return;
    const unit = window.prompt('Unit (kg, litre, piece...)', product.unit || 'kg')?.trim() || product.unit;
    if (name === product.name && unit === product.unit) return;
    if ((data?.products || []).some((p: any) =>
      p.id !== product.id && (p.name || '').toLowerCase() === name.toLowerCase())) {
      toast.error(`"${name}" already exists.`); return;
    }
    setSaving(true);
    try {
      const { data: updated, error } = await supabase.from('products')
        .update({ name, unit, updatedAt: new Date().toISOString() })
        .eq('id', product.id).select('*').single();
      if (error) throw new Error(error.message);
      await db.products.put(updated as any);
      // Rename its ledger account to match (Inventory - <name>).
      const ledgerId = itemAccountId(product.id);
      const nextCoa = {
        ...coa,
        accounts: coa.accounts.map(a => a.id === ledgerId
          && a.name === `Inventory - ${product.name}`
          ? { ...a, name: `Inventory - ${name}` } : a),
      };
      if (JSON.stringify(nextCoa.accounts) !== JSON.stringify(coa.accounts)) {
        const id = await saveCoa(shopId!, rowId, nextCoa);
        setRowId(id); setCoa(nextCoa);
      }
      toast.success(`Item updated to "${name}" (${unit}).`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be updated.');
    } finally { setSaving(false); }
  };

  const deleteItem = async (product: any, kind: 'ingredient' | 'readyMade', qty: number, value: number) => {
    if (!coa || !shopId || saving) return;
    if (kind === 'readyMade' && product.category !== READY_MADE_CATEGORY) {
      toast.error(`"${product.name}" is a menu dish and cannot be deleted here. Switch it to Cooked mode in Recipes, or set opening stock to zero.`, { duration: 8000 });
      return;
    }
    const usedIn = (data?.products || [])
      .filter((p: any) => p.id !== product.id)
      .filter((p: any) => {
        const r = parseRecipe(p.brand);
        return [...r.half, ...r.full, ...r.regular].some(l => l.ingredientId === product.id);
      })
      .map((p: any) => p.name);
    const reason = inventoryItemDeleteBlockReason(qty, value, usedIn);
    if (reason) { toast.error(reason, { duration: 8000 }); return; }
    if (!window.confirm(
      `Delete inventory item "${product.name}" and its ledger account "Inventory - ${product.name}"?\n`
      + 'Stock is zero, so Balance Sheet inventory does not change. Purchase/sale history records stay.')) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('products').delete().eq('id', product.id);
      if (error) throw new Error(error.message);
      await db.products.delete(product.id);
      const ledgerId = itemAccountId(product.id);
      const itemLinks = { ...coa.itemLinks };
      delete itemLinks[product.id];
      const nextCoa = {
        ...coa, itemLinks,
        accounts: coa.accounts.filter(a => a.id !== ledgerId),
      };
      const id = await saveCoa(shopId, rowId, nextCoa);
      setRowId(id); setCoa(nextCoa);
      toast.success(`"${product.name}" and its ledger account deleted.`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be deleted.');
    } finally { setSaving(false); }
  };

  const createItem = async () => {
    if (!coa || !shopId || !itemForm || saving) return;
    const name = itemForm.name.trim();
    if (!name) { toast.error('Item name is required.'); return; }
    // Idempotent retry: if the item row was already created by an earlier
    // attempt whose COA save failed, reuse it instead of blocking/duplicating.
    const existing = (data?.products || []).find((p: any) =>
      !isCoaConfigProduct(p) && (p.name || '').toLowerCase() === name.toLowerCase()
      && (isIngredient(p) || readyMadeProducts([p]).length > 0));
    if (!existing && (data?.products || []).some((p: any) =>
      !isCoaConfigProduct(p) && (p.name || '').toLowerCase() === name.toLowerCase())) {
      toast.error(`"${name}" already exists as a menu dish.`); return;
    }
    setSaving(true);
    try {
      let nextCoa = coa;
      const subName = itemForm.newSubAccount.trim();
      const openingQty = parseFloat(itemForm.openingQty) || 0;
      const openingRate = parseFloat(itemForm.openingRate) || 0;
      const productId = existing?.id || crypto.randomUUID();
      // The item's own ledger account, e.g. Inventory - Rice.
      const ownAccount: CoaAccount = {
        id: itemAccountId(productId),
        name: subName || `Inventory - ${name}`, type: 'Inventory', detailType: 'Inventory',
        parentId: itemForm.inventoryAccountId, active: true,
      };
      if (!nextCoa.accounts.some(a => a.id === ownAccount.id)) {
        nextCoa = { ...nextCoa, accounts: [...nextCoa.accounts, ownAccount] };
      }
      const inventoryAccountId = ownAccount.id;
      if (existing) {
        // Keep the stock already recorded; only fill opening stock when the
        // earlier attempt left it at zero.
        if ((Number(existing.stockQuantity) || 0) === 0 && openingQty > 0) {
          const { error } = await supabase.from('products')
            .update({ stockQuantity: openingQty, costPrice: openingRate, unit: itemForm.unit })
            .eq('id', existing.id);
          if (error) throw new Error(error.message);
        }
      } else {
        const product = {
          id: productId, name, shopId,
          category: itemForm.kind === 'ingredient' ? INGREDIENT_CATEGORY : READY_MADE_CATEGORY,
          unit: itemForm.unit, stockQuantity: openingQty, costPrice: openingRate,
          sellingPrice: parseFloat(itemForm.sellingPrice) || 0, minStockLevel: 0,
          brand: itemForm.kind === 'readyMade'
            ? serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true })
            : null,
          createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        };
        const { error } = await supabase.from('products').insert(product);
        if (error) throw new Error(error.message);
        await db.products.put(product as any);
      }
      nextCoa = {
        ...nextCoa,
        itemLinks: {
          ...nextCoa.itemLinks,
          [productId]: { inventoryAccountId, cogsAccountId: itemForm.cogsAccountId },
        },
      };
      const id = await saveCoa(shopId, rowId, nextCoa);
      setRowId(id);
      setCoa(nextCoa);
      toast.success(existing
        ? `${name} already existed — linked to its ledger account "${ownAccount.name}" and saved. Opening stock kept.`
        : `${name} created with its own ledger account "${ownAccount.name}". Purchase it via Expenses → New transaction → Bill/Expense → Item details → Add item.`);
      setItemForm(null);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be created.');
    } finally {
      setSaving(false);
    }
  };

  const setItemLink = async (productId: string, kind: 'ingredient' | 'readyMade',
    field: 'inventoryAccountId' | 'cogsAccountId', value: string) => {
    if (!coa) return;
    const current = linkForItem(coa, productId, kind);
    await persist(
      { ...coa, itemLinks: { ...coa.itemLinks, [productId]: { ...current, [field]: value } } },
      'Item account link updated.',
    );
  };

  if (loading && !coa) return <LoadingSpinner />;
  if (!coa) return null;

  const visible = coa.accounts
    .filter(a => showInactive || a.active)
    .filter(a => !search || a.name.toLowerCase().includes(search.toLowerCase())
      || a.type.toLowerCase().includes(search.toLowerCase()));
  const sections = [...new Set(visible.map(a => reportSection(a.type)))];
  const items = [
    ...(data?.products || []).filter(isIngredient).map((p: any) => ({
      product: p, kind: 'ingredient' as const,
      qty: Number(p.stockQuantity) || 0, wac: Number(p.costPrice) || 0, value: ingredientValue(p),
    })),
    ...readyMadeProducts(data?.products || []).map((p: any) => {
      const s = purchasedStock(p);
      return { product: p, kind: 'readyMade' as const, qty: s.qty, wac: s.wac, value: purchasedValue(p) };
    }),
  ].sort((a, b) => (a.product.name || '').localeCompare(b.product.name || ''));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2">
            <BookOpen className="text-violet-600" /> Chart of Accounts
          </h2>
          <p className="text-slate-500 text-sm mt-1">
            QBO-style accounts. Balances are computed from sales, bills, expenses and inventory,
            so they tie to Reports. Income/COGS/Expense balances are month-to-date.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" onClick={() => setItemForm({
            name: '', kind: 'ingredient', unit: 'kg', openingQty: '', openingRate: '',
            sellingPrice: '', inventoryAccountId: 'inventory-ingredients',
            cogsAccountId: 'cogs-food', newSubAccount: '',
          })} className="px-4 py-3 bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold rounded-2xl flex items-center gap-2">
            <PackagePlus size={18} /> New Inventory Item
          </button>
          <button type="button" onClick={() => setAccountForm({
            name: '', type: 'Expense', detailType: '', parentId: '',
          })} className="px-4 py-3 bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold rounded-2xl flex items-center gap-2">
            <Plus size={18} /> New Account
          </button>
        </div>
      </div>

      {!storageOk && (
        <div className="p-4 bg-amber-50 border border-amber-200 rounded-2xl text-sm font-semibold text-amber-800 flex gap-2">
          <AlertTriangle size={18} /> Stored chart could not be loaded — showing the standard accounts.
          Saving will retry; check connection if it fails.
        </div>
      )}

      <div className="flex flex-wrap gap-3 items-center">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className={cn(inputCls, 'pl-11')} placeholder="Search accounts..."
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold text-slate-600">
          <input type="checkbox" checked={showInactive} onChange={e => setShowInactive(e.target.checked)} />
          Show inactive
        </label>
      </div>

      {sections.map(section => (
        <div key={section} className="glass-card p-6">
          <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider mb-3">{section}</h3>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[680px]">
              <thead>
                <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                  {['Account Name', 'Type', 'Detail Type', 'Balance', 'Status', ''].map(h => (
                    <th key={h} className="py-2.5 px-3 font-bold">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {visible.filter(a => reportSection(a.type) === section).map(account => (
                  <tr key={account.id} className={cn(!account.active && 'opacity-50')}>
                    <td className={cn('py-3 px-3 text-sm font-bold text-slate-900', account.parentId && 'pl-8')}>
                      {account.name}
                    </td>
                    <td className="py-3 px-3 text-sm text-slate-600">{account.type}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{account.detailType}</td>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{formatCurrency(balances[account.id] || 0)}</td>
                    <td className="py-3 px-3">
                      <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                        account.active ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500')}>
                        {account.active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <button type="button" className="text-sm font-bold text-teal-600 mr-3"
                        onClick={() => setLedgerFor(account)}>Ledger</button>
                      <button type="button" className="text-sm font-bold text-violet-600 mr-3"
                        onClick={() => setAccountForm({
                          id: account.id, name: account.name, type: account.type,
                          detailType: account.detailType, parentId: account.parentId || '',
                        })}>Edit</button>
                      {!account.system && (
                        <button type="button" className="text-sm font-bold text-slate-500 mr-3"
                          onClick={() => toggleActive(account)}>
                          {account.active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      )}
                      <button type="button" className="text-sm font-bold text-rose-600"
                        onClick={() => deleteAccount(account)}>
                        Delete
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}

      <div className="glass-card p-6">
        <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider mb-1">
          Inventory Items &amp; Their Accounts
        </h3>
        <p className="text-xs text-slate-400 mb-3">
          Purchases debit the item's Inventory account; sales credit it through its COGS account.
          Assign a sub-account (create one with New Account, type Inventory) to split balances per item group.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[820px]">
            <thead>
              <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                {['Item', 'Kind', 'Stock', 'WAC', 'Value', 'Inventory Account', 'COGS Account', 'Actions'].map(h => (
                  <th key={h} className="py-2.5 px-3 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {items.map(({ product, kind, qty, wac, value }) => {
                const link = linkForItem(coa, product.id, kind);
                return (
                  <tr key={product.id}>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{product.name}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{kind === 'ingredient' ? 'Ingredient' : 'Ready-made'}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{qty} {product.unit || ''}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{formatCurrency(wac)}</td>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{formatCurrency(value)}</td>
                    <td className="py-3 px-3">
                      <select className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                        value={link.inventoryAccountId}
                        onChange={e => setItemLink(product.id, kind, 'inventoryAccountId', e.target.value)}>
                        {inventoryAccounts(coa).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </td>
                    <td className="py-3 px-3">
                      <select className="px-2 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs font-semibold"
                        value={link.cogsAccountId}
                        onChange={e => setItemLink(product.id, kind, 'cogsAccountId', e.target.value)}>
                        {cogsAccounts(coa).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                      </select>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap">
                      <button type="button" className="text-sm font-bold text-violet-600 mr-3"
                        onClick={() => editItem(product)}>Edit</button>
                      <button type="button" className="text-sm font-bold text-rose-600"
                        onClick={() => deleteItem(product, kind, qty, value)}>Delete</button>
                    </td>
                  </tr>
                );
              })}
              {items.length === 0 && (
                <tr><td colSpan={8} className="py-10 text-center text-slate-400 font-semibold">
                  No inventory items yet. Use New Inventory Item above, or load ingredients in Recipes.
                </td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {ledgerFor && data && (() => {
        const entries: LedgerEntry[] = accountLedger(data, coa, ledgerFor,
          items.map(i => ({ product: i.product, kind: i.kind })));
        const closing = entries.length ? entries[entries.length - 1].runningBalance : 0;
        const closingQty = entries.length ? entries[entries.length - 1].runningQty : 0;
        return (
          <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-50 p-4">
            <div className="bg-white rounded-[28px] w-full max-w-4xl max-h-[92vh] overflow-y-auto">
              <div className="p-6 border-b border-slate-100 flex justify-between items-start">
                <div>
                  <h3 className="text-lg font-black text-slate-900">{ledgerFor.name} — Ledger</h3>
                  <p className="text-xs text-slate-400 mt-1">
                    {ledgerFor.type} · {ledgerFor.detailType} · Closing balance {formatCurrency(closing)}
                    {ledgerFor.type === 'Inventory' && ` · Qty on hand ${closingQty}`}
                  </p>
                </div>
                <button type="button" onClick={() => setLedgerFor(null)}><X size={20} /></button>
              </div>
              <div className="p-6 overflow-x-auto">
                <table className="w-full text-left border-collapse min-w-[820px]">
                  <thead>
                    <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                      {['Date', 'Type', 'Description', 'Qty In', 'Qty Out', 'Rate', 'Debit', 'Credit', 'Running Qty', 'Balance'].map(h => (
                        <th key={h} className="py-2.5 px-2 font-bold">{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entries.map((entry, idx) => (
                      <tr key={idx}>
                        <td className="py-2.5 px-2 text-xs font-semibold text-slate-600 whitespace-nowrap">
                          {entry.date === '0000-01-01' ? 'Opening' : entry.date}
                        </td>
                        <td className="py-2.5 px-2 text-xs font-bold text-slate-900 whitespace-nowrap">{entry.type}</td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">{entry.description}</td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">{entry.qtyIn || '-'}</td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">{entry.qtyOut || '-'}</td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">{entry.rate ? formatCurrency(entry.rate) : '-'}</td>
                        <td className="py-2.5 px-2 text-xs font-semibold text-slate-900">{entry.debit ? formatCurrency(entry.debit) : '-'}</td>
                        <td className="py-2.5 px-2 text-xs font-semibold text-slate-900">{entry.credit ? formatCurrency(entry.credit) : '-'}</td>
                        <td className="py-2.5 px-2 text-xs text-slate-600">{ledgerFor.type === 'Inventory' ? entry.runningQty : '-'}</td>
                        <td className="py-2.5 px-2 text-xs font-bold text-slate-900">{formatCurrency(entry.runningBalance)}</td>
                      </tr>
                    ))}
                    {entries.length === 0 && (
                      <tr><td colSpan={10} className="py-10 text-center text-slate-400 font-semibold">
                        No entries yet for this account.
                      </td></tr>
                    )}
                  </tbody>
                </table>
                <p className="text-[11px] text-slate-400 mt-4">
                  Derived from recorded purchases, bills, sales COGS, adjustments and opening stock.
                  Stock entered before ledger records appears as one Opening / prior balance line, so the
                  closing balance ties to the Chart of Accounts, Balance Sheet and Inventory report.
                </p>
              </div>
            </div>
          </div>
        );
      })()}

      {accountForm && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-[28px] w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex justify-between items-center">
              <h3 className="text-lg font-black text-slate-900">{accountForm.id ? 'Edit Account' : 'New Account'}</h3>
              <button type="button" onClick={() => setAccountForm(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className={labelCls}>Account Name</label>
                <input className={inputCls} value={accountForm.name} placeholder="e.g. Staff Food"
                  onChange={e => setAccountForm({ ...accountForm, name: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Account Type</label>
                <select className={inputCls} value={accountForm.type} disabled={!!accountForm.id && coa.accounts.find(a => a.id === accountForm.id)?.system}
                  onChange={e => setAccountForm({ ...accountForm, type: e.target.value as AccountType })}>
                  {ACCOUNT_TYPES.map(t => <option key={t} value={t}>{t === 'Cash' ? 'Cash (Cash on hand)' : t}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Detail Type</label>
                <input className={inputCls} value={accountForm.detailType} placeholder="e.g. Utilities"
                  onChange={e => setAccountForm({ ...accountForm, detailType: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Sub-account of (optional)</label>
                <select className={inputCls} value={accountForm.parentId}
                  onChange={e => setAccountForm({ ...accountForm, parentId: e.target.value })}>
                  <option value="">— None —</option>
                  {coa.accounts.filter(a => a.type === accountForm.type && a.id !== accountForm.id)
                    .map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <p className="text-[11px] font-semibold text-slate-400">
                Expense accounts appear immediately in Expenses; Inventory accounts can be
                assigned to items below; all accounts appear in Reports.
              </p>
              <button type="button" onClick={saveAccount} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] flex items-center justify-center gap-2 disabled:opacity-50">
                <Check size={20} /> {saving ? 'Saving...' : 'Save Account'}
              </button>
            </div>
          </div>
        </div>
      )}

      {itemForm && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-[28px] w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex justify-between items-center">
              <h3 className="text-lg font-black text-slate-900">New Inventory Item</h3>
              <button type="button" onClick={() => setItemForm(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex bg-slate-100 rounded-2xl p-1">
                {([['ingredient', 'Ingredient'], ['readyMade', 'Ready-made Product']] as const).map(([key, label]) => (
                  <button key={key} type="button"
                    onClick={() => setItemForm({
                      ...itemForm, kind: key,
                      unit: key === 'ingredient' ? 'kg' : 'piece',
                      inventoryAccountId: key === 'ingredient' ? 'inventory-ingredients' : 'inventory-ready-made',
                    })}
                    className={cn('flex-1 px-3 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl',
                      itemForm.kind === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
                    {label}
                  </button>
                ))}
              </div>
              <div>
                <label className={labelCls}>Item Name</label>
                <input className={inputCls} value={itemForm.name}
                  placeholder={itemForm.kind === 'ingredient' ? 'e.g. Chicken' : 'e.g. Cold Drink 1.5L'}
                  onChange={e => setItemForm({ ...itemForm, name: e.target.value })} />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className={labelCls}>Unit</label>
                  <select className={inputCls} value={itemForm.unit}
                    onChange={e => setItemForm({ ...itemForm, unit: e.target.value })}>
                    {[...new Set([...INGREDIENT_UNITS, 'piece', 'portion'])].map(u =>
                      <option key={u} value={u}>{u}</option>)}
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Opening Qty</label>
                  <input className={inputCls} type="number" min="0" step="0.001" value={itemForm.openingQty}
                    onChange={e => setItemForm({ ...itemForm, openingQty: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Opening Rate (Rs)</label>
                  <input className={inputCls} type="number" min="0" step="0.01" value={itemForm.openingRate}
                    onChange={e => setItemForm({ ...itemForm, openingRate: e.target.value })} />
                </div>
              </div>
              {itemForm.kind === 'readyMade' && (
                <div>
                  <label className={labelCls}>Selling Price (Rs)</label>
                  <input className={inputCls} type="number" min="0" step="1" value={itemForm.sellingPrice}
                    onChange={e => setItemForm({ ...itemForm, sellingPrice: e.target.value })} />
                </div>
              )}
              <div>
                <label className={labelCls}>Inventory Group (own ledger account is created under it)</label>
                <select className={inputCls} value={itemForm.inventoryAccountId}
                  onChange={e => setItemForm({ ...itemForm, inventoryAccountId: e.target.value })}>
                  {inventoryAccounts(coa).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Ledger Account Name (optional)</label>
                <input className={inputCls} value={itemForm.newSubAccount}
                  placeholder="Defaults to Inventory - Item Name"
                  onChange={e => setItemForm({ ...itemForm, newSubAccount: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>COGS Account</label>
                <select className={inputCls} value={itemForm.cogsAccountId}
                  onChange={e => setItemForm({ ...itemForm, cogsAccountId: e.target.value })}>
                  {cogsAccounts(coa).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
              <button type="button" onClick={createItem} disabled={saving}
                className="w-full h-14 bg-teal-600 hover:bg-teal-700 text-white font-bold rounded-[20px] flex items-center justify-center gap-2 disabled:opacity-50">
                <Check size={20} /> {saving ? 'Creating...' : 'Create Inventory Item'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ChartOfAccounts;

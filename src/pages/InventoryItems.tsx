import React, { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { ArrowLeft, Boxes, Check, PackagePlus, Search, Trash2, X } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import { fetchAllPages } from '../lib/fetchAllPages';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { LedgerEntriesTable } from '../components/LedgerDetailTable';
import {
  cogsAccounts, ensureItemAccounts, inventoryAccounts, itemAccountId, linkForItem,
  type CoaAccount, type CoaDocument,
} from '../lib/coa';
import { isCoaConfigProduct, loadCoa, saveCoa } from '../lib/coaStore';
import { inventoryItemDeleteBlockReason } from '../lib/editDelete';
import { itemLedger, type LedgerData } from '../lib/ledger';
import { readyMadeProducts } from '../lib/accounting';
import {
  applyResetToCoa, planInventoryReset, resetDishBrand, type ResetPlan,
} from '../lib/inventoryReset';
import {
  INGREDIENT_CATEGORY, INGREDIENT_UNITS, READY_MADE_CATEGORY, ingredientValue,
  isIngredient, parseRecipe, purchasedStock, purchasedValue, serializeRecipe,
} from '../lib/recipes';

// Inventory Items (QBO Products & Services style): every inventory item,
// qty on hand, weighted average rate and asset value; click an item for
// its full history (when qty was purchased, at what rate, sale use,
// adjustments, running qty/balance). Items are created here or in the
// Chart of Accounts — same flow, each with its own ledger account.

const inputCls = 'w-full px-4 py-3 bg-slate-50 border border-slate-200 rounded-2xl text-sm font-semibold focus:outline-none focus:ring-2 focus:ring-violet-500/20';
const labelCls = 'block text-[11px] font-bold uppercase tracking-widest text-slate-400 mb-1.5';

interface ItemRow {
  product: any;
  kind: 'ingredient' | 'readyMade';
  qty: number;
  wac: number;
  value: number;
  initialized: boolean;
}

const InventoryItems: React.FC = () => {
  const { shopId } = useAuth();
  const [data, setData] = useState<LedgerData | null>(null);
  const [coa, setCoa] = useState<CoaDocument | null>(null);
  const [rowId, setRowId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'ingredient' | 'readyMade'>('all');
  const [detailId, setDetailId] = useState<string | null>(null);
  const [resetPlan, setResetPlan] = useState<ResetPlan | null>(null);
  const [itemForm, setItemForm] = useState<null | {
    name: string; kind: 'ingredient' | 'readyMade'; unit: string;
    openingQty: string; openingRate: string; sellingPrice: string;
    inventoryAccountId: string; cogsAccountId: string;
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
      const itemList = [
        ...products.filter(isIngredient).map((p: any) => ({ id: p.id, name: p.name, kind: 'ingredient' as const })),
        ...readyMadeProducts(products).map((p: any) => ({ id: p.id, name: p.name, kind: 'readyMade' as const })),
      ];
      const ensured = ensureItemAccounts(result.coa, itemList);
      setCoa(ensured.coa);
      setRowId(result.rowId);
      if (ensured.changed && result.storageOk) {
        try {
          setRowId(await saveCoa(shopId, result.rowId, ensured.coa));
        } catch (e) {
          console.warn('[Inventory Items] item ledger accounts could not be saved yet', e);
        }
      }
    } catch (e: any) {
      toast.error(e?.message || 'Inventory Items could not be loaded.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, [shopId]);

  // Listed items: ingredients + ready-made products + purchased menu dishes
  // whose stock has been set. A purchased dish with stock "not set" is not
  // an inventory item yet (it appears after opening stock / first purchase).
  const items: ItemRow[] = useMemo(() => {
    if (!data) return [];
    const rows: ItemRow[] = [
      ...(data.products || []).filter(isIngredient).map((p: any) => ({
        product: p, kind: 'ingredient' as const,
        qty: Number(p.stockQuantity) || 0, wac: Number(p.costPrice) || 0,
        value: ingredientValue(p), initialized: true,
      })),
      ...readyMadeProducts(data.products || [])
        .filter((p: any) => p.category === READY_MADE_CATEGORY || purchasedStock(p).initialized)
        .map((p: any) => {
          const s = purchasedStock(p);
          return {
            product: p, kind: 'readyMade' as const, qty: s.qty, wac: s.wac,
            value: purchasedValue(p), initialized: s.initialized,
          };
        }),
    ];
    return rows.sort((a, b) => (a.product.name || '').localeCompare(b.product.name || ''));
  }, [data]);

  const visible = items
    .filter(i => kindFilter === 'all' || i.kind === kindFilter)
    .filter(i => !search || (i.product.name || '').toLowerCase().includes(search.toLowerCase()));
  const totalValue = items.reduce((acc, i) => acc + i.value, 0);
  const detail = items.find(i => i.product.id === detailId) || null;

  const createItem = async () => {
    if (!coa || !shopId || !itemForm || saving) return;
    const name = itemForm.name.trim();
    if (!name) { toast.error('Item name is required.'); return; }
    const existing = (data?.products || []).find((p: any) =>
      !isCoaConfigProduct(p) && (p.name || '').toLowerCase() === name.toLowerCase()
      && (isIngredient(p) || readyMadeProducts([p]).length > 0));
    if (!existing && (data?.products || []).some((p: any) =>
      !isCoaConfigProduct(p) && (p.name || '').toLowerCase() === name.toLowerCase())) {
      toast.error(`"${name}" already exists as a menu dish.`); return;
    }
    setSaving(true);
    try {
      const openingQty = parseFloat(itemForm.openingQty) || 0;
      const openingRate = parseFloat(itemForm.openingRate) || 0;
      const productId = existing?.id || crypto.randomUUID();
      const ownAccount: CoaAccount = {
        id: itemAccountId(productId), name: `Inventory - ${name}`,
        type: 'Inventory', detailType: 'Inventory',
        parentId: itemForm.inventoryAccountId, active: true,
      };
      let nextCoa = coa;
      if (!nextCoa.accounts.some(a => a.id === ownAccount.id)) {
        nextCoa = { ...nextCoa, accounts: [...nextCoa.accounts, ownAccount] };
      }
      if (existing) {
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
          [productId]: { inventoryAccountId: ownAccount.id, cogsAccountId: itemForm.cogsAccountId },
        },
      };
      setRowId(await saveCoa(shopId, rowId, nextCoa));
      setCoa(nextCoa);
      toast.success(existing
        ? `${name} already existed — linked to "${ownAccount.name}". Opening stock kept.`
        : `${name} created with ledger account "${ownAccount.name}". Purchase it via Expenses → New transaction → Bill/Expense → Item details → Add item.`);
      setItemForm(null);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be created.');
    } finally {
      setSaving(false);
    }
  };

  const editItem = async (row: ItemRow) => {
    if (!coa || saving) return;
    const { product } = row;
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
      const ledgerId = itemAccountId(product.id);
      const nextCoa = {
        ...coa,
        accounts: coa.accounts.map(a => a.id === ledgerId
          && a.name === `Inventory - ${product.name}`
          ? { ...a, name: `Inventory - ${name}` } : a),
      };
      if (JSON.stringify(nextCoa.accounts) !== JSON.stringify(coa.accounts)) {
        setRowId(await saveCoa(shopId!, rowId, nextCoa));
        setCoa(nextCoa);
      }
      toast.success(`Item updated to "${name}" (${unit}).`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be updated.');
    } finally { setSaving(false); }
  };

  const deleteItem = async (row: ItemRow) => {
    if (!coa || !shopId || saving) return;
    const { product, kind, qty, value } = row;
    const isMenuDish = kind === 'readyMade' && product.category !== READY_MADE_CATEGORY;
    const usedIn = (data?.products || [])
      .filter((p: any) => p.id !== product.id)
      .filter((p: any) => {
        const r = parseRecipe(p.brand);
        return [...r.half, ...r.full, ...r.regular].some(l => l.ingredientId === product.id);
      })
      .map((p: any) => p.name);
    const reason = inventoryItemDeleteBlockReason(qty, value, usedIn);
    if (reason) { toast.error(reason, { duration: 8000 }); return; }
    if (!window.confirm(isMenuDish
      ? `Remove "${product.name}" from inventory? The dish stays on the menu; only its purchased stock/WAC is reset to not set.`
      : `Delete inventory item "${product.name}" and its ledger account "Inventory - ${product.name}"? Stock is zero, so Balance Sheet inventory does not change. Purchase/sale history records stay.`)) return;
    setSaving(true);
    try {
      if (isMenuDish) {
        const { error } = await supabase.from('products')
          .update({
            brand: resetDishBrand(product.brand), stockQuantity: 9999, costPrice: 0,
            updatedAt: new Date().toISOString(),
          })
          .eq('id', product.id);
        if (error) throw new Error(error.message);
      } else {
        const { error } = await supabase.from('products').delete().eq('id', product.id);
        if (error) throw new Error(error.message);
        await db.products.delete(product.id);
      }
      const itemLinks = { ...coa.itemLinks };
      delete itemLinks[product.id];
      const nextCoa = {
        ...coa, itemLinks,
        accounts: coa.accounts.filter(a => a.id !== itemAccountId(product.id)),
      };
      setRowId(await saveCoa(shopId, rowId, nextCoa));
      setCoa(nextCoa);
      setDetailId(null);
      toast.success(isMenuDish
        ? `"${product.name}" removed from inventory (dish kept on menu).`
        : `"${product.name}" and its ledger account deleted.`);
      await load();
    } catch (e: any) {
      toast.error(e?.message || 'Item could not be deleted.');
    } finally { setSaving(false); }
  };

  /** Fresh start: remove all inventory items created so far (dishes kept). */
  const executeReset = async () => {
    if (!coa || !shopId || !data || !resetPlan || saving) return;
    const plan = resetPlan;
    setSaving(true);
    try {
      // 1) Delete ingredient + ready-made item rows.
      for (const item of plan.deleteProducts) {
        const { error } = await supabase.from('products').delete().eq('id', item.id);
        if (error) throw new Error(error.message);
        await db.products.delete(item.id);
      }
      // 2) Reset ready-made menu dishes to stock not set (dish kept).
      for (const dish of plan.resetDishes) {
        const product = (data.products || []).find((p: any) => p.id === dish.id);
        const { error } = await supabase.from('products')
          .update({
            brand: resetDishBrand(product?.brand), stockQuantity: 9999, costPrice: 0,
            updatedAt: new Date().toISOString(),
          })
          .eq('id', dish.id);
        if (error) throw new Error(error.message);
      }
      // 3) Clear recipe lines that referenced removed ingredients.
      for (const change of plan.recipeChanges) {
        const { error } = await supabase.from('products')
          .update({ brand: change.newBrand, updatedAt: new Date().toISOString() })
          .eq('id', change.id);
        if (error) throw new Error(error.message);
      }
      // 4) Remove per-item ledger accounts + links from the COA document.
      const nextCoa = applyResetToCoa(coa, plan);
      setRowId(await saveCoa(shopId, rowId, nextCoa));
      setCoa(nextCoa);
      setResetPlan(null);
      setDetailId(null);
      toast.success(
        `Fresh start done: ${plan.deleteProducts.length} inventory item(s) removed, `
        + `${plan.menuDishesKept} menu dishes kept. Create items from the start via New Item or Chart of Accounts.`,
        { duration: 8000 },
      );
      await load();
    } catch (e: any) {
      toast.error(
        `${e?.message || 'Reset could not finish.'} Nothing is duplicated by retrying — tap Remove all inventory items again to finish what remains.`,
        { duration: 10000 },
      );
      await load();
    } finally {
      setSaving(false);
    }
  };

  if (loading && !data) return <LoadingSpinner />;
  if (!coa || !data) return null;

  const accountName = (id: string) => coa.accounts.find(a => a.id === id)?.name || id;

  if (detail) {
    const entries = itemLedger(data, detail.product, detail.kind)
      .map(e => ({ ...e, itemName: detail.product.name }));
    const link = linkForItem(coa, detail.product.id, detail.kind);
    const selling = Number(detail.product.sellingPrice) || 0;
    const margin = selling > 0 ? ((selling - detail.wac) / selling) * 100 : null;
    return (
      <div className="space-y-6">
        <button type="button" onClick={() => setDetailId(null)}
          className="flex items-center gap-2 text-sm font-bold text-violet-600">
          <ArrowLeft size={16} /> Back to Inventory Items
        </button>
        <div className="glass-card p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 className="text-2xl font-black text-slate-900">{detail.product.name}</h2>
              <p className="text-slate-500 text-sm mt-1">
                {detail.kind === 'ingredient' ? 'Ingredient' : 'Ready-made Product'} · {detail.product.unit || ''}
                {' · Ledger: '}{accountName(link.inventoryAccountId)}
                {' · COGS: '}{accountName(link.cogsAccountId)}
              </p>
            </div>
            <div className="flex gap-2">
              <button type="button" onClick={() => editItem(detail)}
                className="px-4 py-2.5 bg-white border border-slate-300 text-slate-700 text-sm font-bold rounded-2xl">
                Edit
              </button>
              <button type="button" onClick={() => deleteItem(detail)}
                className="px-4 py-2.5 bg-white border border-rose-200 text-rose-600 text-sm font-bold rounded-2xl">
                Delete
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mt-5">
            {[
              ['Qty on Hand', `${detail.qty} ${detail.product.unit || ''}`],
              ['WAC Rate', formatCurrency(detail.wac)],
              ['Asset Value', formatCurrency(detail.value)],
              ['Selling Price', selling ? formatCurrency(selling) : '-'],
              ['Margin', margin != null ? `${margin.toFixed(1)}%` : '-'],
            ].map(([label, value]) => (
              <div key={label} className="bg-slate-50 rounded-2xl p-4">
                <div className="text-[10px] font-bold uppercase tracking-widest text-slate-400">{label}</div>
                <div className="text-lg font-black text-slate-900 mt-1">{value}</div>
              </div>
            ))}
          </div>
        </div>
        <div className="glass-card p-6">
          <h3 className="text-sm font-extrabold text-slate-900 uppercase tracking-wider mb-1">
            Item History — purchases, sale use and adjustments
          </h3>
          <p className="text-xs text-slate-400 mb-3">
            Every quantity purchase (date, vendor, bill/expense reference, qty, rate), opening stock,
            sale consumption and adjustment, with running qty and balance. Closing balance ties to
            the Chart of Accounts, Balance Sheet and Inventory Valuation.
          </p>
          <LedgerEntriesTable entries={entries} showQty />
          {entries.length === 0 && (
            <p className="text-sm text-slate-400 font-semibold py-4">
              No transactions yet. Purchase this item via Expenses → New transaction → Bill/Expense → Item details → Add item.
            </p>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-2xl font-black text-slate-900 flex items-center gap-2">
            <Boxes className="text-violet-600" /> Inventory Items
          </h2>
          <p className="text-slate-500 text-sm mt-1">
            Qty on hand, weighted average rate and asset value per item. Click an item for its
            full purchase / sale history. Total ties to Balance Sheet inventory.
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" disabled={saving}
            onClick={() => setResetPlan(planInventoryReset(data.products, coa, data.expenses, data.sales))}
            className="px-4 py-3 bg-white border border-rose-200 text-rose-600 text-sm font-bold rounded-2xl flex items-center gap-2 disabled:opacity-50">
            <Trash2 size={18} /> Remove all inventory items
          </button>
          <button type="button" onClick={() => setItemForm({
            name: '', kind: 'ingredient', unit: 'kg', openingQty: '', openingRate: '',
            sellingPrice: '', inventoryAccountId: 'inventory-ingredients', cogsAccountId: 'cogs-food',
          })} className="px-4 py-3 bg-teal-600 hover:bg-teal-700 text-white text-sm font-bold rounded-2xl flex items-center gap-2">
            <PackagePlus size={18} /> New Item
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-3 items-center">
        <div className="relative flex-1 min-w-[220px]">
          <Search size={18} className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className={cn(inputCls, 'pl-11')} placeholder="Search items..."
            value={search} onChange={e => setSearch(e.target.value)} />
        </div>
        <div className="flex bg-slate-100 rounded-2xl p-1">
          {([['all', 'All'], ['ingredient', 'Ingredients'], ['readyMade', 'Ready-made']] as const).map(([key, label]) => (
            <button key={key} type="button" onClick={() => setKindFilter(key)}
              className={cn('px-3 py-2 text-xs font-bold uppercase tracking-widest rounded-xl',
                kindFilter === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="glass-card p-6">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-[980px]">
            <thead>
              <tr className="text-slate-400 text-[10px] uppercase tracking-widest border-b border-slate-100">
                {['Item', 'Type', 'Unit', 'Qty on Hand', 'WAC Rate', 'Asset Value',
                  'Ledger Account', 'COGS Account', 'Status', 'Actions'].map(h => (
                  <th key={h} className="py-2.5 px-3 font-bold whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map(row => {
                const link = linkForItem(coa, row.product.id, row.kind);
                return (
                  <tr key={row.product.id} className="hover:bg-slate-50 cursor-pointer"
                    onClick={() => setDetailId(row.product.id)}>
                    <td className="py-3 px-3 text-sm font-bold text-violet-700">{row.product.name}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">
                      {row.kind === 'ingredient' ? 'Ingredient' : 'Ready-made'}
                    </td>
                    <td className="py-3 px-3 text-sm text-slate-600">{row.product.unit || '-'}</td>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{row.qty}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{formatCurrency(row.wac)}</td>
                    <td className="py-3 px-3 text-sm font-bold text-slate-900">{formatCurrency(row.value)}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{accountName(link.inventoryAccountId)}</td>
                    <td className="py-3 px-3 text-sm text-slate-600">{accountName(link.cogsAccountId)}</td>
                    <td className="py-3 px-3">
                      <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                        row.qty > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700')}>
                        {row.qty > 0 ? 'In Stock' : 'Out of Stock'}
                      </span>
                    </td>
                    <td className="py-3 px-3 whitespace-nowrap" onClick={e => e.stopPropagation()}>
                      <button type="button" className="text-sm font-bold text-violet-600 mr-3"
                        onClick={() => editItem(row)}>Edit</button>
                      <button type="button" className="text-sm font-bold text-rose-600"
                        onClick={() => deleteItem(row)}>Delete</button>
                    </td>
                  </tr>
                );
              })}
              {visible.length === 0 && (
                <tr><td colSpan={10} className="py-10 text-center text-slate-400 font-semibold">
                  No inventory items. Use New Item above, or create items in the Chart of Accounts.
                </td></tr>
              )}
            </tbody>
            <tfoot>
              <tr className="border-t border-slate-300">
                <td className="py-3 px-3 text-sm font-black text-slate-900" colSpan={5}>
                  TOTAL ({items.length} item{items.length === 1 ? '' : 's'})
                </td>
                <td className="py-3 px-3 text-sm font-black text-slate-900">{formatCurrency(totalValue)}</td>
                <td colSpan={4} />
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {resetPlan && (
        <div className="fixed inset-0 bg-slate-900/50 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-[28px] w-full max-w-lg max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex justify-between items-start">
              <h3 className="text-lg font-black text-slate-900">Remove all inventory items?</h3>
              <button type="button" onClick={() => setResetPlan(null)}><X size={20} /></button>
            </div>
            <div className="p-6 space-y-4 text-sm text-slate-700">
              {resetPlan.isEmpty ? (
                <p className="font-semibold">There are no inventory items to remove. Inventory is already at a fresh start.</p>
              ) : (
                <>
                  <p>
                    This removes <strong>{resetPlan.deleteProducts.length} inventory item(s)</strong> created
                    so far, with their ledger accounts, so you can create items from the start:
                  </p>
                  <ul className="bg-slate-50 rounded-2xl p-4 space-y-1 max-h-48 overflow-y-auto">
                    {resetPlan.deleteProducts.map(i => (
                      <li key={i.id} className="font-semibold">
                        {i.name} <span className="text-slate-400 font-normal">
                          ({i.kind === 'ingredient' ? 'Ingredient' : 'Ready-made'})
                        </span>
                      </li>
                    ))}
                    {resetPlan.resetDishes.map(d => (
                      <li key={d.id} className="font-semibold">
                        {d.name} <span className="text-slate-400 font-normal">
                          (menu dish kept — purchased stock reset to not set)
                        </span>
                      </li>
                    ))}
                  </ul>
                  <ul className="space-y-1.5 list-disc pl-5">
                    <li><strong>{resetPlan.menuDishesKept} menu dishes are kept</strong> with their prices.</li>
                    <li>Sales, bills, expenses, customers and standard accounts are <strong>not</strong> deleted.</li>
                    {resetPlan.recipeChanges.length > 0 && (
                      <li>
                        Recipe lines using removed ingredients are cleared in{' '}
                        {resetPlan.recipeChanges.length} dish(es):{' '}
                        {resetPlan.recipeChanges.map(c => c.name).join(', ')}.
                        Re-enter recipes after creating items again.
                      </li>
                    )}
                    {(resetPlan.referencingBillsExpenses > 0 || resetPlan.referencingSales > 0) && (
                      <li className="text-amber-700 font-semibold">
                        Warning: {resetPlan.referencingBillsExpenses} bill/expense record(s) and{' '}
                        {resetPlan.referencingSales} sale(s) reference these items. Those records stay
                        (history preserved); inventory value becomes Rs. 0 after removal.
                      </li>
                    )}
                    <li>Inventory value becomes <strong>Rs. 0</strong> until you create items and record purchases again.</li>
                  </ul>
                </>
              )}
              <div className="flex gap-3">
                <button type="button" onClick={() => setResetPlan(null)} disabled={saving}
                  className="flex-1 h-14 bg-white border border-slate-300 text-slate-700 font-bold rounded-[20px] disabled:opacity-50">
                  Cancel
                </button>
                {!resetPlan.isEmpty && (
                  <button type="button" onClick={executeReset} disabled={saving}
                    className="flex-1 h-14 bg-rose-600 hover:bg-rose-700 text-white font-bold rounded-[20px] flex items-center justify-center gap-2 disabled:opacity-50">
                    <Trash2 size={18} /> {saving ? 'Removing...' : 'Remove all items'}
                  </button>
                )}
              </div>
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

export default InventoryItems;

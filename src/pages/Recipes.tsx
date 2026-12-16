import React, { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  ChefHat, Plus, Trash2, X, Search, PackagePlus, ShoppingBasket,
  Scale, Copy, AlertTriangle, Check,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { supabase } from '../lib/supabase';
import { db } from '../lib/db';
import { buildActorMeta } from '../lib/actor';
import { formatCurrency, cn } from '../lib/utils';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { MENU_CATEGORIES, MENU_DISHES, type MenuDish } from '../lib/menuData';
import { loadRestaurantMenu } from '../lib/seedData';
import { useLiveQuery } from 'dexie-react-hooks';
import { recordPayout } from '../lib/financeAccounts';
import {
  COMMON_INGREDIENTS, INGREDIENT_CATEGORY, INGREDIENT_UNITS,
  ingredientValue, isIngredient, parseRecipe, recipeTabCost,
  serializeRecipe, weightedAverageCost, roundMoney,
  type DishRecipe, type RecipeLine, type RecipeTab,
} from '../lib/recipes';

// Recipes section: Half and Full recipes are separate standards; 2kg/3kg
// multiply the Full recipe and 1.5kg = Full + Half (see lib/recipes.ts).
// Ingredients are purchased into inventory at weighted average cost; the
// inventory total below is the balance-sheet figure.

const fmtQty = (n: number): string => {
  const v = Number(n) || 0;
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
};

const marginPct = (price: number, cost: number): string =>
  price > 0 ? `${(((price - cost) / price) * 100).toFixed(1)}%` : '-';

interface EditorState {
  dish: MenuDish;
  productId: string;
  recipe: DishRecipe;
  tab: RecipeTab;
}

const Recipes: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  const { products, productsLoading, refetchProducts } = useData();
  const actorMeta = useMemo(() => buildActorMeta({ currentUser, userRole }), [currentUser, userRole]);

  const [tab, setTab] = useState<'recipes' | 'ingredients'>('recipes');
  const [search, setSearch] = useState('');
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadingMenu, setLoadingMenu] = useState(false);

  // Ingredient forms
  const [newIngredient, setNewIngredient] = useState({ name: '', unit: 'kg', openingQty: '', openingRate: '' });
  const [purchaseFor, setPurchaseFor] = useState<any | null>(null);
  const [purchase, setPurchase] = useState({ qty: '', rate: '', total: '', useTotal: false, date: new Date().toISOString().slice(0, 10), supplier: '', accountId: '' });
  const financeAccounts = useLiveQuery(
    () => (shopId ? db.financeAccounts.where('ownerShopId').equals(shopId).filter(a => !a.isArchived).toArray() : Promise.resolve([])),
    [shopId],
  ) || [];
  const [adjustFor, setAdjustFor] = useState<any | null>(null);
  const [adjust, setAdjust] = useState({ qty: '', direction: 'remove' as 'add' | 'remove', reason: '' });

  const ingredients = useMemo(
    () => products.filter(isIngredient).sort((a: any, b: any) => (a.name || '').localeCompare(b.name || '')),
    [products],
  );
  const ingredientById = useMemo(
    () => new Map(ingredients.map((i: any) => [i.id, i])),
    [ingredients],
  );
  const productByName = useMemo(() => {
    const map = new Map<string, any>();
    for (const p of products) if (p?.name && !map.has(p.name)) map.set(p.name, p);
    return map;
  }, [products]);

  const totalInventoryValue = useMemo(
    () => roundMoney(ingredients.reduce((acc: number, i: any) => acc + ingredientValue(i), 0)),
    [ingredients],
  );
  const dishesWithRecipe = useMemo(
    () => MENU_DISHES.filter(dish => {
      const recipe = parseRecipe(productByName.get(dish.name)?.brand);
      return recipe.half.length + recipe.full.length + recipe.regular.length > 0;
    }).length,
    [productByName],
  );
  const missingDishCount = MENU_DISHES.filter(dish => !productByName.has(dish.name)).length;

  const refreshLocal = async (rows: any[]) => {
    if (rows.length) await db.products.bulkPut(rows);
    refetchProducts();
  };

  const writeLog = async (log: Record<string, unknown>) => {
    const { error } = await supabase.from('inventory_logs').insert({
      id: crypto.randomUUID(), shopId, ...actorMeta,
      createdAt: new Date().toISOString(), createdAtClient: new Date().toISOString(),
      ...log,
    });
    if (error) throw new Error(error.message);
  };

  const handleLoadMenu = async () => {
    if (!shopId || loadingMenu) return;
    setLoadingMenu(true);
    try {
      const { added } = await loadRestaurantMenu(shopId);
      refetchProducts();
      toast.success(added > 0 ? `Restaurant menu loaded: ${added} dish(es) added.` : 'Restaurant menu is already loaded.');
    } catch (e: any) {
      toast.error(e?.message || 'Could not load the menu.');
    } finally { setLoadingMenu(false); }
  };

  // ------------------------------------------------------------- ingredients
  const seedIngredients = async () => {
    if (!shopId || saving) return;
    const existing = new Set(ingredients.map((i: any) => (i.name || '').trim().toLowerCase()));
    const missing = COMMON_INGREDIENTS.filter(i => !existing.has(i.name.toLowerCase()));
    if (missing.length === 0) { toast.success('Common ingredients are already loaded.'); return; }
    setSaving(true);
    try {
      const ts = new Date().toISOString();
      const rows = missing.map(i => ({
        id: crypto.randomUUID(), name: i.name, category: INGREDIENT_CATEGORY,
        unit: i.unit, costPrice: 0, sellingPrice: 0, stockQuantity: 0,
        minStockLevel: 0, brand: '', shopId, createdAt: ts, updatedAt: ts,
      }));
      const { error } = await supabase.from('products').insert(rows);
      if (error) throw new Error(error.message);
      await refreshLocal(rows);
      toast.success(`${rows.length} ingredient(s) added. Now record purchases to set quantities and weighted average cost.`);
    } catch (e: any) { toast.error(e?.message || 'Could not add ingredients.'); }
    finally { setSaving(false); }
  };

  const addIngredient = async () => {
    if (!shopId || saving) return;
    const name = newIngredient.name.trim();
    if (!name) { toast.error('Ingredient name is required.'); return; }
    if (ingredients.some((i: any) => (i.name || '').trim().toLowerCase() === name.toLowerCase())) {
      toast.error(`${name} already exists. Record a purchase against it instead.`);
      return;
    }
    const openingQty = Math.max(0, parseFloat(newIngredient.openingQty) || 0);
    const openingRate = Math.max(0, parseFloat(newIngredient.openingRate) || 0);
    setSaving(true);
    try {
      const ts = new Date().toISOString();
      const row = {
        id: crypto.randomUUID(), name, category: INGREDIENT_CATEGORY,
        unit: newIngredient.unit, costPrice: openingRate, sellingPrice: 0,
        stockQuantity: openingQty, minStockLevel: 0, brand: '', shopId,
        createdAt: ts, updatedAt: ts,
      };
      const { error } = await supabase.from('products').insert(row);
      if (error) throw new Error(error.message);
      if (openingQty > 0) {
        await writeLog({
          productId: row.id, productName: name, action: 'addition', type: 'addition',
          change: openingQty, quantityChange: openingQty, newStock: openingQty,
          reason: 'Opening stock', notes: `Opening stock ${fmtQty(openingQty)} ${row.unit} @ ${formatCurrency(openingRate)}`,
        });
      }
      await refreshLocal([row]);
      setNewIngredient({ name: '', unit: 'kg', openingQty: '', openingRate: '' });
      toast.success(`${name} added to ingredient inventory.`);
    } catch (e: any) { toast.error(e?.message || 'Could not add ingredient.'); }
    finally { setSaving(false); }
  };

  const purchaseRate = (): number => {
    const qty = parseFloat(purchase.qty) || 0;
    if (purchase.useTotal) return qty > 0 ? (parseFloat(purchase.total) || 0) / qty : 0;
    return parseFloat(purchase.rate) || 0;
  };

  const recordPurchase = async () => {
    if (!shopId || !purchaseFor || saving) return;
    const qty = parseFloat(purchase.qty) || 0;
    const rate = purchaseRate();
    if (qty <= 0) { toast.error('Purchase quantity must be above 0.'); return; }
    if (rate < 0) { toast.error('Purchase rate cannot be negative.'); return; }
    setSaving(true);
    try {
      // Re-read the live row so the weighted average uses current stock/cost.
      const { data: live, error: readError } = await supabase
        .from('products').select('*').eq('id', purchaseFor.id).single();
      if (readError || !live) throw new Error('Could not read current ingredient stock. Check connection and try again.');
      const payAccount = purchase.accountId
        ? financeAccounts.find(a => a.id === purchase.accountId) : null;
      const purchaseAmount = Math.round(qty * rate);
      if (payAccount && purchaseAmount > Math.round(Number(payAccount.balance) || 0)) {
        throw new Error(`Insufficient balance in ${payAccount.name} for this purchase. Choose another account or 'Not paid yet'.`);
      }
      if (payAccount && purchaseAmount > 0) {
        // Dr Inventory / Cr Cash-Bank. Unpaid purchases stay out of cash flow
        // until paid (record the payable as a Bill if it will be paid later).
        await recordPayout({
          shopId, accountId: payAccount.id, amount: purchaseAmount,
          paidTo: purchase.supplier.trim() || 'Ingredient supplier',
          category: 'supplierPayment',
          description: `Ingredient purchase: ${purchaseFor.name} ${qty} ${purchaseFor.unit || ''}`,
          notes: `Purchase on ${purchase.date} @ ${rate} per ${purchaseFor.unit || 'unit'}`,
          occurredAt: new Date(`${purchase.date}T00:00:00`).toISOString(),
          actor: {
            createdBy: actorMeta.createdBy,
            actorRole: actorMeta.actorRole === 'cashier' ? 'cashier' : 'admin',
            actorName: actorMeta.actorName,
          },
        });
      }
      const qtyInHand = Number(live.stockQuantity) || 0;
      const currentWac = Number(live.costPrice) || 0;
      const newWac = weightedAverageCost(qtyInHand, currentWac, qty, rate);
      const newQty = Math.round((qtyInHand + qty) * 1e6) / 1e6;
      const ts = new Date().toISOString();
      const { data: updated, error } = await supabase.from('products')
        .update({ stockQuantity: newQty, costPrice: newWac, updatedAt: ts })
        .eq('id', purchaseFor.id).select('*').single();
      if (error) throw new Error(error.message);
      await writeLog({
        productId: purchaseFor.id, productName: purchaseFor.name,
        action: 'purchase', type: 'purchase',
        change: qty, quantityChange: qty, newStock: newQty,
        reason: 'Ingredient purchase',
        notes: `Purchased ${fmtQty(qty)} ${purchaseFor.unit || ''} @ ${formatCurrency(rate)} on ${purchase.date}`
          + (purchase.supplier.trim() ? ` from ${purchase.supplier.trim()}` : '')
          + `. Weighted average cost ${formatCurrency(currentWac)} -> ${formatCurrency(newWac)} per ${purchaseFor.unit || 'unit'}.`,
      });
      await refreshLocal([updated]);
      toast.success(`${purchaseFor.name}: stock ${fmtQty(newQty)} ${purchaseFor.unit || ''}, weighted average cost ${formatCurrency(newWac)}/${purchaseFor.unit || 'unit'}.`);
      setPurchaseFor(null);
      setPurchase({ qty: '', rate: '', total: '', useTotal: false, date: new Date().toISOString().slice(0, 10), supplier: '', accountId: '' });
    } catch (e: any) { toast.error(e?.message || 'Could not record purchase.'); }
    finally { setSaving(false); }
  };

  const recordAdjustment = async () => {
    if (!shopId || !adjustFor || saving) return;
    const qty = parseFloat(adjust.qty) || 0;
    if (qty <= 0) { toast.error('Adjustment quantity must be above 0.'); return; }
    if (!adjust.reason.trim()) { toast.error('Give a reason (wastage, correction, staff meal...).'); return; }
    setSaving(true);
    try {
      const { data: live, error: readError } = await supabase
        .from('products').select('*').eq('id', adjustFor.id).single();
      if (readError || !live) throw new Error('Could not read current ingredient stock.');
      const inHand = Number(live.stockQuantity) || 0;
      const delta = adjust.direction === 'add' ? qty : -qty;
      const newQty = Math.max(0, Math.round((inHand + delta) * 1e6) / 1e6);
      const applied = Math.round((newQty - inHand) * 1e6) / 1e6;
      const ts = new Date().toISOString();
      const { data: updated, error } = await supabase.from('products')
        .update({ stockQuantity: newQty, updatedAt: ts })
        .eq('id', adjustFor.id).select('*').single();
      if (error) throw new Error(error.message);
      await writeLog({
        productId: adjustFor.id, productName: adjustFor.name,
        action: applied >= 0 ? 'addition' : 'deduction',
        type: applied >= 0 ? 'addition' : 'deduction',
        change: applied, quantityChange: applied, newStock: newQty,
        reason: `Stock adjustment: ${adjust.reason.trim()}`,
        notes: `${applied >= 0 ? 'Added' : 'Removed'} ${fmtQty(Math.abs(applied))} ${adjustFor.unit || ''} (${adjust.reason.trim()}). Weighted average cost unchanged at ${formatCurrency(Number(live.costPrice) || 0)}.`,
      });
      await refreshLocal([updated]);
      toast.success(`${adjustFor.name} adjusted to ${fmtQty(newQty)} ${adjustFor.unit || ''}.`);
      setAdjustFor(null);
      setAdjust({ qty: '', direction: 'remove', reason: '' });
    } catch (e: any) { toast.error(e?.message || 'Could not adjust stock.'); }
    finally { setSaving(false); }
  };

  // ----------------------------------------------------------------- recipes
  const openEditor = (dish: MenuDish) => {
    const product = productByName.get(dish.name);
    if (!product) { toast.error('Load the restaurant menu first.'); return; }
    setEditor({
      dish, productId: product.id,
      recipe: parseRecipe(product.brand),
      tab: dish.sizeType === 'piece' ? 'regular' : 'full',
    });
  };

  const saveRecipe = async () => {
    if (!editor || saving) return;
    const cleaned: DishRecipe = {
      half: editor.recipe.half.filter(l => l.ingredientId && l.qty > 0),
      full: editor.recipe.full.filter(l => l.ingredientId && l.qty > 0),
      regular: editor.recipe.regular.filter(l => l.ingredientId && l.qty > 0),
    };
    setSaving(true);
    try {
      const ts = new Date().toISOString();
      const { data: updated, error } = await supabase.from('products')
        .update({ brand: serializeRecipe(cleaned), updatedAt: ts })
        .eq('id', editor.productId).select('*').single();
      if (error) throw new Error(error.message);
      await refreshLocal([updated]);
      toast.success(`Recipe saved for ${editor.dish.name}.`);
      setEditor(null);
    } catch (e: any) { toast.error(e?.message || 'Could not save recipe.'); }
    finally { setSaving(false); }
  };

  const editorLines = editor ? editor.recipe[editor.tab] : [];
  const setEditorLines = (lines: RecipeLine[]) => {
    if (!editor) return;
    setEditor({ ...editor, recipe: { ...editor.recipe, [editor.tab]: lines } });
  };

  if (productsLoading) return <LoadingSpinner />;

  const inputCls = 'w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-400';
  const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest';

  return (
    <div className="space-y-6 animate-in fade-in duration-500 pb-12">
      <header className="flex items-center gap-4 pl-14 md:pl-0">
        <div className="w-12 h-12 rounded-xl bg-violet-600 flex items-center justify-center text-white shadow-lg shadow-violet-600/20">
          <ChefHat size={24} />
        </div>
        <div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">Recipes</h1>
          <p className="text-slate-500 text-sm">Dish recipes, ingredient inventory (weighted average) and exact food cost</p>
        </div>
      </header>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-card p-5 border-l-4 border-l-violet-500">
          <p className={labelCls}>Inventory Value (Balance Sheet)</p>
          <p className="text-2xl font-bold text-violet-600 mt-1">{formatCurrency(totalInventoryValue)}</p>
          <p className="text-slate-400 text-xs mt-1">{ingredients.length} ingredients at weighted average cost</p>
        </div>
        <div className="glass-card p-5 border-l-4 border-l-emerald-500">
          <p className={labelCls}>Dishes With Recipe</p>
          <p className="text-2xl font-bold text-emerald-600 mt-1">{dishesWithRecipe} / 40</p>
          <p className="text-slate-400 text-xs mt-1">Half and Full recipes are separate</p>
        </div>
        <div className="glass-card p-5 border-l-4 border-l-amber-500">
          <p className={labelCls}>Ingredients Out Of Stock</p>
          <p className="text-2xl font-bold text-amber-600 mt-1">{ingredients.filter((i: any) => (Number(i.stockQuantity) || 0) <= 0).length}</p>
          <p className="text-slate-400 text-xs mt-1">Sales still bill; shortfall is flagged</p>
        </div>
        <div className="glass-card p-5 border-l-4 border-l-slate-300">
          <p className={labelCls}>Costing Method</p>
          <p className="text-2xl font-bold text-slate-700 mt-1">Weighted Avg</p>
          <p className="text-slate-400 text-xs mt-1">COGS at sale-time average cost</p>
        </div>
      </div>

      <div className="flex bg-slate-100 border border-slate-200 rounded-2xl p-1 max-w-xl">
        {([['recipes', 'Dish Recipes'], ['ingredients', 'Ingredients & Purchases']] as const).map(([key, label]) => (
          <button key={key} type="button" onClick={() => setTab(key)}
            className={cn('flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl transition-all',
              tab === key ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400 hover:text-slate-600')}>
            {label}
          </button>
        ))}
      </div>

      {tab === 'recipes' && (
        <div className="space-y-6">
          {missingDishCount > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-amber-50 border border-amber-200 rounded-2xl p-4">
              <p className="flex-1 text-sm font-semibold text-amber-800">
                {missingDishCount} of 40 menu dishes are not loaded in this shop yet. Load the menu once, then add recipes.
              </p>
              <button type="button" onClick={handleLoadMenu} disabled={loadingMenu}
                className="shrink-0 px-5 py-3 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-xl disabled:opacity-50">
                {loadingMenu ? 'Loading...' : 'Load restaurant menu'}
              </button>
            </div>
          )}
          {ingredients.length === 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-3 bg-violet-50 border border-violet-200 rounded-2xl p-4">
              <p className="flex-1 text-sm font-semibold text-violet-800">
                No ingredients yet. Load the common ingredient list, record purchases (qty + rate), then build each dish recipe.
              </p>
              <button type="button" onClick={() => setTab('ingredients')}
                className="shrink-0 px-5 py-3 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-xl">
                Go to Ingredients
              </button>
            </div>
          )}

          <div className="relative max-w-xl">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" size={20} />
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search dish or category..."
              className="w-full pl-12 pr-4 py-3 bg-white border border-slate-200 rounded-2xl font-semibold text-slate-900 focus:outline-none focus:ring-4 focus:ring-violet-500/10 focus:border-violet-300" />
          </div>

          {MENU_CATEGORIES.map(category => {
            const term = search.trim().toLowerCase();
            const dishes = MENU_DISHES.filter(d => d.category === category
              && (!term || d.name.toLowerCase().includes(term) || d.category.toLowerCase().includes(term)));
            if (dishes.length === 0) return null;
            return (
              <section key={category} className="glass-card overflow-hidden">
                <div className="px-6 py-4 bg-slate-50/60 border-b border-slate-100">
                  <h2 className="font-extrabold text-slate-900">{category}</h2>
                </div>
                <div className="divide-y divide-slate-100">
                  {dishes.map(dish => {
                    const product = productByName.get(dish.name);
                    const recipe = parseRecipe(product?.brand);
                    const halfCost = recipeTabCost(recipe.half, ingredientById);
                    const fullCost = recipeTabCost(recipe.full, ingredientById);
                    const regularCost = recipeTabCost(recipe.regular, ingredientById);
                    const chip = (label: string, set: boolean) => (
                      <span className={cn('px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider',
                        set ? 'bg-emerald-100 text-emerald-700' : 'bg-rose-100 text-rose-600')}>
                        {label} {set ? 'set' : 'missing'}
                      </span>
                    );
                    return (
                      <div key={dish.name} className="px-6 py-4 flex flex-col md:flex-row md:items-center gap-3">
                        <div className="flex-1 min-w-0">
                          <p className="font-bold text-slate-900">{dish.name}</p>
                          <div className="flex flex-wrap gap-1.5 mt-1.5">
                            {dish.sizeType === 'piece'
                              ? chip('Recipe', recipe.regular.length > 0)
                              : <>{chip('Half', recipe.half.length > 0)}{chip('Full', recipe.full.length > 0)}</>}
                            {!product && <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider bg-amber-100 text-amber-700">Menu not loaded</span>}
                          </div>
                        </div>
                        <div className="text-sm text-slate-600 md:text-right shrink-0">
                          {dish.sizeType === 'piece' ? (
                            <p>Cost <b className="text-slate-900">{formatCurrency(regularCost.cost)}</b> · Price {formatCurrency(dish.price || 0)} · Margin <b className="text-emerald-600">{marginPct(dish.price || 0, regularCost.cost)}</b></p>
                          ) : (
                            <>
                              <p>Half cost <b className="text-slate-900">{formatCurrency(halfCost.cost)}</b> / {formatCurrency(dish.halfPrice || 0)} · Margin <b className="text-emerald-600">{marginPct(dish.halfPrice || 0, halfCost.cost)}</b></p>
                              <p>Full cost <b className="text-slate-900">{formatCurrency(fullCost.cost)}</b> / {formatCurrency(dish.fullPrice || 0)} · Margin <b className="text-emerald-600">{marginPct(dish.fullPrice || 0, fullCost.cost)}</b></p>
                            </>
                          )}
                        </div>
                        <button type="button" onClick={() => openEditor(dish)} disabled={!product}
                          className="shrink-0 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold rounded-xl disabled:opacity-40">
                          {recipe.half.length + recipe.full.length + recipe.regular.length > 0 ? 'Edit Recipe' : 'Add Recipe'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </section>
            );
          })}
        </div>
      )}

      {tab === 'ingredients' && (
        <div className="space-y-6">
          <div className="glass-card p-6 space-y-4">
            <div className="flex flex-col md:flex-row md:items-center gap-3">
              <div className="flex-1">
                <h2 className="font-extrabold text-slate-900">Ingredient Inventory</h2>
                <p className="text-sm text-slate-500">Purchases increase stock and recompute weighted average cost. Total value {formatCurrency(totalInventoryValue)} is your balance-sheet inventory.</p>
              </div>
              <button type="button" onClick={seedIngredients} disabled={saving}
                className="shrink-0 flex items-center gap-2 px-4 py-2.5 bg-violet-600 hover:bg-violet-700 text-white text-sm font-bold rounded-xl disabled:opacity-50">
                <PackagePlus size={18} /> Load Common Ingredients
              </button>
            </div>
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <div className="col-span-2 md:col-span-1">
                <label className={labelCls}>New Ingredient</label>
                <input className={inputCls} value={newIngredient.name} placeholder="e.g. Chicken"
                  onChange={e => setNewIngredient({ ...newIngredient, name: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Unit</label>
                <select className={inputCls} value={newIngredient.unit}
                  onChange={e => setNewIngredient({ ...newIngredient, unit: e.target.value })}>
                  {INGREDIENT_UNITS.map(u => <option key={u} value={u}>{u}</option>)}
                </select>
              </div>
              <div>
                <label className={labelCls}>Opening Qty</label>
                <input className={inputCls} type="number" min="0" step="0.001" value={newIngredient.openingQty} placeholder="0"
                  onChange={e => setNewIngredient({ ...newIngredient, openingQty: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Opening Rate / Unit</label>
                <input className={inputCls} type="number" min="0" step="0.01" value={newIngredient.openingRate} placeholder="0"
                  onChange={e => setNewIngredient({ ...newIngredient, openingRate: e.target.value })} />
              </div>
              <div className="flex items-end">
                <button type="button" onClick={addIngredient} disabled={saving}
                  className="w-full px-4 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-bold rounded-xl disabled:opacity-50">
                  Add Ingredient
                </button>
              </div>
            </div>
          </div>

          <div className="glass-card overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[760px]">
                <thead>
                  <tr className="bg-slate-50/60 text-slate-400 text-[10px] uppercase tracking-widest">
                    <th className="px-6 py-4 font-bold">Ingredient</th>
                    <th className="px-6 py-4 font-bold">Qty In Hand</th>
                    <th className="px-6 py-4 font-bold">Weighted Avg Cost</th>
                    <th className="px-6 py-4 font-bold">Inventory Value</th>
                    <th className="px-6 py-4 font-bold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {ingredients.map((i: any) => (
                    <tr key={i.id} className="hover:bg-slate-50/50">
                      <td className="px-6 py-4 font-bold text-slate-900">{i.name}</td>
                      <td className={cn('px-6 py-4 font-semibold', (Number(i.stockQuantity) || 0) <= 0 ? 'text-rose-600' : 'text-slate-700')}>
                        {fmtQty(Number(i.stockQuantity) || 0)} {i.unit || ''}
                      </td>
                      <td className="px-6 py-4 text-slate-700">{formatCurrency(Number(i.costPrice) || 0)} / {i.unit || 'unit'}</td>
                      <td className="px-6 py-4 font-bold text-slate-900">{formatCurrency(ingredientValue(i))}</td>
                      <td className="px-6 py-4">
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => setPurchaseFor(i)}
                            className="flex items-center gap-1.5 px-3 py-2 bg-violet-600 hover:bg-violet-700 text-white text-xs font-bold rounded-lg">
                            <ShoppingBasket size={14} /> Purchase
                          </button>
                          <button type="button" onClick={() => setAdjustFor(i)}
                            className="flex items-center gap-1.5 px-3 py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold rounded-lg">
                            <Scale size={14} /> Adjust
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))}
                  {ingredients.length === 0 && (
                    <tr><td colSpan={5} className="px-6 py-12 text-center text-slate-400 font-semibold">
                      No ingredients yet. Tap “Load Common Ingredients” or add your own above.
                    </td></tr>
                  )}
                </tbody>
                {ingredients.length > 0 && (
                  <tfoot>
                    <tr className="bg-violet-50/60">
                      <td className="px-6 py-4 font-extrabold text-slate-900" colSpan={3}>Total Inventory (Balance Sheet)</td>
                      <td className="px-6 py-4 font-extrabold text-violet-700">{formatCurrency(totalInventoryValue)}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        </div>
      )}

      {/* Recipe editor */}
      {editor && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[28px] w-full max-w-2xl shadow-2xl overflow-hidden border border-slate-200 max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex items-start justify-between gap-3">
              <div>
                <h2 className="text-2xl font-bold text-slate-900 tracking-tight">{editor.dish.name}</h2>
                <p className="text-xs font-bold text-slate-400 uppercase tracking-widest mt-1">
                  {editor.dish.category} · standard quantities per {editor.tab === 'regular' ? 'piece/portion' : editor.tab === 'half' ? 'Half' : 'Full (1kg)'}
                </p>
              </div>
              <button type="button" onClick={() => setEditor(null)} className="p-2 hover:bg-slate-50 rounded-xl text-slate-400 shrink-0"><X size={24} /></button>
            </div>
            <div className="p-6 space-y-5">
              {editor.dish.sizeType !== 'piece' && (
                <div className="flex bg-slate-100 rounded-2xl p-1">
                  {(['half', 'full'] as RecipeTab[]).map(t => (
                    <button key={t} type="button" onClick={() => setEditor({ ...editor, tab: t })}
                      className={cn('flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl',
                        editor.tab === t ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
                      {t === 'half' ? `Half Recipe · ${formatCurrency(editor.dish.halfPrice || 0)}` : `Full Recipe (1kg) · ${formatCurrency(editor.dish.fullPrice || 0)}`}
                    </button>
                  ))}
                </div>
              )}
              <p className="text-sm text-slate-500">
                Enter each ingredient's standard quantity in its own unit (e.g. Chicken 1 kg, Cooking Oil 0.1 litre for 100ml).
                {editor.dish.sizeType === 'kg' && ' 2kg/3kg multiply the Full recipe; 1.5kg = Full + Half.'}
              </p>

              <div className="space-y-2">
                {editorLines.map((line, idx) => {
                  const ingredient: any = ingredientById.get(line.ingredientId);
                  return (
                    <div key={idx} className="flex items-center gap-2">
                      <select className={cn(inputCls, 'flex-1 min-w-0')} value={line.ingredientId}
                        onChange={e => setEditorLines(editorLines.map((l, i) => i === idx ? { ...l, ingredientId: e.target.value } : l))}>
                        <option value="">Select ingredient...</option>
                        {ingredients.map((i: any) => <option key={i.id} value={i.id}>{i.name} ({i.unit})</option>)}
                      </select>
                      <input className={cn(inputCls, 'w-28 text-center')} type="number" min="0" step="0.001"
                        value={line.qty || ''} placeholder="Qty"
                        onChange={e => setEditorLines(editorLines.map((l, i) => i === idx ? { ...l, qty: parseFloat(e.target.value) || 0 } : l))} />
                      <span className="w-14 text-xs font-bold text-slate-400">{ingredient?.unit || ''}</span>
                      <span className="w-28 text-right text-sm font-bold text-slate-700">
                        {ingredient ? formatCurrency(roundMoney(line.qty * (Number(ingredient.costPrice) || 0))) : '-'}
                      </span>
                      <button type="button" aria-label="Remove ingredient"
                        onClick={() => setEditorLines(editorLines.filter((_, i) => i !== idx))}
                        className="p-2 text-rose-500 hover:bg-rose-50 rounded-lg shrink-0"><Trash2 size={18} /></button>
                    </div>
                  );
                })}
                {editorLines.length === 0 && (
                  <p className="text-sm font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-2xl p-4 flex gap-2">
                    <AlertTriangle size={18} className="shrink-0" />
                    No ingredients in this {editor.tab} recipe yet. Add the standard quantities below.
                  </p>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={ingredients.length === 0}
                  onClick={() => setEditorLines([...editorLines, { ingredientId: ingredients[0]?.id || '', qty: 0 }])}
                  className="flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold rounded-xl disabled:opacity-40">
                  <Plus size={16} /> Add Ingredient
                </button>
                {editor.dish.sizeType !== 'piece' && (
                  <button type="button"
                    onClick={() => {
                      const from: RecipeTab = editor.tab === 'half' ? 'full' : 'half';
                      setEditor({ ...editor, recipe: { ...editor.recipe, [editor.tab]: editor.recipe[from].map(l => ({ ...l })) } });
                      toast.success(`Copied ${from} recipe into ${editor.tab}. Now edit the quantities.`);
                    }}
                    className="flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold rounded-xl">
                    <Copy size={16} /> Copy {editor.tab === 'half' ? 'Full to Half' : 'Half to Full'}
                  </button>
                )}
              </div>

              {(() => {
                const { cost, zeroCost } = recipeTabCost(editorLines, ingredientById);
                const price = editor.tab === 'half' ? (editor.dish.halfPrice || 0)
                  : editor.tab === 'full' ? (editor.dish.fullPrice || 0) : (editor.dish.price || 0);
                return (
                  <div className="p-5 bg-violet-50/60 rounded-2xl border border-violet-100 space-y-1">
                    <div className="flex justify-between font-bold text-slate-700"><span>Exact dish cost ({editor.tab})</span><span className="text-violet-700">{formatCurrency(cost)}</span></div>
                    <div className="flex justify-between text-sm text-slate-500"><span>Selling price</span><span>{formatCurrency(price)}</span></div>
                    <div className="flex justify-between text-sm text-slate-500"><span>Gross margin</span><span className="font-bold text-emerald-600">{formatCurrency(roundMoney(price - cost))} ({marginPct(price, cost)})</span></div>
                    {zeroCost && <p className="text-xs font-semibold text-amber-700 pt-1">Some ingredients have no purchase cost yet, so this cost is understated until purchases are recorded.</p>}
                  </div>
                );
              })()}

              <button type="button" onClick={saveRecipe} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] flex items-center justify-center gap-2 disabled:opacity-50">
                <Check size={20} /> {saving ? 'Saving...' : `Save ${editor.dish.name} Recipe`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Purchase modal */}
      {purchaseFor && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[28px] w-full max-w-md shadow-2xl overflow-hidden border border-slate-200 max-h-[92vh] overflow-y-auto">
            <div className="p-6 border-b border-slate-100 flex items-start justify-between">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Purchase — {purchaseFor.name}</h2>
                <p className="text-sm text-slate-500 mt-1">In hand {fmtQty(Number(purchaseFor.stockQuantity) || 0)} {purchaseFor.unit} · WAC {formatCurrency(Number(purchaseFor.costPrice) || 0)}/{purchaseFor.unit}</p>
              </div>
              <button type="button" onClick={() => setPurchaseFor(null)} className="p-2 hover:bg-slate-50 rounded-xl text-slate-400"><X size={22} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Quantity ({purchaseFor.unit})</label>
                  <input className={inputCls} type="number" min="0" step="0.001" value={purchase.qty} autoFocus
                    onChange={e => setPurchase({ ...purchase, qty: e.target.value })} placeholder="e.g. 50" />
                </div>
                <div>
                  <label className={labelCls}>{purchase.useTotal ? 'Total Amount (Rs)' : `Rate / ${purchaseFor.unit} (Rs)`}</label>
                  <input className={inputCls} type="number" min="0" step="0.01"
                    value={purchase.useTotal ? purchase.total : purchase.rate}
                    onChange={e => setPurchase(purchase.useTotal ? { ...purchase, total: e.target.value } : { ...purchase, rate: e.target.value })}
                    placeholder={purchase.useTotal ? 'e.g. 35000' : 'e.g. 700'} />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm font-semibold text-slate-600">
                <input type="checkbox" checked={purchase.useTotal}
                  onChange={e => setPurchase({ ...purchase, useTotal: e.target.checked })} />
                I know the total bill amount, not the rate
              </label>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Purchase Date</label>
                  <input className={inputCls} type="date" value={purchase.date}
                    onChange={e => setPurchase({ ...purchase, date: e.target.value })} />
                </div>
                <div>
                  <label className={labelCls}>Supplier (optional)</label>
                  <input className={inputCls} value={purchase.supplier} placeholder="Supplier name"
                    onChange={e => setPurchase({ ...purchase, supplier: e.target.value })} />
                </div>
              </div>
              <div>
                <label className={labelCls}>Paid From</label>
                <select className={inputCls} value={purchase.accountId}
                  onChange={e => setPurchase({ ...purchase, accountId: e.target.value })}>
                  <option value="">Not paid yet (no cash/bank movement)</option>
                  {financeAccounts.map(a => (
                    <option key={a.id} value={a.id}>{a.name} (Avail: {formatCurrency(Number(a.balance) || 0)})</option>
                  ))}
                </select>
                <p className="text-[11px] text-slate-400 mt-1">Purchase is capitalised to inventory, not expensed. If unpaid, also add it as a Bill to track the payable.</p>
              </div>
              {(() => {
                const qty = parseFloat(purchase.qty) || 0;
                const rate = purchaseRate();
                const newWac = weightedAverageCost(Number(purchaseFor.stockQuantity) || 0, Number(purchaseFor.costPrice) || 0, qty, rate);
                const newQty = (Number(purchaseFor.stockQuantity) || 0) + qty;
                return qty > 0 ? (
                  <div className="p-4 bg-violet-50/60 rounded-2xl border border-violet-100 text-sm space-y-1">
                    <div className="flex justify-between"><span className="text-slate-500">Purchase amount</span><b>{formatCurrency(roundMoney(qty * rate))}</b></div>
                    <div className="flex justify-between"><span className="text-slate-500">New stock</span><b>{fmtQty(newQty)} {purchaseFor.unit}</b></div>
                    <div className="flex justify-between"><span className="text-slate-500">New weighted average cost</span><b className="text-violet-700">{formatCurrency(newWac)} / {purchaseFor.unit}</b></div>
                    <div className="flex justify-between"><span className="text-slate-500">Inventory value after</span><b>{formatCurrency(roundMoney(newQty * newWac))}</b></div>
                  </div>
                ) : null;
              })()}
              <button type="button" onClick={recordPurchase} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
                {saving ? 'Recording...' : 'Record Purchase'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Adjustment modal */}
      {adjustFor && (
        <div className="fixed inset-0 bg-slate-900/40 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-[28px] w-full max-w-md shadow-2xl overflow-hidden border border-slate-200">
            <div className="p-6 border-b border-slate-100 flex items-start justify-between">
              <div>
                <h2 className="text-xl font-bold text-slate-900">Adjust — {adjustFor.name}</h2>
                <p className="text-sm text-slate-500 mt-1">In hand {fmtQty(Number(adjustFor.stockQuantity) || 0)} {adjustFor.unit}. Weighted average cost stays unchanged.</p>
              </div>
              <button type="button" onClick={() => setAdjustFor(null)} className="p-2 hover:bg-slate-50 rounded-xl text-slate-400"><X size={22} /></button>
            </div>
            <div className="p-6 space-y-4">
              <div className="flex bg-slate-100 rounded-2xl p-1">
                {(['remove', 'add'] as const).map(d => (
                  <button key={d} type="button" onClick={() => setAdjust({ ...adjust, direction: d })}
                    className={cn('flex-1 px-4 py-2.5 text-xs font-bold uppercase tracking-widest rounded-xl',
                      adjust.direction === d ? 'bg-white text-violet-600 shadow-sm' : 'text-slate-400')}>
                    {d === 'remove' ? 'Remove (wastage)' : 'Add (correction)'}
                  </button>
                ))}
              </div>
              <div>
                <label className={labelCls}>Quantity ({adjustFor.unit})</label>
                <input className={inputCls} type="number" min="0" step="0.001" value={adjust.qty} autoFocus
                  onChange={e => setAdjust({ ...adjust, qty: e.target.value })} placeholder="e.g. 0.5" />
              </div>
              <div>
                <label className={labelCls}>Reason</label>
                <input className={inputCls} value={adjust.reason} placeholder="Wastage, spoilage, stock count correction..."
                  onChange={e => setAdjust({ ...adjust, reason: e.target.value })} />
              </div>
              <button type="button" onClick={recordAdjustment} disabled={saving}
                className="w-full h-14 bg-violet-600 hover:bg-violet-700 text-white font-bold rounded-[20px] disabled:opacity-50">
                {saving ? 'Saving...' : 'Save Adjustment'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Recipes;

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { RotateCcw, Save, Search, Tag } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import { MENU_CATEGORIES, MENU_DISHES, type MenuDish } from '../lib/menuData';
import {
  overridesFromEditedDishes, pricedMenuDishes,
} from '../lib/menuPrices';
import { loadMenuPrices, saveMenuPrices } from '../lib/menuPricesService';

// Central selling-price manager (Talha, 2026-12-19): every dish's Half /
// Full / single price editable in one place. POS, Staff Food and Recipes
// margins use these prices immediately; Karahi/Handi 2kg/3kg/custom kg
// derive from the custom Full price. Past sales are never repriced.

const inputCls = 'w-28 px-3 py-2 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 text-right focus:outline-none focus:ring-2 focus:ring-violet-500/30';

const MenuPrices: React.FC = () => {
  const { shopId } = useAuth();
  const [dishes, setDishes] = useState<MenuDish[] | null>(null);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);

  const reload = useCallback(async () => {
    if (!shopId) return;
    try {
      const overrides = await loadMenuPrices(shopId);
      setDishes(pricedMenuDishes(overrides));
      setDirty(false);
    } catch (e: any) {
      toast.error(friendlyError(e, 'Menu prices could not be loaded.'));
      setDishes(pricedMenuDishes({}));
    }
  }, [shopId]);

  useEffect(() => { void reload(); }, [reload]);

  const customCount = useMemo(
    () => (dishes ? Object.keys(overridesFromEditedDishes(dishes)).length : 0),
    [dishes],
  );

  const setPrice = (name: string, field: 'halfPrice' | 'fullPrice' | 'price', value: string) => {
    const n = value === '' ? 0 : Number(value);
    setDishes(prev => (prev || []).map(d =>
      d.name === name ? { ...d, [field]: Number.isFinite(n) ? n : 0 } : d));
    setDirty(true);
  };

  const save = async (next?: MenuDish[]) => {
    if (!shopId || busy) return;
    const rows = next || dishes || [];
    const invalid = rows.find(d => d.sizeType === 'piece'
      ? !(Number(d.price) > 0)
      : !(Number(d.halfPrice) > 0) || !(Number(d.fullPrice) > 0));
    if (invalid) {
      toast.error(`Price must be above 0 for ${invalid.name}.`);
      return;
    }
    setBusy(true);
    try {
      await saveMenuPrices(shopId, overridesFromEditedDishes(rows));
      setDirty(false);
      toast.success('Menu prices saved. POS will use the new prices.');
    } catch (e: any) {
      toast.error(friendlyError(e, 'Menu prices could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!window.confirm('Reset all selling prices to the website menu prices? Custom prices will be removed.')) return;
    const defaults = MENU_DISHES.map(d => ({ ...d }));
    setDishes(defaults);
    await save(defaults);
  };

  if (!dishes) return <LoadingSpinner />;

  const term = search.trim().toLowerCase();

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2">
            <Tag className="w-6 h-6 text-violet-600" /> Menu Prices
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Manage every dish selling price from one place. POS uses these prices
            immediately; Karahi/Handi 2kg = 2 x Full, 3kg = 3 x Full, custom kg pro-rata.
            {customCount > 0 && <> <b>{customCount} dish(es)</b> on custom prices.</>}
          </p>
        </div>
        <div className="flex gap-2">
          <button onClick={reset} disabled={busy}
            className="px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700 hover:bg-slate-50 flex items-center gap-2 disabled:opacity-50">
            <RotateCcw className="w-4 h-4" /> Reset to website prices
          </button>
          <button onClick={() => void save()} disabled={busy || !dirty}
            className="px-4 py-2.5 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 flex items-center gap-2 disabled:opacity-50">
            <Save className="w-4 h-4" /> Save prices
          </button>
        </div>
      </div>

      <div className="relative max-w-md">
        <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input value={search} onChange={e => setSearch(e.target.value)}
          placeholder="Search dish..." aria-label="Search dish"
          className="w-full pl-9 pr-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30" />
      </div>

      {MENU_CATEGORIES.map(category => {
        const rows = dishes.filter(d => d.category === category
          && (!term || d.name.toLowerCase().includes(term)));
        if (!rows.length) return null;
        return (
          <div key={category} className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
            <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 font-black text-slate-800">
              {category}
            </div>
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[11px] uppercase tracking-widest text-slate-500">
                  <th className="px-4 py-2">Dish</th>
                  <th className="px-4 py-2 text-right">Half price</th>
                  <th className="px-4 py-2 text-right">Full / Price</th>
                  <th className="px-4 py-2 text-right">2kg / 3kg</th>
                  <th className="px-4 py-2" />
                </tr>
              </thead>
              <tbody>
                {rows.map(dish => {
                  const base = MENU_DISHES.find(d => d.name === dish.name);
                  const isCustom = base && (dish.halfPrice !== base.halfPrice
                    || dish.fullPrice !== base.fullPrice || dish.price !== base.price);
                  return (
                    <tr key={dish.name} className="border-t border-slate-100">
                      <td className="px-4 py-2 font-semibold text-slate-800">
                        {dish.name}
                        {isCustom && (
                          <span className="ml-2 text-[10px] font-black uppercase tracking-wider text-violet-600 bg-violet-50 px-2 py-0.5 rounded-full">
                            Custom
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2 text-right">
                        {dish.sizeType !== 'piece' ? (
                          <input type="number" min="1" step="1" className={inputCls}
                            aria-label={`${dish.name} half price`}
                            value={dish.halfPrice || ''}
                            onChange={e => setPrice(dish.name, 'halfPrice', e.target.value)} />
                        ) : <span className="text-slate-400">—</span>}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <input type="number" min="1" step="1" className={inputCls}
                          aria-label={`${dish.name} ${dish.sizeType === 'piece' ? 'price' : 'full price'}`}
                          value={(dish.sizeType === 'piece' ? dish.price : dish.fullPrice) || ''}
                          onChange={e => setPrice(dish.name,
                            dish.sizeType === 'piece' ? 'price' : 'fullPrice', e.target.value)} />
                      </td>
                      <td className="px-4 py-2 text-right text-slate-500 font-semibold">
                        {dish.sizeType === 'kg'
                          ? `${formatCurrency((dish.fullPrice || 0) * 2)} / ${formatCurrency((dish.fullPrice || 0) * 3)}`
                          : '—'}
                      </td>
                      <td className="px-4 py-2 text-right">
                        <button onClick={() => void save()} disabled={busy || !dirty}
                          className={cn('text-xs font-bold text-violet-600 hover:text-violet-800 disabled:opacity-40')}>
                          Save
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
      <p className="text-xs text-slate-500">
        Special Dishes Half plate prices seed at 60% of Full — adjust them here to your rates.
        Price changes apply to new bills only; past sales keep their recorded prices.
      </p>
    </div>
  );
};

export default MenuPrices;

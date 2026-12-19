import React, { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { Edit2, Plus, Trash2, UtensilsCrossed, X } from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { useAuth } from '../contexts/AuthContext';
import { useData } from '../contexts/DataContext';
import { db, type ExpenseRow } from '../lib/db';
import { formatCurrency, cn } from '../lib/utils';
import { friendlyError } from '../lib/errors';
import { buildActorMeta } from '../lib/actor';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import {
  MENU_CATEGORIES, dishSizeOptions, formatKg, kgPrice, type MenuDish,
} from '../lib/menuData';
import { pricedDishesFromProducts } from '../lib/menuPrices';
import { isIngredient, type RecipeSizeKind } from '../lib/recipes';
import {
  computeStaffFoodCost, isStaffFoodExpense, parseStaffFood,
  staffNamesFromExpenses, type StaffFoodData,
} from '../lib/staffFood';
import {
  deleteStaffFood, recordStaffFood, updateStaffFood, type StaffFoodInput,
} from '../lib/staffFoodService';

// Staff Food (Talha, 2026-12-19): staff eat from the POS menu. Not a sale —
// revenue 0; recipe/ready-made cost at WAC goes to the Staff Food expense
// account and inventory is deducted. Edit/delete reverse the snapshot.

const inputCls = 'w-full px-3 py-2.5 bg-white border border-slate-300 rounded-lg text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/30';
const labelCls = 'block text-[11px] font-bold text-slate-500 uppercase tracking-widest mb-1';
const todayStr = () => new Date().toISOString().slice(0, 10);

interface FormState {
  dishName: string;
  sizeLabel: string;
  customKg: string;
  quantity: number;
  staffName: string;
  date: string;
}

const StaffFood: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  const { products, productsLoading, refetchProducts } = useData();
  const actor = useMemo(() => {
    const raw = buildActorMeta({ currentUser, userRole });
    return {
      createdBy: raw.createdBy,
      actorRole: raw.actorRole === 'cashier' ? 'cashier' as const : 'admin' as const,
      actorName: raw.actorName,
    };
  }, [currentUser, userRole]);

  const expensesRaw = useLiveQuery(
    () => (shopId ? db.expenses.where('shopId').equals(shopId).toArray() : Promise.resolve([])),
    [shopId],
  );
  const expenses = useMemo(() => expensesRaw || [], [expensesRaw]);
  const entries = useMemo(() => expenses
    .filter(isStaffFoodExpense)
    .map(e => ({ expense: e as ExpenseRow, data: parseStaffFood(e.description) }))
    .filter((r): r is { expense: ExpenseRow; data: StaffFoodData } => !!r.data)
    .sort((a, b) => (b.data.date || '').localeCompare(a.data.date || '')),
  [expenses]);
  const staffNames = useMemo(() => staffNamesFromExpenses(expenses), [expenses]);

  const dishes = useMemo(() => pricedDishesFromProducts(products), [products]);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ExpenseRow | null>(null);
  const [busy, setBusy] = useState(false);
  const [filterStaff, setFilterStaff] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [form, setForm] = useState<FormState>({
    dishName: '', sizeLabel: 'Half', customKg: '', quantity: 1,
    staffName: '', date: todayStr(),
  });

  const dish: MenuDish | undefined = dishes.find(d => d.name === form.dishName);
  const sizeOptions = dish ? dishSizeOptions(dish) : [];
  const isCustomKg = form.sizeLabel === 'Custom kg';
  const customKg = parseFloat(form.customKg) || 0;
  const menuPrice = !dish ? 0
    : isCustomKg ? (customKg > 0 ? kgPrice(dish, customKg) : 0)
      : sizeOptions.find(o => o.label === form.sizeLabel)?.price || 0;
  const sizeKind: RecipeSizeKind = isCustomKg ? 'kg'
    : form.sizeLabel === 'Half' ? 'half'
      : form.sizeLabel === 'Full' ? 'full'
        : form.sizeLabel.endsWith('kg') ? 'kg' : 'regular';
  const kgAmount = isCustomKg ? customKg
    : form.sizeLabel === '2kg' ? 2 : form.sizeLabel === '3kg' ? 3 : undefined;

  const estimate = useMemo(() => {
    if (!dish) return null;
    const dishProduct = products.find((p: any) => p.name === dish.name);
    const ingredientById = new Map<string, any>(
      products.filter(isIngredient).map((p: any) => [p.id, p]));
    return computeStaffFoodCost({
      dish, dishProduct, ingredientById, sizeKind, kgAmount,
      quantity: form.quantity || 0,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dish, products, sizeKind, kgAmount, form.quantity]);

  const filtered = entries.filter(({ data }) =>
    (!filterStaff || data.staffName.toLowerCase().includes(filterStaff.toLowerCase()))
    && (!from || data.date >= from) && (!to || data.date <= to));
  const totalCost = filtered.reduce((a, r) => a + r.data.totalCost, 0);

  const openNew = () => {
    setEditing(null);
    setForm({
      dishName: dishes[0]?.name || '', sizeLabel: 'Half', customKg: '',
      quantity: 1, staffName: '', date: todayStr(),
    });
    setFormOpen(true);
  };

  const openEdit = (expense: ExpenseRow, data: StaffFoodData) => {
    setEditing(expense);
    const isPreset = ['Half', 'Full', '2kg', '3kg', 'Regular'].includes(data.sizeLabel);
    setForm({
      dishName: data.dishName,
      sizeLabel: isPreset ? data.sizeLabel : 'Custom kg',
      customKg: isPreset ? '' : String(data.kgAmount || ''),
      quantity: data.quantity,
      staffName: data.staffName,
      date: data.date || todayStr(),
    });
    setFormOpen(true);
  };

  const save = async () => {
    if (!shopId || !dish || busy) return;
    if (!form.staffName.trim()) { toast.error('Enter the staff name.'); return; }
    if (!(form.quantity > 0)) { toast.error('Quantity must be above 0.'); return; }
    if (isCustomKg && !(customKg > 0)) { toast.error('Enter custom kg above 0.'); return; }
    const input: StaffFoodInput = {
      dish,
      sizeLabel: isCustomKg ? formatKg(customKg) : form.sizeLabel,
      sizeKind, kgAmount, quantity: form.quantity,
      staffName: form.staffName, date: form.date, menuPrice,
    };
    setBusy(true);
    try {
      const saved = editing
        ? await updateStaffFood({ shopId, actor, expense: editing, input })
        : await recordStaffFood({ shopId, actor, input });
      toast.success(
        `Staff Food recorded: ${saved.dishName} for ${saved.staffName} — cost ${formatCurrency(saved.totalCost)} to Staff Food expense (not a sale).`,
        { duration: 6000 },
      );
      if (saved.recipeMissing) {
        toast.error('No recipe for this dish yet — cost recorded as Rs 0. Add the recipe in Recipes.', { duration: 7000 });
      } else if (saved.hasShortfall) {
        toast.error('Ingredient stock was short — deducted what was in hand, shortfall flagged.', { duration: 7000 });
      }
      setFormOpen(false);
      setEditing(null);
      refetchProducts();
    } catch (e: any) {
      toast.error(friendlyError(e, 'Staff food could not be saved.'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (expense: ExpenseRow, data: StaffFoodData) => {
    if (!shopId || busy) return;
    if (!window.confirm(
      `Delete staff meal: ${data.dishName} (${data.sizeLabel}) for ${data.staffName}, cost ${formatCurrency(data.totalCost)}?\n`
      + 'Ingredient stock will be restored and the Staff Food expense removed.',
    )) return;
    setBusy(true);
    try {
      await deleteStaffFood({ shopId, actor, expense });
      toast.success('Staff meal deleted; stock restored.');
      refetchProducts();
    } catch (e: any) {
      toast.error(friendlyError(e, 'Staff food could not be deleted.'));
    } finally {
      setBusy(false);
    }
  };

  if (productsLoading || expensesRaw === undefined) return <LoadingSpinner />;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-black text-slate-900 flex items-center gap-2">
            <UtensilsCrossed className="w-6 h-6 text-violet-600" /> Staff Food
          </h1>
          <p className="text-sm text-slate-500 mt-1">
            Staff meals from the menu — not a sale. Recipe cost goes to the
            Staff Food expense account; inventory is deducted.
          </p>
        </div>
        <button onClick={openNew}
          className="px-4 py-2.5 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 flex items-center gap-2">
          <Plus className="w-4 h-4" /> Add Staff Meal
        </button>
      </div>

      <div className="flex flex-wrap gap-3 items-end">
        <div>
          <label className={labelCls}>Staff</label>
          <input value={filterStaff} onChange={e => setFilterStaff(e.target.value)}
            placeholder="Filter by staff name" className={cn(inputCls, 'w-52')} />
        </div>
        <div>
          <label className={labelCls}>From</label>
          <input type="date" value={from} onChange={e => setFrom(e.target.value)} className={cn(inputCls, 'w-44')} />
        </div>
        <div>
          <label className={labelCls}>To</label>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} className={cn(inputCls, 'w-44')} />
        </div>
        <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5">
          <span className="text-[11px] font-bold uppercase tracking-widest text-slate-500">Total staff food cost </span>
          <b className="text-slate-900">{formatCurrency(totalCost)}</b>
          <span className="text-slate-500 text-sm"> ({filtered.length} meal(s))</span>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-slate-200 overflow-x-auto">
        <table className="w-full text-sm min-w-[720px]">
          <thead>
            <tr className="text-left text-[11px] uppercase tracking-widest text-slate-500 bg-slate-50">
              <th className="px-4 py-3">Date</th>
              <th className="px-4 py-3">Staff</th>
              <th className="px-4 py-3">Dish</th>
              <th className="px-4 py-3">Size</th>
              <th className="px-4 py-3 text-right">Qty</th>
              <th className="px-4 py-3 text-right">Menu price</th>
              <th className="px-4 py-3 text-right">Cost (expense)</th>
              <th className="px-4 py-3" />
            </tr>
          </thead>
          <tbody>
            {filtered.map(({ expense, data }) => (
              <tr key={expense.id} className="border-t border-slate-100">
                <td className="px-4 py-2.5 font-semibold text-slate-700">{data.date}</td>
                <td className="px-4 py-2.5 font-semibold text-slate-900">{data.staffName}</td>
                <td className="px-4 py-2.5 text-slate-800">
                  {data.dishName}
                  {data.recipeMissing && <span className="ml-2 text-[10px] font-black uppercase text-red-600">Recipe missing</span>}
                  {data.hasShortfall && <span className="ml-2 text-[10px] font-black uppercase text-amber-600">Stock short</span>}
                </td>
                <td className="px-4 py-2.5 text-slate-700">{data.sizeLabel}</td>
                <td className="px-4 py-2.5 text-right text-slate-700">{data.quantity}</td>
                <td className="px-4 py-2.5 text-right text-slate-500">{formatCurrency(data.menuPrice * data.quantity)}</td>
                <td className="px-4 py-2.5 text-right font-bold text-slate-900">{formatCurrency(data.totalCost)}</td>
                <td className="px-4 py-2.5 text-right whitespace-nowrap">
                  <button onClick={() => openEdit(expense, data)} aria-label="Edit staff meal"
                    className="p-1.5 text-slate-500 hover:text-violet-600"><Edit2 className="w-4 h-4" /></button>
                  <button onClick={() => void remove(expense, data)} aria-label="Delete staff meal"
                    className="p-1.5 text-slate-500 hover:text-red-600"><Trash2 className="w-4 h-4" /></button>
                </td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr><td colSpan={8} className="px-4 py-8 text-center text-slate-500">
                No staff meals yet. Tap Add Staff Meal.
              </td></tr>
            )}
          </tbody>
        </table>
      </div>

      {formOpen && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl w-full max-w-lg p-5 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-black text-slate-900">
                {editing ? 'Edit Staff Meal' : 'Add Staff Meal'}
              </h2>
              <button onClick={() => setFormOpen(false)} aria-label="Close"
                className="p-1.5 text-slate-500 hover:text-slate-800"><X className="w-5 h-5" /></button>
            </div>
            <div>
              <label className={labelCls}>Dish</label>
              <select value={form.dishName} className={inputCls}
                onChange={e => {
                  const next = dishes.find(d => d.name === e.target.value);
                  setForm(f => ({
                    ...f, dishName: e.target.value,
                    sizeLabel: next?.sizeType === 'piece' ? 'Regular' : 'Half',
                  }));
                }}>
                {MENU_CATEGORIES.map(category => (
                  <optgroup key={category} label={category}>
                    {dishes.filter(d => d.category === category).map(d => (
                      <option key={d.name} value={d.name}>{d.name}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Size</label>
                <select value={form.sizeLabel} className={inputCls}
                  onChange={e => setForm(f => ({ ...f, sizeLabel: e.target.value }))}>
                  {sizeOptions.map(o => (
                    <option key={o.label} value={o.label}>{o.label} — {formatCurrency(o.price)}</option>
                  ))}
                  {dish?.sizeType === 'kg' && <option value="Custom kg">Custom kg</option>}
                </select>
              </div>
              <div>
                <label className={labelCls}>Quantity</label>
                <input type="number" min="1" step="1" value={form.quantity} className={inputCls}
                  onChange={e => setForm(f => ({ ...f, quantity: parseInt(e.target.value) || 0 }))} />
              </div>
            </div>
            {isCustomKg && (
              <div>
                <label className={labelCls}>Custom kg</label>
                <input type="number" min="0" step="any" value={form.customKg} className={inputCls}
                  placeholder="e.g. 1.5"
                  onChange={e => setForm(f => ({ ...f, customKg: e.target.value }))} />
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Staff name</label>
                <input value={form.staffName} className={inputCls} list="staff-names"
                  placeholder="e.g. Ali"
                  onChange={e => setForm(f => ({ ...f, staffName: e.target.value }))} />
                <datalist id="staff-names">
                  {staffNames.map(name => <option key={name} value={name} />)}
                </datalist>
              </div>
              <div>
                <label className={labelCls}>Date</label>
                <input type="date" value={form.date} className={inputCls}
                  onChange={e => setForm(f => ({ ...f, date: e.target.value }))} />
              </div>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-3 text-sm space-y-1">
              <div className="flex justify-between">
                <span className="text-slate-500">Menu price (reference, not charged)</span>
                <b className="text-slate-700">{formatCurrency(menuPrice * (form.quantity || 0))}</b>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Recipe cost → Staff Food expense</span>
                <b className="text-slate-900">{formatCurrency(estimate?.totalCost || 0)}</b>
              </div>
              {estimate?.recipeMissing && (
                <p className="text-red-600 font-semibold">No recipe for this dish yet — cost will record as Rs 0.</p>
              )}
              {estimate?.hasShortfall && (
                <p className="text-amber-600 font-semibold">Ingredient stock is short — shortfall will be flagged.</p>
              )}
            </div>
            <div className="flex gap-2 justify-end">
              <button onClick={() => setFormOpen(false)}
                className="px-4 py-2.5 rounded-lg border border-slate-300 bg-white text-sm font-bold text-slate-700">
                Cancel
              </button>
              <button onClick={() => void save()} disabled={busy}
                className="px-4 py-2.5 rounded-lg bg-violet-600 text-white text-sm font-bold hover:bg-violet-700 disabled:opacity-50">
                {editing ? 'Save changes' : 'Record Staff Meal'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default StaffFood;

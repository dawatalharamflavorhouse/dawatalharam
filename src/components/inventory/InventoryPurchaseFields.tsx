import React from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { formatCurrency, cn } from '../../lib/utils';
import { weightedAverageCost } from '../../lib/recipes';
import type { InventoryItemKind } from '../../lib/inventory';

// Multi-line inventory purchase picker shared by Bills and Expenses.
// Items = ingredients + ready-made (purchased-mode) dishes.

export interface InventoryItemOption {
  id: string;
  name: string;
  unit: string;
  itemKind: InventoryItemKind;
  stock: number;
  wac: number;
}

export interface PurchaseLineDraft {
  productId: string;
  qty: string;
  rate: string;
}

export const emptyPurchaseLine = (items: InventoryItemOption[]): PurchaseLineDraft => ({
  productId: items[0]?.id || '', qty: '', rate: '',
});

export const purchaseDraftTotal = (lines: PurchaseLineDraft[]): number =>
  Math.round(lines.reduce((acc, l) => acc + (parseFloat(l.qty) || 0) * (parseFloat(l.rate) || 0), 0) * 100) / 100;

const inputCls = 'w-full px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-semibold text-slate-900 focus:outline-none focus:ring-2 focus:ring-violet-500/20 focus:border-violet-400';
const labelCls = 'text-[10px] font-bold text-slate-400 uppercase tracking-widest';

const InventoryPurchaseFields: React.FC<{
  items: InventoryItemOption[];
  lines: PurchaseLineDraft[];
  onChange: (lines: PurchaseLineDraft[]) => void;
}> = ({ items, lines, onChange }) => {
  const ingredients = items.filter(i => i.itemKind === 'ingredient');
  const readyMade = items.filter(i => i.itemKind === 'readyMade');
  const total = purchaseDraftTotal(lines);

  const setLine = (idx: number, patch: Partial<PurchaseLineDraft>) =>
    onChange(lines.map((l, i) => (i === idx ? { ...l, ...patch } : l)));

  if (items.length === 0) {
    return (
      <p className="text-sm font-semibold text-amber-700 bg-amber-50 border border-amber-200 rounded-2xl p-4">
        No inventory items yet. Load ingredients in Recipes → Ingredients &amp; Purchases,
        and load the restaurant menu for ready-made items like naan.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <label className={labelCls}>Inventory Items Purchased</label>
        <span className="text-[11px] font-semibold text-slate-400">
          Capitalised to inventory — not a P&amp;L expense
        </span>
      </div>
      {lines.map((line, idx) => {
        const item = items.find(i => i.id === line.productId);
        const qty = parseFloat(line.qty) || 0;
        const rate = parseFloat(line.rate) || 0;
        const newWac = item ? weightedAverageCost(item.stock, item.wac, qty, rate) : 0;
        return (
          <div key={idx} className="border border-slate-200 rounded-2xl p-3 space-y-2 bg-slate-50/50">
            <div className="flex items-center gap-2">
              <select className={cn(inputCls, 'flex-1 min-w-0 bg-white')} value={line.productId}
                onChange={e => setLine(idx, { productId: e.target.value })}>
                <option value="">Select item...</option>
                {ingredients.length > 0 && (
                  <optgroup label="Ingredients">
                    {ingredients.map(i => (
                      <option key={i.id} value={i.id}>{i.name} ({i.unit}) — in hand {i.stock}</option>
                    ))}
                  </optgroup>
                )}
                {readyMade.length > 0 && (
                  <optgroup label="Ready-made products">
                    {readyMade.map(i => (
                      <option key={i.id} value={i.id}>{i.name} ({i.unit}) — in hand {i.stock}</option>
                    ))}
                  </optgroup>
                )}
              </select>
              {lines.length > 1 && (
                <button type="button" aria-label="Remove line"
                  onClick={() => onChange(lines.filter((_, i) => i !== idx))}
                  className="p-2 text-rose-500 hover:bg-rose-50 rounded-lg shrink-0">
                  <Trash2 size={18} />
                </button>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className={labelCls}>Qty ({item?.unit || 'unit'})</label>
                <input className={cn(inputCls, 'bg-white text-center')} type="number" min="0" step="0.001"
                  value={line.qty} placeholder="e.g. 100"
                  onChange={e => setLine(idx, { qty: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Rate / {item?.unit || 'unit'} (Rs)</label>
                <input className={cn(inputCls, 'bg-white text-center')} type="number" min="0" step="0.01"
                  value={line.rate} placeholder="e.g. 10"
                  onChange={e => setLine(idx, { rate: e.target.value })} />
              </div>
              <div>
                <label className={labelCls}>Amount</label>
                <p className="px-3 py-2.5 text-sm font-extrabold text-slate-900">
                  {formatCurrency(Math.round(qty * rate * 100) / 100)}
                </p>
              </div>
            </div>
            {item && qty > 0 && (
              <p className="text-[11px] font-semibold text-slate-500">
                Stock {item.stock} → {Math.round((item.stock + qty) * 1000) / 1000} {item.unit} ·
                Weighted avg cost {formatCurrency(item.wac)} → {formatCurrency(newWac)}/{item.unit}
              </p>
            )}
          </div>
        );
      })}
      <div className="flex items-center justify-between">
        <button type="button"
          onClick={() => onChange([...lines, emptyPurchaseLine(items)])}
          className="flex items-center gap-2 px-4 py-2.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold rounded-xl">
          <Plus size={16} /> Add Item
        </button>
        <p className="text-sm font-extrabold text-slate-900">
          Total {formatCurrency(total)}
        </p>
      </div>
    </div>
  );
};

export default InventoryPurchaseFields;

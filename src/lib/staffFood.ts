// Staff Food (Talha, 2026-12-19): staff eat from the POS menu. It is NOT a
// sale — revenue 0, no cash/AR, excluded from sales count. The recipe (or
// ready-made stock) is deducted at weighted average cost and the cost hits
// P&L as the "Staff Food" expense account, so inventory falls and expense
// rises by the same amount and the balance sheet ties.
//
// Storage: one row in `expenses`, category 'Staff Food', amount = cost,
// description `stafffood:v1:` + JSON snapshot (dish, size, qty, staff name,
// date, ingredient consumption at WAC). expenseCategoryBreakdown reads it
// as a Staff Food expense line; item ledgers show the consumption; edit /
// delete reverse the exact snapshot (minus any clamped shortfall).

import {
  computeSaleConsumption, dishModeOf, normalizeDishRecipe, parseRecipe,
  purchasedStock, roundMoney, type ConsumptionLine, type RecipeSizeKind,
} from './recipes';
import type { MenuDish } from './menuData';

export const STAFF_FOOD_CATEGORY = 'Staff Food';
export const STAFF_FOOD_PREFIX = 'stafffood:v1:';

export interface StaffFoodData {
  staffName: string;
  dishName: string;
  category: string;
  sizeLabel: string;
  sizeKind: RecipeSizeKind;
  kgAmount?: number;
  quantity: number;
  /** yyyy-mm-dd */
  date: string;
  /** Menu price at the time (reference only — never revenue). */
  menuPrice: number;
  consumption: ConsumptionLine[];
  totalCost: number;
  recipeMissing: boolean;
  costIncomplete: boolean;
  hasShortfall: boolean;
}

export const isStaffFoodExpense = (expense: { description?: string | null }): boolean =>
  typeof expense?.description === 'string' && expense.description.startsWith(STAFF_FOOD_PREFIX);

export const serializeStaffFood = (data: StaffFoodData): string =>
  STAFF_FOOD_PREFIX + JSON.stringify(data);

export const parseStaffFood = (description: unknown): StaffFoodData | null => {
  if (typeof description !== 'string' || !description.startsWith(STAFF_FOOD_PREFIX)) return null;
  try {
    const p = JSON.parse(description.slice(STAFF_FOOD_PREFIX.length));
    const consumption: ConsumptionLine[] = (Array.isArray(p?.consumption) ? p.consumption : [])
      .filter((l: any) => l?.ingredientId && Number(l.qty) > 0)
      .map((l: any) => ({
        ingredientId: String(l.ingredientId),
        name: String(l.name || 'Ingredient'),
        unit: String(l.unit || 'piece'),
        qty: Number(l.qty) || 0,
        unitCost: Number(l.unitCost) || 0,
        totalCost: Number(l.totalCost) || 0,
        stockInHand: Number(l.stockInHand) || 0,
        shortfall: Number(l.shortfall) || 0,
      }));
    return {
      staffName: String(p?.staffName || ''),
      dishName: String(p?.dishName || ''),
      category: String(p?.category || ''),
      sizeLabel: String(p?.sizeLabel || 'Regular'),
      sizeKind: ['half', 'full', 'kg', 'regular'].includes(p?.sizeKind) ? p.sizeKind : 'regular',
      ...(Number(p?.kgAmount) > 0 ? { kgAmount: Number(p.kgAmount) } : {}),
      quantity: Number(p?.quantity) || 1,
      date: String(p?.date || ''),
      menuPrice: Number(p?.menuPrice) || 0,
      consumption,
      totalCost: roundMoney(Number(p?.totalCost) || 0),
      recipeMissing: p?.recipeMissing === true,
      costIncomplete: p?.costIncomplete === true,
      hasShortfall: p?.hasShortfall === true,
    };
  } catch {
    return null;
  }
};

export const staffFoodMemo = (data: StaffFoodData): string =>
  `Staff Food: ${data.staffName} — ${data.dishName}`
  + `${data.sizeLabel && data.sizeLabel !== 'Regular' ? ` (${data.sizeLabel})` : ''}`
  + `${data.quantity > 1 ? ` x ${data.quantity}` : ''}`;

/**
 * Cost snapshot for a staff meal: cooked dishes deduct recipe ingredients
 * (Half/Full separate, grams recipes, kg scaling), purchased dishes deduct
 * ready-made stock — exactly the sale costing path, at current WAC.
 */
export const computeStaffFoodCost = (params: {
  dish: MenuDish;
  dishProduct: any;
  ingredientById: Map<string, any>;
  sizeKind: RecipeSizeKind;
  kgAmount?: number;
  quantity: number;
}): {
  consumption: ConsumptionLine[];
  totalCost: number;
  recipeMissing: boolean;
  costIncomplete: boolean;
  hasShortfall: boolean;
} => {
  const { dish, dishProduct, ingredientById, sizeKind, kgAmount, quantity } = params;
  const mode = dishModeOf(dish.category, dishProduct?.brand);
  if (mode === 'purchased' && dishProduct) {
    const stock = purchasedStock(dishProduct);
    const qty = Number(quantity) || 0;
    const line: ConsumptionLine = {
      ingredientId: dishProduct.id, name: dish.name, unit: dishProduct.unit || 'piece',
      qty, unitCost: stock.wac, totalCost: roundMoney(qty * stock.wac),
      stockInHand: stock.qty, shortfall: Math.max(0, qty - stock.qty),
    };
    return {
      consumption: qty > 0 ? [line] : [],
      totalCost: line.totalCost,
      recipeMissing: false,
      costIncomplete: !stock.initialized || stock.wac <= 0,
      hasShortfall: line.shortfall > 0,
    };
  }
  const recipe = normalizeDishRecipe(parseRecipe(dishProduct?.brand), dish.sizeType);
  return computeSaleConsumption(recipe, ingredientById, sizeKind, kgAmount, quantity);
};

/** Stock to restore when a staff meal is edited/deleted: qty minus the
 *  shortfall that was clamped away (never deducted) at record time. */
export const staffFoodRestoreQty = (line: ConsumptionLine): number =>
  Math.round(Math.max(0, line.qty - (line.shortfall || 0)) * 1e6) / 1e6;

/** Remembered staff names from past staff-food rows (dropdown). */
export const staffNamesFromExpenses = (expenses: any[]): string[] => {
  const seen = new Map<string, string>();
  for (const expense of expenses || []) {
    const data = parseStaffFood(expense?.description);
    const name = data?.staffName.trim();
    if (name && !seen.has(name.toLowerCase())) seen.set(name.toLowerCase(), name);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
};

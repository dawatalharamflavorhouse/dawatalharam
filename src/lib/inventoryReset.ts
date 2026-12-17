// Fresh-start reset of inventory items (Talha, 2026-12-17): remove every
// inventory item created so far so items can be created from the start,
// KEEPING the 40 menu dishes, sales, bills, expenses, customers and the
// standard Chart of Accounts.
//
// Removed: ingredient rows + ready-made product rows created via COA,
// their per-item ledger accounts (inv-item-*) and COA item links, and
// recipe lines referencing removed ingredients (recipe then shows as
// missing until re-entered). Ready-made MENU dishes (Naan/Roti) are kept;
// only their opening stock/WAC is reset to "not set".
// Transactions referencing removed items are kept (history preserved);
// their snapshots still carry the item name for ledger detail.
// The plan is pure and idempotent: re-running after a partial failure
// picks up whatever remains, including orphan ledger accounts/links.

import { itemAccountId, type CoaDocument } from './coa';
import { parseBillData } from './bills';
import { parseInventoryPurchase } from './inventory';
import {
  READY_MADE_CATEGORY, dishModeOf, isIngredient, parseRecipe, purchasedStock,
  serializeRecipe,
} from './recipes';
import { MENU_DISHES } from './menuData';
import { isCoaConfigProduct } from './coaStoreCore';

const MENU_NAMES = new Set(MENU_DISHES.map(d => d.name));
const MENU_CATEGORY = new Map(MENU_DISHES.map(d => [d.name, d.category]));

export interface ResetPlan {
  /** Ingredient + ready-made product rows to delete. */
  deleteProducts: Array<{ id: string; name: string; kind: 'ingredient' | 'readyMade' }>;
  /** Menu dishes whose purchased stock/WAC resets to not-set (dish kept). */
  resetDishes: Array<{ id: string; name: string }>;
  /** Per-item ledger account ids to remove from the COA (incl. orphans). */
  removeAccountIds: string[];
  /** COA item-link product ids to remove (incl. orphans). */
  removeLinkIds: string[];
  /** Dishes whose recipes lose lines referencing removed ingredients. */
  recipeChanges: Array<{ id: string; name: string; removedLines: number; newBrand: string }>;
  /** Counts of kept transactions referencing removed items (warning). */
  referencingBillsExpenses: number;
  referencingSales: number;
  /** Menu dishes kept (for the confirmation message). */
  menuDishesKept: number;
  isEmpty: boolean;
}

export const planInventoryReset = (
  products: any[], coa: CoaDocument, expenses: any[] = [], sales: any[] = [],
): ResetPlan => {
  const real = (products || []).filter(p => p && !isCoaConfigProduct(p));
  const deleteProducts: ResetPlan['deleteProducts'] = [];
  const resetDishes: ResetPlan['resetDishes'] = [];
  let menuDishesKept = 0;

  for (const p of real) {
    if (isIngredient(p)) {
      deleteProducts.push({ id: p.id, name: p.name, kind: 'ingredient' });
    } else if (p.category === READY_MADE_CATEGORY) {
      deleteProducts.push({ id: p.id, name: p.name, kind: 'readyMade' });
    } else if (MENU_NAMES.has(p.name)) {
      menuDishesKept += 1;
      const mode = dishModeOf(MENU_CATEGORY.get(p.name), p.brand);
      if (mode === 'purchased' && purchasedStock(p).initialized) {
        resetDishes.push({ id: p.id, name: p.name });
      }
    }
  }

  const removedIds = new Set([
    ...deleteProducts.map(p => p.id),
    ...resetDishes.map(p => p.id),
  ]);
  const productIds = new Set(real.map(p => p.id));

  // Per-item ledger accounts for removed/reset items + orphans whose item
  // row is already gone (partial previous reset).
  const removeAccountIds = coa.accounts
    .filter(a => a.id.startsWith('inv-item-')
      && (removedIds.has(a.id.slice('inv-item-'.length))
        || !productIds.has(a.id.slice('inv-item-'.length))))
    .map(a => a.id);
  const removeLinkIds = Object.keys(coa.itemLinks)
    .filter(id => removedIds.has(id) || !productIds.has(id));

  // Recipe lines referencing deleted ingredients are cleared.
  const deletedIngredientIds = new Set(
    deleteProducts.filter(p => p.kind === 'ingredient').map(p => p.id),
  );
  const recipeChanges: ResetPlan['recipeChanges'] = [];
  for (const p of real) {
    if (removedIds.has(p.id)) continue;
    const recipe = parseRecipe(p.brand);
    const strip = (lines: typeof recipe.half) =>
      lines.filter(l => !deletedIngredientIds.has(l.ingredientId));
    const half = strip(recipe.half);
    const full = strip(recipe.full);
    const regular = strip(recipe.regular);
    const removedLines = (recipe.half.length - half.length)
      + (recipe.full.length - full.length)
      + (recipe.regular.length - regular.length);
    if (removedLines > 0) {
      recipeChanges.push({
        id: p.id, name: p.name, removedLines,
        newBrand: serializeRecipe({ ...recipe, half, full, regular }),
      });
    }
  }

  const deletedIds = new Set(deleteProducts.map(p => p.id));
  let referencingBillsExpenses = 0;
  for (const expense of expenses || []) {
    const bill = parseBillData(expense.description);
    const paid = parseInventoryPurchase(expense.description);
    const lines = bill?.kind === 'inventory' ? (bill.purchaseLines || [])
      : paid ? paid.lines : [];
    if (lines.some((l: any) => deletedIds.has(l.productId))) referencingBillsExpenses += 1;
  }
  let referencingSales = 0;
  for (const sale of sales || []) {
    const hit = (Array.isArray(sale.items) ? sale.items : []).some((item: any) =>
      (Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : [])
        .some((l: any) => deletedIds.has(l.ingredientId)));
    if (hit) referencingSales += 1;
  }

  return {
    deleteProducts, resetDishes, removeAccountIds, removeLinkIds,
    recipeChanges, referencingBillsExpenses, referencingSales, menuDishesKept,
    isEmpty: deleteProducts.length === 0 && resetDishes.length === 0
      && removeAccountIds.length === 0 && removeLinkIds.length === 0
      && recipeChanges.length === 0,
  };
};

/** COA after reset: item ledger accounts + links removed, rest untouched. */
export const applyResetToCoa = (coa: CoaDocument, plan: ResetPlan): CoaDocument => {
  const removeAccounts = new Set(plan.removeAccountIds);
  const itemLinks = { ...coa.itemLinks };
  for (const id of plan.removeLinkIds) delete itemLinks[id];
  return {
    ...coa,
    accounts: coa.accounts.filter(a => !removeAccounts.has(a.id)),
    itemLinks,
  };
};

/** Brand for a reset ready-made dish: purchased mode, stock not set. */
export const resetDishBrand = (brand: unknown): string => {
  const recipe = parseRecipe(brand);
  return serializeRecipe({
    half: recipe.half, full: recipe.full, regular: recipe.regular,
    mode: 'purchased', stockInitialized: false,
  });
};

export { itemAccountId };

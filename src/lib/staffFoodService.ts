// Staff Food recording: expense row (category Staff Food, cost snapshot in
// description) + recipe/ready-made stock deduction. Edit reverses the old
// snapshot before applying the new one; delete restores stock exactly
// (minus clamped shortfall). No finance transaction — no cash moves.
import { supabase } from './supabase';
import { db, type ExpenseRow } from './db';
import type { ActorMeta } from './financeAccounts';
import { isIngredient } from './recipes';
import {
  STAFF_FOOD_CATEGORY, computeStaffFoodCost, parseStaffFood,
  serializeStaffFood, staffFoodRestoreQty, type StaffFoodData,
} from './staffFood';
import type { MenuDish } from './menuData';
import type { RecipeSizeKind } from './recipes';

export interface StaffFoodInput {
  dish: MenuDish;
  sizeLabel: string;
  sizeKind: RecipeSizeKind;
  kgAmount?: number;
  quantity: number;
  staffName: string;
  /** yyyy-mm-dd */
  date: string;
  menuPrice: number;
}

const readProducts = async (shopId: string): Promise<any[]> => {
  const { data, error } = await supabase.from('products').select('*').eq('shopId', shopId);
  if (error) throw new Error(`Could not read menu/inventory: ${error.message}`);
  return data || [];
};

const buildData = (input: StaffFoodInput, products: any[]): StaffFoodData => {
  const dishProduct = products.find(p => p.name === input.dish.name);
  if (!dishProduct) throw new Error('Dish not found in the shop menu. Load the restaurant menu first.');
  const ingredientById = new Map(products.filter(isIngredient).map(p => [p.id, p]));
  const cost = computeStaffFoodCost({
    dish: input.dish, dishProduct, ingredientById,
    sizeKind: input.sizeKind, kgAmount: input.kgAmount, quantity: input.quantity,
  });
  return {
    staffName: input.staffName.trim(),
    dishName: input.dish.name,
    category: input.dish.category,
    sizeLabel: input.sizeLabel,
    sizeKind: input.sizeKind,
    ...(input.kgAmount ? { kgAmount: input.kgAmount } : {}),
    quantity: input.quantity,
    date: input.date,
    menuPrice: input.menuPrice,
    consumption: cost.consumption,
    totalCost: cost.totalCost,
    recipeMissing: cost.recipeMissing,
    costIncomplete: cost.costIncomplete,
    hasShortfall: cost.hasShortfall,
  };
};

/** Apply stock deltas (productId -> signed change), clamped at 0, logged. */
const applyStock = async (
  shopId: string, actor: ActorMeta, deltas: Map<string, number>,
  products: any[], reason: string, notes: string,
) => {
  const byId = new Map(products.map(p => [p.id, p]));
  for (const [productId, delta] of deltas) {
    if (!delta) continue;
    const product = byId.get(productId);
    if (!product) continue;
    const current = Number(product.stockQuantity) || 0;
    // Ready-made dishes may still carry the 9999 placeholder before stock
    // is initialized; consumption shortfall already covers that case, and
    // deducting from the placeholder would corrupt it — only touch real
    // stock rows (ingredients, or initialized ready-made).
    const isPlaceholder = !isIngredient(product)
      && current >= 9999 && delta < 0;
    const newStock = isPlaceholder ? current : Math.max(0, Math.round((current + delta) * 1e6) / 1e6);
    if (newStock !== current) {
      const { data: updated, error } = await supabase.from('products')
        .update({ stockQuantity: newStock, updatedAt: new Date().toISOString() })
        .eq('id', productId).select('*').single();
      if (error) throw new Error(`Stock update failed for ${product.name}: ${error.message}`);
      await db.products.put(updated as any);
      product.stockQuantity = newStock;
    }
    const { error: logError } = await supabase.from('inventory_logs').insert({
      id: crypto.randomUUID(), shopId, productId, productName: product.name,
      action: delta < 0 ? 'staff_food' : 'staff_food_reversal',
      type: delta < 0 ? 'staff_food' : 'staff_food_reversal',
      change: delta, quantityChange: delta, newStock,
      reason, notes,
      actorName: actor.actorName, actorRole: actor.actorRole, createdBy: actor.createdBy,
      createdAt: new Date().toISOString(), createdAtClient: new Date().toISOString(),
    });
    if (logError) console.warn('[StaffFood] inventory log failed', logError.message);
  }
};

const deductionDeltas = (data: StaffFoodData): Map<string, number> => {
  const deltas = new Map<string, number>();
  for (const line of data.consumption) {
    deltas.set(line.ingredientId, (deltas.get(line.ingredientId) || 0) - line.qty);
  }
  return deltas;
};

const restoreDeltas = (data: StaffFoodData): Map<string, number> => {
  const deltas = new Map<string, number>();
  for (const line of data.consumption) {
    const qty = staffFoodRestoreQty(line);
    if (qty > 0) deltas.set(line.ingredientId, (deltas.get(line.ingredientId) || 0) + qty);
  }
  return deltas;
};

const expenseRow = (
  id: string, shopId: string, actor: ActorMeta, data: StaffFoodData, createdAt?: string,
): ExpenseRow => {
  const now = new Date().toISOString();
  const dateIso = new Date(`${data.date}T00:00:00`).toISOString();
  return {
    id, shopId,
    category: STAFF_FOOD_CATEGORY,
    description: serializeStaffFood(data),
    amount: data.totalCost,
    expenseDate: dateIso,
    paidFromAccountId: null,
    createdAtClient: dateIso,
    createdAt: createdAt || now,
    updatedAt: now,
    actorName: actor.actorName,
    actorRole: actor.actorRole,
    createdBy: actor.createdBy,
  } as ExpenseRow;
};

export const recordStaffFood = async (params: {
  shopId: string; actor: ActorMeta; input: StaffFoodInput;
}): Promise<StaffFoodData> => {
  const { shopId, actor, input } = params;
  if (!input.staffName.trim()) throw new Error('Enter the staff name.');
  if (!(input.quantity > 0)) throw new Error('Quantity must be above 0.');
  const products = await readProducts(shopId);
  const data = buildData(input, products);
  const row = expenseRow(crypto.randomUUID(), shopId, actor, data);
  const { error } = await supabase.from('expenses').insert(row as any);
  if (error) throw new Error(`Staff food could not be saved: ${error.message}`);
  await db.expenses.put(row);
  await applyStock(shopId, actor, deductionDeltas(data), products,
    `Staff Food: ${data.dishName} (${data.sizeLabel}) x ${data.quantity} for ${data.staffName}`,
    `Recipe cost Rs ${data.totalCost} to Staff Food expense (not a sale).`);
  return data;
};

export const updateStaffFood = async (params: {
  shopId: string; actor: ActorMeta; expense: ExpenseRow; input: StaffFoodInput;
}): Promise<StaffFoodData> => {
  const { shopId, actor, expense, input } = params;
  const old = parseStaffFood(expense.description);
  if (!old) throw new Error('This is not a staff food entry.');
  if (!input.staffName.trim()) throw new Error('Enter the staff name.');
  const products = await readProducts(shopId);
  // Reverse old snapshot first so the new costing sees restored stock.
  await applyStock(shopId, actor, restoreDeltas(old), products,
    `Staff Food reversal (edit): ${old.dishName} for ${old.staffName}`,
    'Stock restored before re-recording the edited staff meal.');
  const fresh = await readProducts(shopId);
  const data = buildData(input, fresh);
  const row = expenseRow(expense.id, shopId, actor, data, expense.createdAt || undefined);
  const { error } = await supabase.from('expenses').update(row as any).eq('id', expense.id);
  if (error) throw new Error(`Staff food could not be updated: ${error.message}`);
  await db.expenses.put(row);
  await applyStock(shopId, actor, deductionDeltas(data), fresh,
    `Staff Food: ${data.dishName} (${data.sizeLabel}) x ${data.quantity} for ${data.staffName}`,
    `Recipe cost Rs ${data.totalCost} to Staff Food expense (not a sale).`);
  return data;
};

export const deleteStaffFood = async (params: {
  shopId: string; actor: ActorMeta; expense: ExpenseRow;
}): Promise<void> => {
  const { shopId, actor, expense } = params;
  const old = parseStaffFood(expense.description);
  if (!old) throw new Error('This is not a staff food entry.');
  const products = await readProducts(shopId);
  await applyStock(shopId, actor, restoreDeltas(old), products,
    `Staff Food reversal (deleted): ${old.dishName} for ${old.staffName}`,
    'Stock restored; Staff Food expense removed.');
  const { error } = await supabase.from('expenses').delete().eq('id', expense.id);
  if (error) throw new Error(`Staff food could not be deleted: ${error.message}`);
  await db.expenses.delete(expense.id);
};

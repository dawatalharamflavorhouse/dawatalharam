// Recording inventory purchases (ingredients + ready-made dishes) through
// Bills & Expenses, and reversing them safely. See lib/inventory.ts for the
// accounting/storage design. One underlying flow for Recipes, Bills and
// Expenses so a purchase is never recorded twice.

import { supabase } from './supabase';
import { db, type ExpenseRow } from './db';
import {
  deleteExpenseWithAccount, recordExpenseWithAccount, type ActorMeta,
} from './financeAccounts';
import { serializeBill, parseBillData } from './bills';
import { categoryLinesTotal, cleanCategoryLines, type CategoryLine } from './categoryLines';
import {
  INVENTORY_PURCHASE_CATEGORY, applyPurchase, parseInventoryPurchase,
  purchaseLinesTotal, purchaseSummary, reversePurchase,
  serializeInventoryPurchase, type InventoryPurchaseLine,
} from './inventory';
import {
  dishModeOf, isIngredient, parseRecipe, purchasedStock, serializeRecipe,
  type DishMode, READY_MADE_CATEGORY } from './recipes';
import { MENU_DISHES } from './menuData';

const MENU_CATEGORY = new Map(MENU_DISHES.map(d => [d.name, d.category]));

export interface PurchaseInputLine {
  productId: string;
  /** Optional Item details description column text. */
  description?: string;
  qty: number;
  rate: number;
}

/** Merge duplicate items into one line (weighted rate); distinct line
 *  descriptions are kept, joined with '; '. */
const mergeInputLines = (
  input: PurchaseInputLine[],
): Map<string, { qty: number; amount: number; description: string }> => {
  const merged = new Map<string, { qty: number; amount: number; descriptions: string[] }>();
  for (const line of input) {
    if (!line.productId || !(line.qty > 0) || line.rate < 0) {
      throw new Error('Every purchase line needs an item, quantity above 0 and a rate.');
    }
    const cur = merged.get(line.productId) || { qty: 0, amount: 0, descriptions: [] };
    cur.qty += line.qty;
    cur.amount += line.qty * line.rate;
    const desc = String(line.description || '').trim();
    if (desc && !cur.descriptions.includes(desc)) cur.descriptions.push(desc);
    merged.set(line.productId, cur);
  }
  return new Map([...merged].map(([id, agg]) => [id, {
    qty: agg.qty, amount: agg.amount, description: agg.descriptions.join('; '),
  }]));
};

export type PurchasePayment =
  | { kind: 'paid'; accountId: string }
  | { kind: 'bill' }
  | { kind: 'unpaid' }; // inventory in, no cash/AP record (Recipes legacy option)

const writeLog = async (
  shopId: string, actor: ActorMeta, log: Record<string, unknown>,
) => {
  const { error } = await supabase.from('inventory_logs').insert({
    id: crypto.randomUUID(), shopId,
    actorName: actor.actorName, actorRole: actor.actorRole, createdBy: actor.createdBy,
    createdAt: new Date().toISOString(), createdAtClient: new Date().toISOString(),
    ...log,
  });
  if (error) throw new Error(error.message);
};

const readProducts = async (ids: string[]): Promise<Map<string, any>> => {
  const { data, error } = await supabase.from('products').select('*').in('id', ids);
  if (error) throw new Error(`Could not read inventory items: ${error.message}`);
  return new Map((data || []).map((p: any) => [p.id, p]));
};

/** Effective base stock/WAC: ready-made dishes ignore the seeded 9999
 *  placeholder until opening stock / first purchase initializes them. */
const baseStock = (product: any): { qty: number; wac: number; readyMade: boolean } => {
  if (isIngredient(product)) {
    return { qty: Number(product.stockQuantity) || 0, wac: Number(product.costPrice) || 0, readyMade: false };
  }
  const s = purchasedStock(product);
  return { qty: s.qty, wac: s.wac, readyMade: true };
};

export interface RecordedPurchase {
  total: number;
  lines: InventoryPurchaseLine[];
  expenseId?: string;
}

export const recordInventoryPurchase = async (params: {
  shopId: string;
  actor: ActorMeta;
  vendor: string;
  description?: string;
  /** yyyy-mm-dd */
  date: string;
  dueDate?: string;
  lines: PurchaseInputLine[];
  payment: PurchasePayment;
  /** QBO Category details lines on the same transaction (P&L expense). */
  categoryLines?: CategoryLine[];
  billNo?: string;
  terms?: string;
  paymentMethod?: string;
  refNo?: string;
  /** Deterministic row id (recurring occurrence idempotency). */
  expenseId?: string;
  /** Recurring template link stored on the generated bill. */
  recurring?: { templateId: string; templateName: string; occurrenceDate: string; key: string };
}): Promise<RecordedPurchase> => {
  const { shopId, actor } = params;
  const merged = mergeInputLines(params.lines);
  if (merged.size === 0) throw new Error('Add at least one inventory item to the purchase.');

  const products = await readProducts([...merged.keys()]);
  const lines: InventoryPurchaseLine[] = [];
  for (const [productId, agg] of merged) {
    const product = products.get(productId);
    if (!product || product.shopId !== shopId) throw new Error('An inventory item could not be found. Refresh and try again.');
    const rate = agg.qty > 0 ? agg.amount / agg.qty : 0;
    const base = baseStock(product);
    const applied = applyPurchase(base.qty, base.wac, agg.qty, rate);
    lines.push({
      productId,
      name: product.name,
      ...(agg.description ? { description: agg.description } : {}),
      itemKind: base.readyMade ? 'readyMade' : 'ingredient',
      unit: product.unit || (base.readyMade ? 'piece' : 'kg'),
      qty: agg.qty,
      rate: Math.round(rate * 100) / 100,
      amount: applied.amount,
      prevQty: base.qty,
      prevWac: base.wac,
      newQty: applied.newQty,
      newWac: applied.newWac,
    });
  }
  const categoryLines = cleanCategoryLines(params.categoryLines);
  const total = purchaseLinesTotal(lines) + categoryLinesTotal(categoryLines);
  if (!(total > 0) || Math.abs(total - Math.round(total)) > 0.01) {
    throw new Error(`Purchase total must be whole rupees above 0 (currently Rs ${total}). Adjust quantity/rate.`);
  }
  const totalWhole = Math.round(total);
  const dateIso = new Date(`${params.date}T00:00:00`).toISOString();
  const vendor = params.vendor.trim() || 'Supplier';
  const description = params.description?.trim()
    || `Inventory purchase: ${purchaseSummary(lines)}`;

  // 1) Money / payable record first (validates account balance for paid-now).
  let expenseId: string | undefined;
  if (params.payment.kind === 'paid') {
    const result = await recordExpenseWithAccount({
      shopId,
      category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
      description: serializeInventoryPurchase({
        vendor, description, lines,
        ...(categoryLines.length ? { categoryLines } : {}),
        ...(params.paymentMethod ? { paymentMethod: params.paymentMethod } : {}),
        ...(params.refNo ? { refNo: params.refNo } : {}),
      }),
      amount: totalWhole,
      expenseDate: dateIso,
      accountId: params.payment.accountId,
      actor,
    });
    expenseId = result.expenseId;
  } else if (params.payment.kind === 'bill') {
    const now = new Date().toISOString();
    const row: ExpenseRow = {
      id: params.expenseId || crypto.randomUUID(),
      shopId,
      category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
      description: serializeBill({
        vendor,
        dueDate: params.dueDate || params.date,
        description,
        payments: [],
        kind: 'inventory',
        purchaseLines: lines,
        ...(categoryLines.length ? { categoryLines } : {}),
        ...(params.billNo ? { billNo: params.billNo } : {}),
        ...(params.terms ? { terms: params.terms } : {}),
        ...(params.recurring ? { recurring: params.recurring } : {}),
      }),
      amount: totalWhole,
      expenseDate: dateIso,
      paidFromAccountId: null,
      createdAtClient: dateIso,
      createdAt: now,
      updatedAt: now,
      actorName: actor.actorName,
      actorRole: actor.actorRole,
      createdBy: actor.createdBy,
    } as ExpenseRow;
    const { error } = await supabase.from('expenses').insert(row as any);
    if (error) throw new Error(error.message);
    await db.expenses.put(row);
    expenseId = row.id;
  }

  // 2) Inventory in: stock + weighted average cost (+ ready-made initialized).
  try {
    for (const line of lines) {
      const product = products.get(line.productId);
      const patch: Record<string, unknown> = {
        stockQuantity: line.newQty,
        costPrice: line.newWac,
        updatedAt: new Date().toISOString(),
      };
      if (line.itemKind === 'readyMade') {
        const recipe = parseRecipe(product.brand);
        patch.brand = serializeRecipe({ ...recipe, mode: 'purchased', stockInitialized: true });
        patch.unit = product.unit || 'piece';
      }
      const { data: updated, error } = await supabase.from('products')
        .update(patch).eq('id', line.productId).select('*').single();
      if (error) throw new Error(error.message);
      await db.products.put(updated as any);
      await writeLog(shopId, actor, {
        productId: line.productId, productName: line.name,
        action: 'purchase', type: 'purchase',
        change: line.qty, quantityChange: line.qty, newStock: line.newQty,
        reason: params.payment.kind === 'bill'
          ? 'Inventory purchase (bill — payable)'
          : 'Inventory purchase',
        notes: `Purchased ${line.qty} ${line.unit} @ Rs ${line.rate} on ${params.date} from ${vendor}.`
          + ` Weighted average cost Rs ${line.prevWac} -> Rs ${line.newWac} per ${line.unit}.`,
      });
    }
  } catch (e: any) {
    throw new Error(
      `The ${params.payment.kind === 'bill' ? 'bill' : 'payment'} was recorded, but inventory could not be updated: ${e?.message || e}. Tell your admin before recording it again.`,
    );
  }

  return { total: totalWhole, lines, expenseId };
};

/**
 * Delete a paid-now inventory purchase or an UNPAID inventory bill, reversing
 * inventory first. Blocked when stock was already consumed or (bills) any
 * payment exists — partial payments must be reversed first.
 */
export const reverseInventoryPurchase = async (params: {
  shopId: string;
  actor: ActorMeta;
  expense: ExpenseRow;
  /** Caller already reversed every bill payment in the finance ledger. */
  paymentsAlreadyReversed?: boolean;
}): Promise<void> => {
  const { shopId, actor, expense } = params;
  const billData = parseBillData(expense.description);
  const paidData = parseInventoryPurchase(expense.description);
  const lines = billData?.kind === 'inventory'
    ? (billData.purchaseLines || [])
    : (paidData?.lines || []);
  if (lines.length === 0) throw new Error('This is not an inventory purchase record.');
  if (billData && billData.payments.length > 0 && !params.paymentsAlreadyReversed) {
    throw new Error('This inventory bill has payments and cannot be deleted. Reverse the payments first.');
  }

  const products = await readProducts(lines.map(l => l.productId));
  const updates: Array<{ line: InventoryPurchaseLine; product: any; newQty: number; newWac: number }> = [];
  for (const line of lines) {
    const product = products.get(line.productId);
    if (!product) throw new Error(`${line.name} no longer exists; cannot reverse this purchase.`);
    const base = baseStock(product);
    const reversed = reversePurchase(base.qty, base.wac, line);
    if (!reversed.ok) throw new Error(reversed.reason);
    updates.push({ line, product, newQty: reversed.newQty, newWac: reversed.newWac });
  }

  for (const u of updates) {
    const { data: updated, error } = await supabase.from('products')
      .update({ stockQuantity: u.newQty, costPrice: u.newWac, updatedAt: new Date().toISOString() })
      .eq('id', u.line.productId).select('*').single();
    if (error) throw new Error(error.message);
    await db.products.put(updated as any);
    await writeLog(shopId, actor, {
      productId: u.line.productId, productName: u.line.name,
      action: 'deduction', type: 'deduction',
      change: -u.line.qty, quantityChange: -u.line.qty, newStock: u.newQty,
      reason: 'Inventory purchase reversed (deleted)',
      notes: `Reversed purchase of ${u.line.qty} ${u.line.unit} @ Rs ${u.line.rate}. Weighted average cost now Rs ${u.newWac}.`,
    });
  }

  if (billData) {
    const { error } = await supabase.from('expenses').delete().eq('id', expense.id);
    if (error) throw new Error(error.message);
    await db.expenses.delete(expense.id);
  } else {
    await deleteExpenseWithAccount({ shopId, expenseId: expense.id, actor, existingExpense: expense });
  }
};

/** Opening stock for a ready-made dish (no cash/AP; opening equity in BS). */
export const setOpeningStock = async (params: {
  shopId: string;
  actor: ActorMeta;
  productId: string;
  qty: number;
  rate: number;
}): Promise<void> => {
  if (!(params.qty >= 0) || params.rate < 0) throw new Error('Opening quantity/rate cannot be negative.');
  const products = await readProducts([params.productId]);
  const product = products.get(params.productId);
  if (!product) throw new Error('Dish not found. Load the menu first.');
  const recipe = parseRecipe(product.brand);
  const { data: updated, error } = await supabase.from('products')
    .update({
      stockQuantity: params.qty,
      costPrice: params.rate,
      brand: serializeRecipe({ ...recipe, mode: 'purchased', stockInitialized: true }),
      unit: product.unit || 'piece',
      updatedAt: new Date().toISOString(),
    })
    .eq('id', params.productId).select('*').single();
  if (error) throw new Error(error.message);
  await db.products.put(updated as any);
  await writeLog(params.shopId, params.actor, {
    productId: params.productId, productName: product.name,
    action: 'addition', type: 'addition',
    change: params.qty, quantityChange: params.qty, newStock: params.qty,
    reason: 'Opening stock (ready-made)',
    notes: `Opening stock ${params.qty} ${product.unit || 'piece'} @ Rs ${params.rate} (weighted average cost).`,
  });
};

/** Switch a dish between Cooked (recipe) and Purchased (ready-made). */
export const setDishMode = async (params: {
  shopId: string;
  actor: ActorMeta;
  productId: string;
  mode: DishMode;
  openingQty?: number;
  openingRate?: number;
}): Promise<void> => {
  const products = await readProducts([params.productId]);
  const product = products.get(params.productId);
  if (!product) throw new Error('Dish not found. Load the menu first.');
  const recipe = parseRecipe(product.brand);
  const patch: Record<string, unknown> = { updatedAt: new Date().toISOString() };
  if (params.mode === 'purchased') {
    const hasOpening = params.openingQty != null;
    patch.brand = serializeRecipe({
      ...recipe, mode: 'purchased',
      stockInitialized: hasOpening ? true : recipe.stockInitialized,
    });
    if (hasOpening) {
      patch.stockQuantity = Math.max(0, params.openingQty || 0);
      patch.costPrice = Math.max(0, params.openingRate || 0);
      patch.unit = product.unit || 'piece';
    }
  } else {
    patch.brand = serializeRecipe({ ...recipe, mode: 'cooked' });
  }
  const { data: updated, error } = await supabase.from('products')
    .update(patch).eq('id', params.productId).select('*').single();
  if (error) throw new Error(error.message);
  await db.products.put(updated as any);
  await writeLog(params.shopId, params.actor, {
    productId: params.productId, productName: product.name,
    action: 'adjustment', type: 'adjustment',
    change: 0, quantityChange: 0,
    newStock: Number((updated as any).stockQuantity) || 0,
    reason: params.mode === 'purchased'
      ? 'Switched to Purchased / Ready-made mode'
      : 'Switched to Cooked (recipe) mode',
    notes: params.mode === 'purchased' && params.openingQty != null
      ? `Opening stock ${params.openingQty} @ Rs ${params.openingRate || 0}.`
      : `Mode changed to ${params.mode}.`,
  });
};

export const isReadyMadeDish = (product: any): boolean =>
  !!product && (product.category === READY_MADE_CATEGORY
    || (MENU_CATEGORY.has(product.name)
      && dishModeOf(MENU_CATEGORY.get(product.name), product.brand) === 'purchased'));

/** Selectable inventory items for purchase forms: ingredients + ready-made. */
export const inventoryItemOptions = (products: any[]) => [
  ...products.filter(isIngredient).map((p: any) => ({
    id: p.id, name: p.name, unit: p.unit || 'kg', itemKind: 'ingredient' as const,
    stock: Number(p.stockQuantity) || 0, wac: Number(p.costPrice) || 0,
  })),
  ...products.filter(isReadyMadeDish).map((p: any) => {
    const s = purchasedStock(p);
    return {
      id: p.id, name: p.name, unit: p.unit || 'piece', itemKind: 'readyMade' as const,
      stock: s.qty, wac: s.wac,
    };
  }),
].sort((a, b) => a.name.localeCompare(b.name));

/**
 * Edit an inventory purchase BILL (vendor/dates/lines) even when partially
 * paid: old lines' stock is reversed, new lines applied at WAC, payments and
 * payable history are preserved. New total cannot go below amount paid.
 * Blocked (nothing changed) when old stock was already consumed.
 */
export const adjustInventoryBill = async (params: {
  shopId: string;
  actor: ActorMeta;
  expense: ExpenseRow;
  vendor: string;
  description?: string;
  date: string;
  dueDate?: string;
  lines: PurchaseInputLine[];
  categoryLines?: CategoryLine[];
  billNo?: string;
  terms?: string;
}): Promise<{ total: number }> => {
  const { shopId, actor, expense } = params;
  const billData = parseBillData(expense.description);
  if (!billData || billData.kind !== 'inventory') {
    throw new Error('This is not an inventory purchase bill.');
  }
  const oldLines = billData.purchaseLines || [];
  const paid = billData.payments.reduce((a, p) => a + (Number(p.amount) || 0), 0);

  // Merge + validate new lines first, before touching stock.
  const merged = mergeInputLines(params.lines);
  const categoryLines = cleanCategoryLines(params.categoryLines);
  if (merged.size === 0 && categoryLines.length === 0) {
    throw new Error('Add at least one category or inventory item line.');
  }
  const newTotalRaw = [...merged.values()].reduce((a, l) => a + l.amount, 0)
    + categoryLinesTotal(categoryLines);
  if (!(newTotalRaw > 0) || Math.abs(newTotalRaw - Math.round(newTotalRaw)) > 0.01) {
    throw new Error(`Purchase total must be whole rupees above 0 (currently Rs ${newTotalRaw}).`);
  }
  const newTotal = Math.round(newTotalRaw);
  if (newTotal < paid) {
    throw new Error(
      `Bill total Rs ${newTotal.toLocaleString()} cannot be less than the amount already paid `
      + `(Rs ${paid.toLocaleString()}). Delete or edit a payment first.`);
  }

  const sameLines = oldLines.length === merged.size && oldLines.every(l => {
    const m = merged.get(l.productId);
    return m && Math.abs(m.qty - l.qty) < 0.0001
      && Math.abs(m.amount - l.qty * l.rate) < 0.01;
  });

  const dateIso = new Date(`${params.date}T00:00:00`).toISOString();
  const vendor = params.vendor.trim() || billData.vendor;
  const description = params.description?.trim() || billData.description;

  if (!sameLines) {
    const ids = [...new Set([...oldLines.map(l => l.productId), ...merged.keys()])];
    const products = await readProducts(ids);
    // Plan reversals first; abort before any write if stock was consumed.
    const reversals: Array<{ line: InventoryPurchaseLine; newQty: number; newWac: number }> = [];
    for (const line of oldLines) {
      const product = products.get(line.productId);
      if (!product) throw new Error(`${line.name} no longer exists; cannot edit this purchase.`);
      const base = baseStock(product);
      const reversed = reversePurchase(base.qty, base.wac, line);
      if (!reversed.ok) throw new Error(reversed.reason);
      reversals.push({ line, newQty: reversed.newQty, newWac: reversed.newWac });
    }
    for (const r of reversals) {
      const { data: updated, error } = await supabase.from('products')
        .update({ stockQuantity: r.newQty, costPrice: r.newWac, updatedAt: new Date().toISOString() })
        .eq('id', r.line.productId).select('*').single();
      if (error) throw new Error(error.message);
      await db.products.put(updated as any);
      products.set(r.line.productId, updated);
      await writeLog(shopId, actor, {
        productId: r.line.productId, productName: r.line.name,
        action: 'deduction', type: 'deduction',
        change: -r.line.qty, quantityChange: -r.line.qty, newStock: r.newQty,
        reason: 'Inventory purchase bill edited (old lines reversed)',
        notes: `Reversed ${r.line.qty} ${r.line.unit} @ Rs ${r.line.rate} before applying edited lines.`,
      });
    }
    // Apply new lines on the reversed base.
    const newLines: InventoryPurchaseLine[] = [];
    for (const [productId, agg] of merged) {
      const product = products.get(productId);
      if (!product || product.shopId !== shopId) {
        throw new Error('An inventory item could not be found. Refresh and try again.');
      }
      const rate = agg.amount / agg.qty;
      const base = baseStock(product);
      const applied = applyPurchase(base.qty, base.wac, agg.qty, rate);
      newLines.push({
        productId, name: product.name,
        ...(agg.description ? { description: agg.description } : {}),
        itemKind: base.readyMade ? 'readyMade' : 'ingredient',
        unit: product.unit || (base.readyMade ? 'piece' : 'kg'),
        qty: agg.qty, rate: Math.round(rate * 100) / 100, amount: applied.amount,
        prevQty: base.qty, prevWac: base.wac, newQty: applied.newQty, newWac: applied.newWac,
      });
    }
    for (const line of newLines) {
      const product = products.get(line.productId);
      const patch: Record<string, unknown> = {
        stockQuantity: line.newQty, costPrice: line.newWac,
        updatedAt: new Date().toISOString(),
      };
      if (line.itemKind === 'readyMade') {
        const recipe = parseRecipe(product.brand);
        patch.brand = serializeRecipe({ ...recipe, mode: 'purchased', stockInitialized: true });
      }
      const { data: updated, error } = await supabase.from('products')
        .update(patch).eq('id', line.productId).select('*').single();
      if (error) throw new Error(error.message);
      await db.products.put(updated as any);
      await writeLog(shopId, actor, {
        productId: line.productId, productName: line.name,
        action: 'purchase', type: 'purchase',
        change: line.qty, quantityChange: line.qty, newStock: line.newQty,
        reason: 'Inventory purchase bill edited (new lines applied)',
        notes: `Edited purchase: ${line.qty} ${line.unit} @ Rs ${line.rate} from ${vendor}. WAC Rs ${line.prevWac} -> Rs ${line.newWac}.`,
      });
    }
    const updatedData = {
      ...billData, vendor, description,
      dueDate: params.dueDate || billData.dueDate,
      ...(newLines.length
        ? { kind: 'inventory' as const, purchaseLines: newLines }
        : { kind: undefined, purchaseLines: undefined }),
      ...(categoryLines.length ? { categoryLines } : { categoryLines: undefined }),
      billNo: params.billNo ?? billData.billNo,
      terms: params.terms ?? billData.terms,
    };
    const now = new Date().toISOString();
    const { error } = await supabase.from('expenses')
      .update({
        amount: newTotal, expenseDate: dateIso,
        category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
        description: serializeBill(updatedData), updatedAt: now,
      })
      .eq('id', expense.id);
    if (error) throw new Error(error.message);
    const local = await db.expenses.get(expense.id);
    if (local) {
      await db.expenses.put({
        ...local, amount: newTotal, expenseDate: dateIso,
        category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
        description: serializeBill(updatedData), updatedAt: now,
      });
    }
    return { total: newTotal };
  }

  // Item lines unchanged (qty/rate): metadata / category-lines edit (total
  // may move). Line descriptions can still change without touching stock.
  const updatedData = {
    ...billData, vendor, description,
    purchaseLines: oldLines.map(l => {
      const desc = merged.get(l.productId)?.description || '';
      const { description: _old, ...rest } = l;
      return desc ? { ...rest, description: desc } : rest;
    }),
    dueDate: params.dueDate || billData.dueDate,
    ...(categoryLines.length ? { categoryLines } : { categoryLines: undefined }),
    billNo: params.billNo ?? billData.billNo,
    terms: params.terms ?? billData.terms,
  };
  const now = new Date().toISOString();
  const { error } = await supabase.from('expenses')
    .update({
      amount: newTotal, expenseDate: dateIso,
      category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
      description: serializeBill(updatedData), updatedAt: now,
    })
    .eq('id', expense.id);
  if (error) throw new Error(error.message);
  const local = await db.expenses.get(expense.id);
  if (local) {
    await db.expenses.put({
      ...local, amount: newTotal, expenseDate: dateIso,
      category: categoryLines[0]?.category || INVENTORY_PURCHASE_CATEGORY,
      description: serializeBill(updatedData), updatedAt: now,
    });
  }
  return { total: newTotal };
};

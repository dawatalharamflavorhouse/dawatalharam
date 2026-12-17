// Create an inventory item (ingredient or ready-made) with its own COA
// ledger account — same flow as Chart of Accounts / Inventory Items
// "New Item", extracted so the Bill/Expense form can create an item inline
// ("+ New inventory item") and purchase it in the same transaction.
// Idempotent by name: an existing item is reused and linked, never duplicated.

import { supabase } from './supabase';
import { db } from './db';
import {
  DEFAULT_COGS_ACCOUNT, DEFAULT_INVENTORY_ACCOUNT, itemAccountId,
  type CoaAccount,
} from './coa';
import { isCoaConfigProduct, loadCoa, saveCoa } from './coaStore';
import { readyMadeProducts } from './accounting';
import {
  INGREDIENT_CATEGORY, READY_MADE_CATEGORY, isIngredient, serializeRecipe,
} from './recipes';

export interface CreatedInventoryItem {
  id: string;
  name: string;
  unit: string;
  kind: 'ingredient' | 'readyMade';
  existed: boolean;
}

export const createInventoryItem = async (params: {
  shopId: string;
  name: string;
  kind: 'ingredient' | 'readyMade';
  unit: string;
  /** Expense categories for COA seed mapping (existing rows). */
  categories?: string[];
}): Promise<CreatedInventoryItem> => {
  const { shopId } = params;
  const name = params.name.trim();
  if (!name) throw new Error('Item name is required.');
  const unit = params.unit.trim() || (params.kind === 'readyMade' ? 'piece' : 'kg');

  const { data: products, error: readError } = await supabase
    .from('products').select('*').eq('shopId', shopId);
  if (readError) throw new Error(readError.message);
  const all = (products || []).filter((p: any) => !isCoaConfigProduct(p));
  const existing = all.find((p: any) =>
    (p.name || '').toLowerCase() === name.toLowerCase()
    && (isIngredient(p) || readyMadeProducts([p]).length > 0));
  if (!existing && all.some((p: any) => (p.name || '').toLowerCase() === name.toLowerCase())) {
    throw new Error(`"${name}" already exists as a menu dish.`);
  }

  const productId = existing?.id || crypto.randomUUID();
  if (!existing) {
    const product = {
      id: productId, name, shopId,
      category: params.kind === 'ingredient' ? INGREDIENT_CATEGORY : READY_MADE_CATEGORY,
      unit, stockQuantity: 0, costPrice: 0,
      sellingPrice: 0, minStockLevel: 0,
      brand: params.kind === 'readyMade'
        ? serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true })
        : null,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    const { error } = await supabase.from('products').insert(product);
    if (error) throw new Error(error.message);
    await db.products.put(product as any);
  }

  // Own ledger account (Inventory - <name>) + COGS link in the COA document.
  const { coa, rowId } = await loadCoa(shopId, params.categories || []);
  const ownAccount: CoaAccount = {
    id: itemAccountId(productId), name: `Inventory - ${existing?.name || name}`,
    type: 'Inventory', detailType: 'Inventory',
    parentId: DEFAULT_INVENTORY_ACCOUNT[params.kind], active: true,
  };
  let nextCoa = coa;
  if (!nextCoa.accounts.some(a => a.id === ownAccount.id)) {
    nextCoa = { ...nextCoa, accounts: [...nextCoa.accounts, ownAccount] };
  }
  nextCoa = {
    ...nextCoa,
    itemLinks: {
      ...nextCoa.itemLinks,
      [productId]: {
        inventoryAccountId: ownAccount.id,
        cogsAccountId: nextCoa.itemLinks[productId]?.cogsAccountId || DEFAULT_COGS_ACCOUNT,
      },
    },
  };
  await saveCoa(shopId, rowId, nextCoa);

  return {
    id: productId,
    name: existing?.name || name,
    unit: existing?.unit || unit,
    kind: params.kind,
    existed: !!existing,
  };
};

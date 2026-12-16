// Chart of Accounts persistence.
//
// Storage: a hidden config row in the `products` table
// (category '__System Config__', name '__COA_CONFIG__', COA JSON in `brand`
// with a 'coa:v1:' prefix, deterministic id per shop). The products RLS
// policy grants shop members access ("Shop access products"), so the shop
// user can actually write it and it syncs across devices like every other
// product row. The previous storage, `daily_summaries`, is owner-only RLS
// ("shopId" = auth.uid()) and rejected saves from the shop login with
// "new row violates row-level security policy" — it is now read only as a
// migration fallback if a row somehow exists there.
// The config row is invisible: billing uses the menu catalogue, Recipes /
// Reports / COA item lists filter by Ingredient / ready-made category.
// Future migration: supabase/migrations/20261217010000_chart_of_accounts.sql

import { mergeCoa, type CoaDocument } from './coa';

export const COA_CONFIG_CATEGORY = '__System Config__';
export const COA_CONFIG_NAME = '__COA_CONFIG__';
const BRAND_PREFIX = 'coa:v1:';

export const coaConfigId = (shopId: string): string => `coa-config-${shopId}`;

export const isCoaConfigProduct = (p: any): boolean =>
  p?.category === COA_CONFIG_CATEGORY || p?.name === COA_CONFIG_NAME;

export interface CoaLoadResult {
  coa: CoaDocument;
  /** Config product row id when a stored document exists. */
  rowId: string | null;
  /** False when storage could not be read (seeded COA shown read-only). */
  storageOk: boolean;
}

type Client = {
  from: (table: string) => any;
};

const parseStored = (brand: unknown): Partial<CoaDocument> | null => {
  if (typeof brand !== 'string' || !brand.startsWith(BRAND_PREFIX)) return null;
  try {
    return JSON.parse(brand.slice(BRAND_PREFIX.length));
  } catch {
    return null;
  }
};

export const createCoaStore = (client: Client) => ({
  loadCoa: async (
    shopId: string, existingExpenseCategories: string[] = [],
  ): Promise<CoaLoadResult> => {
    try {
      const { data, error } = await client
        .from('products')
        .select('id, brand')
        .eq('shopId', shopId)
        .eq('category', COA_CONFIG_CATEGORY);
      if (error) throw error;
      const row = (data || []).find((r: any) => parseStored(r?.brand));
      if (row) {
        return {
          coa: mergeCoa(parseStored(row.brand), existingExpenseCategories),
          rowId: row.id,
          storageOk: true,
        };
      }
      // Migration fallback: a COA document stored in daily_summaries by an
      // earlier version (owner-only table; read may legitimately fail).
      try {
        const legacy = await client
          .from('daily_summaries')
          .select('id, data')
          .eq('shopId', shopId);
        const legacyRow = (legacy?.data || [])
          .find((r: any) => r?.data?.kind === 'chart_of_accounts');
        if (legacyRow) {
          return {
            coa: mergeCoa(legacyRow.data, existingExpenseCategories),
            rowId: null, // next save migrates it into products
            storageOk: true,
          };
        }
      } catch { /* no legacy document */ }
      return { coa: mergeCoa(null, existingExpenseCategories), rowId: null, storageOk: true };
    } catch (e) {
      console.warn('[COA] could not load stored chart of accounts, using seed', e);
      return { coa: mergeCoa(null, existingExpenseCategories), rowId: null, storageOk: false };
    }
  },

  saveCoa: async (
    shopId: string, _rowId: string | null, coa: CoaDocument,
  ): Promise<string> => {
    const id = coaConfigId(shopId);
    const { error } = await client.from('products').upsert({
      id,
      shopId,
      name: COA_CONFIG_NAME,
      category: COA_CONFIG_CATEGORY,
      brand: BRAND_PREFIX + JSON.stringify(coa),
      unit: 'config',
      stockQuantity: 0,
      costPrice: 0,
      sellingPrice: 0,
      minStockLevel: 0,
      updatedAt: new Date().toISOString(),
    }, { onConflict: 'id' });
    if (error) throw new Error(`Chart of Accounts could not be saved: ${error.message}`);
    return id;
  },
});


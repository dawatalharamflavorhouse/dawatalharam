// Vendor master persistence: hidden config row in `products`
// (shop-access RLS, member writable, syncs — COA/recurring pattern).
import { supabase } from './supabase';
import { db } from './db';
import { COA_CONFIG_CATEGORY } from './coaStoreCore';
import {
  VENDORS_CONFIG_NAME, adoptVendors, parseVendors, serializeVendors,
  vendorsConfigId, type Vendor,
} from './vendors';

export const loadVendors = async (shopId: string): Promise<Vendor[]> => {
  const { data, error } = await supabase.from('products')
    .select('id, brand').eq('shopId', shopId).eq('name', VENDORS_CONFIG_NAME);
  if (error) throw new Error(`Vendors could not be loaded: ${error.message}`);
  const row = (data || []).find((r: any) =>
    typeof r?.brand === 'string' && r.brand.startsWith('vendors:v1:'));
  return row ? parseVendors(row.brand) : [];
};

export const saveVendors = async (shopId: string, vendors: Vendor[]): Promise<void> => {
  const row = {
    id: vendorsConfigId(shopId), shopId, name: VENDORS_CONFIG_NAME,
    category: COA_CONFIG_CATEGORY, brand: serializeVendors(vendors),
    unit: 'config', stockQuantity: 0, costPrice: 0, sellingPrice: 0,
    minStockLevel: 0, updatedAt: new Date().toISOString(),
  };
  const { error } = await supabase.from('products').upsert(row, { onConflict: 'id' });
  if (error) throw new Error(`Vendors could not be saved: ${error.message}`);
  await db.products.put(row as any);
};

/** Load master, adopt existing free-text vendor names, persist if changed. */
export const loadAndAdoptVendors = async (
  shopId: string, expenses: any[],
): Promise<Vendor[]> => {
  const stored = await loadVendors(shopId);
  const { vendors, added } = adoptVendors(stored, expenses);
  if (added > 0) await saveVendors(shopId, vendors);
  return vendors;
};

/** Ensure a vendor exists in the master (inline "+ New vendor"); returns list. */
export const ensureVendor = async (
  shopId: string, name: string, expenses: any[] = [],
): Promise<Vendor[]> => {
  const trimmed = name.trim();
  const current = await loadAndAdoptVendors(shopId, expenses);
  if (!trimmed || current.some(v => v.name.toLowerCase() === trimmed.toLowerCase())) {
    return current;
  }
  const next = [...current, {
    id: crypto.randomUUID(), name: trimmed, phone: '', email: '', address: '',
    terms: 'Net 30', notes: '', active: true, createdAt: new Date().toISOString(),
  }].sort((a, b) => a.name.localeCompare(b.name));
  await saveVendors(shopId, next);
  return next;
};

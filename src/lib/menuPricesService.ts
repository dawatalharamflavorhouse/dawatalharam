// Menu price overrides persistence: hidden config row in `products`
// (shop-access RLS, member writable, syncs — COA/vendors pattern).
import { supabase } from './supabase';
import { db } from './db';
import { COA_CONFIG_CATEGORY } from './coaStoreCore';
import {
  MENU_PRICES_CONFIG_NAME, menuPricesConfigId, parseMenuPrices,
  serializeMenuPrices, type MenuPriceOverrides,
} from './menuPrices';

export const loadMenuPrices = async (shopId: string): Promise<MenuPriceOverrides> => {
  const { data, error } = await supabase.from('products')
    .select('id, brand').eq('shopId', shopId).eq('name', MENU_PRICES_CONFIG_NAME);
  if (error) throw new Error(`Menu prices could not be loaded: ${error.message}`);
  const row = (data || []).find((r: any) =>
    typeof r?.brand === 'string' && r.brand.startsWith('menuprices:v1:'));
  return row ? parseMenuPrices(row.brand) : {};
};

export const saveMenuPrices = async (
  shopId: string, overrides: MenuPriceOverrides,
): Promise<void> => {
  const row = {
    id: menuPricesConfigId(shopId), shopId, name: MENU_PRICES_CONFIG_NAME,
    category: COA_CONFIG_CATEGORY, brand: serializeMenuPrices(overrides),
    unit: 'config', stockQuantity: 0, costPrice: 0, sellingPrice: 0,
    minStockLevel: 0, updatedAt: new Date().toISOString(),
  };
  const { error } = await supabase.from('products').upsert(row, { onConflict: 'id' });
  if (error) throw new Error(`Menu prices could not be saved: ${error.message}`);
  await db.products.put(row as any);
};

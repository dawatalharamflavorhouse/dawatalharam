// Central selling-price manager (Talha, 2026-12-19): one place to change
// every dish's Half / Full / single selling price customly. Overrides are
// stored in a hidden config row in `products` (shop-access RLS, member
// writable, syncs to every device — COA/vendors pattern), keyed by dish
// name. POS, Staff Food and Recipes margins read prices through
// pricedMenuDishes(); past sales keep their recorded unit prices.

import { MENU_DISHES, type MenuDish } from './menuData';

export const MENU_PRICES_CONFIG_NAME = '__MENU_PRICES_CONFIG__';
const BRAND_PREFIX = 'menuprices:v1:';

export const menuPricesConfigId = (shopId: string): string =>
  `menu-prices-config-${shopId}`;

export interface DishPriceOverride {
  halfPrice?: number;
  fullPrice?: number;
  price?: number;
}

export type MenuPriceOverrides = Record<string, DishPriceOverride>;

const cleanPrice = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : undefined;
};

export const cleanOverrides = (value: unknown): MenuPriceOverrides => {
  const out: MenuPriceOverrides = {};
  if (!value || typeof value !== 'object') return out;
  for (const [name, raw] of Object.entries(value as Record<string, any>)) {
    const halfPrice = cleanPrice(raw?.halfPrice);
    const fullPrice = cleanPrice(raw?.fullPrice);
    const price = cleanPrice(raw?.price);
    if (halfPrice === undefined && fullPrice === undefined && price === undefined) continue;
    out[name] = {
      ...(halfPrice !== undefined ? { halfPrice } : {}),
      ...(fullPrice !== undefined ? { fullPrice } : {}),
      ...(price !== undefined ? { price } : {}),
    };
  }
  return out;
};

export const serializeMenuPrices = (overrides: MenuPriceOverrides): string =>
  BRAND_PREFIX + JSON.stringify({ prices: cleanOverrides(overrides) });

export const parseMenuPrices = (brand: unknown): MenuPriceOverrides => {
  if (typeof brand !== 'string' || !brand.startsWith(BRAND_PREFIX)) return {};
  try {
    return cleanOverrides(JSON.parse(brand.slice(BRAND_PREFIX.length))?.prices);
  } catch {
    return {};
  }
};

/** Overrides from the products list (config row travels with products). */
export const menuPriceOverridesFromProducts = (products: any[]): MenuPriceOverrides => {
  const row = (products || []).find(p => p?.name === MENU_PRICES_CONFIG_NAME);
  return parseMenuPrices(row?.brand);
};

/** Menu catalogue with custom prices applied (defaults = website prices). */
export const pricedMenuDishes = (
  overrides: MenuPriceOverrides,
  dishes: MenuDish[] = MENU_DISHES,
): MenuDish[] => dishes.map(dish => {
  const o = overrides[dish.name];
  if (!o) return dish;
  return {
    ...dish,
    ...(dish.sizeType !== 'piece' && o.halfPrice !== undefined ? { halfPrice: o.halfPrice } : {}),
    ...(dish.sizeType !== 'piece' && o.fullPrice !== undefined ? { fullPrice: o.fullPrice } : {}),
    ...(dish.sizeType === 'piece' && o.price !== undefined ? { price: o.price } : {}),
  };
});

export const pricedDishesFromProducts = (products: any[]): MenuDish[] =>
  pricedMenuDishes(menuPriceOverridesFromProducts(products));

/**
 * Overrides that differ from the catalogue defaults, from edited dish
 * prices. Saving the defaults stores nothing (reset = empty overrides).
 */
export const overridesFromEditedDishes = (edited: MenuDish[]): MenuPriceOverrides => {
  const out: MenuPriceOverrides = {};
  for (const dish of edited) {
    const base = MENU_DISHES.find(d => d.name === dish.name);
    if (!base) continue;
    const o: DishPriceOverride = {};
    if (dish.sizeType !== 'piece') {
      if (cleanPrice(dish.halfPrice) !== undefined && dish.halfPrice !== base.halfPrice) {
        o.halfPrice = cleanPrice(dish.halfPrice);
      }
      if (cleanPrice(dish.fullPrice) !== undefined && dish.fullPrice !== base.fullPrice) {
        o.fullPrice = cleanPrice(dish.fullPrice);
      }
    } else if (cleanPrice(dish.price) !== undefined && dish.price !== base.price) {
      o.price = cleanPrice(dish.price);
    }
    if (Object.keys(o).length) out[dish.name] = o;
  }
  return out;
};

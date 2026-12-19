// Dawat Al-Haram – Flavour House menu catalogue (website prices, verified 2026-12-17).
// Karahi/Handi are sold by weight: Full = 1kg, 2kg = 2 x Full, 3kg = 3 x Full,
// custom kg pro-rata. Rice is Half/Full portions; the rest are single-price pieces.

export type MenuCategory =
  | 'Chicken Karahi'
  | 'Chicken Handi'
  | 'Mutton Karahi'
  | 'Mutton Handi'
  | 'Rice / Pulao'
  | 'Special Dishes'
  | 'Roll Paratha & Shawarma'
  | 'Naan / Roti';

export type DishSizeType = 'kg' | 'portion' | 'piece';

export interface MenuDish {
  name: string;
  category: MenuCategory;
  sizeType: DishSizeType;
  halfPrice?: number;
  fullPrice?: number;
  price?: number;
}

export const MENU_CATEGORIES: MenuCategory[] = [
  'Chicken Karahi',
  'Chicken Handi',
  'Mutton Karahi',
  'Mutton Handi',
  'Rice / Pulao',
  'Special Dishes',
  'Roll Paratha & Shawarma',
  'Naan / Roti',
];

export const MENU_DISHES: MenuDish[] = [
  { name: 'Chicken Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1099, fullPrice: 2099 },
  { name: 'Chicken Makhni Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Chicken White Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Peshawari Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Turkish Smoke Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Dawat Al Haram Special Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Chicken Achari Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Chicken Hara Masala Karahi', category: 'Chicken Karahi', sizeType: 'kg', halfPrice: 1199, fullPrice: 2199 },
  { name: 'Chicken Boneless Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Chicken White Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Chicken Makhni Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1299, fullPrice: 2299 },
  { name: 'Chicken Jalfrezi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Chicken Madrasi Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Chicken Ginger Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Dawat Al Haram Special Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1299, fullPrice: 2299 },
  { name: 'Chicken Achari Handi', category: 'Chicken Handi', sizeType: 'kg', halfPrice: 1249, fullPrice: 2249 },
  { name: 'Mutton Karahi', category: 'Mutton Karahi', sizeType: 'kg', halfPrice: 2299, fullPrice: 4299 },
  { name: 'Mutton Makhni Karahi', category: 'Mutton Karahi', sizeType: 'kg', halfPrice: 2399, fullPrice: 4499 },
  { name: 'Mutton Achari Karahi', category: 'Mutton Karahi', sizeType: 'kg', halfPrice: 2399, fullPrice: 4499 },
  { name: 'Mutton White Karahi', category: 'Mutton Karahi', sizeType: 'kg', halfPrice: 2399, fullPrice: 4499 },
  { name: 'Mutton Boneless Handi', category: 'Mutton Handi', sizeType: 'kg', halfPrice: 2599, fullPrice: 4699 },
  { name: 'Mutton White Handi', category: 'Mutton Handi', sizeType: 'kg', halfPrice: 2599, fullPrice: 4699 },
  { name: 'Mutton Makhni Handi', category: 'Mutton Handi', sizeType: 'kg', halfPrice: 2599, fullPrice: 4699 },
  { name: 'Mutton Madrasi Handi', category: 'Mutton Handi', sizeType: 'kg', halfPrice: 2599, fullPrice: 4699 },
  { name: 'Special Chicken Murgh Pulao', category: 'Rice / Pulao', sizeType: 'portion', halfPrice: 280, fullPrice: 440 },
  { name: 'Special Hyderabadi Biryani', category: 'Rice / Pulao', sizeType: 'portion', halfPrice: 280, fullPrice: 440 },
  { name: 'Uzbek Kabuli Pulao', category: 'Rice / Pulao', sizeType: 'portion', halfPrice: 500, fullPrice: 990 },
  { name: 'Special Beef Bannu Pulao', category: 'Rice / Pulao', sizeType: 'portion', halfPrice: 500, fullPrice: 850 },
  // Special Dishes: Half / Full plates (Talha, 2026-12-19). The old single
  // price is the Full plate; Half seeds at 60% of Full, editable any time
  // in Menu Prices.
  { name: 'Special Shahi Daal', category: 'Special Dishes', sizeType: 'portion', halfPrice: 270, fullPrice: 450 },
  { name: 'Special Chicken Qurma', category: 'Special Dishes', sizeType: 'portion', halfPrice: 180, fullPrice: 300 },
  { name: 'Dawat Al Haram Special Lobia', category: 'Special Dishes', sizeType: 'portion', halfPrice: 168, fullPrice: 280 },
  { name: 'Special Chicken Muggi Pulao', category: 'Special Dishes', sizeType: 'portion', halfPrice: 348, fullPrice: 580 },
  { name: 'Chicken Roll Paratha', category: 'Roll Paratha & Shawarma', sizeType: 'piece', price: 280 },
  { name: 'Cheese Roll Paratha', category: 'Roll Paratha & Shawarma', sizeType: 'piece', price: 350 },
  { name: 'Chicken Shawarma (Sada)', category: 'Roll Paratha & Shawarma', sizeType: 'piece', price: 250 },
  { name: 'Chicken Cheese Shawarma', category: 'Roll Paratha & Shawarma', sizeType: 'piece', price: 280 },
  { name: 'Sada Naan', category: 'Naan / Roti', sizeType: 'piece', price: 30 },
  { name: 'Sada Roti', category: 'Naan / Roti', sizeType: 'piece', price: 30 },
  { name: 'Roghni Naan', category: 'Naan / Roti', sizeType: 'piece', price: 80 },
  { name: 'Tandoori Paratha', category: 'Naan / Roti', sizeType: 'piece', price: 80 },
];

/** Price stored on the DB product row: Full (1kg) price, or the single price. */
export const dishBasePrice = (dish: MenuDish): number =>
  dish.sizeType === 'piece' ? (dish.price ?? 0) : (dish.fullPrice ?? 0);

/** Custom/preset weight price: pro-rata from the Full (1kg) price, whole rupees. */
export const kgPrice = (dish: MenuDish, kg: number): number =>
  Math.round((dish.fullPrice ?? 0) * kg);

export const formatKg = (kg: number): string =>
  `${Number(kg.toFixed(2))}kg`;

export interface DishSizeOption {
  label: string;
  price: number;
}

/** Preset size buttons for a dish (custom kg / qty is handled in the picker). */
export const dishSizeOptions = (dish: MenuDish): DishSizeOption[] => {
  if (dish.sizeType === 'kg') {
    return [
      { label: 'Half', price: dish.halfPrice ?? 0 },
      { label: 'Full', price: dish.fullPrice ?? 0 },
      { label: '2kg', price: kgPrice(dish, 2) },
      { label: '3kg', price: kgPrice(dish, 3) },
    ];
  }
  if (dish.sizeType === 'portion') {
    return [
      { label: 'Half', price: dish.halfPrice ?? 0 },
      { label: 'Full', price: dish.fullPrice ?? 0 },
    ];
  }
  return [{ label: 'Regular', price: dish.price ?? 0 }];
};


import test from 'node:test';
import assert from 'node:assert/strict';
import { MENU_DISHES, dishSizeOptions, kgPrice } from '../menuData';
import {
  menuPriceOverridesFromProducts, overridesFromEditedDishes, parseMenuPrices,
  pricedMenuDishes, serializeMenuPrices,
} from '../menuPrices';
import {
  computeStaffFoodCost, parseStaffFood, serializeStaffFood,
  staffFoodRestoreQty, staffNamesFromExpenses, type StaffFoodData,
} from '../staffFood';
import { expenseCategoryBreakdown, expenseMemo, expensePayee } from '../bills';
import { balanceSheet, profitAndLoss, type AccountingData } from '../accounting';
import { itemLedger } from '../ledger';
import { mergeCoa } from '../coa';
import {
  normalizeDishRecipe, parseRecipe, serializeRecipe,
} from '../recipes';

const dish = (name: string) => MENU_DISHES.find(d => d.name === name)!;

// Chicken White Handi Half recipe cost exactly Rs 400:
// chicken 500g @ Rs 700/kg = 350, oil 100ml @ Rs 500/litre = 50.
const handiProduct = {
  id: 'handi', name: 'Chicken White Handi', category: 'Chicken Handi',
  brand: serializeRecipe({
    half: [
      { ingredientId: 'chicken', qty: 0.5, entryQty: 500, entryUnit: 'g' },
      { ingredientId: 'oil', qty: 0.1, entryQty: 100, entryUnit: 'ml' },
    ],
    full: [{ ingredientId: 'chicken', qty: 1, entryQty: 1000, entryUnit: 'g' }],
    regular: [],
  }),
  stockQuantity: 9999, costPrice: 0,
};
const chicken = {
  id: 'chicken', name: 'Chicken', category: 'Ingredient', unit: 'kg',
  stockQuantity: 10, costPrice: 700,
};
const oil = {
  id: 'oil', name: 'Cooking Oil', category: 'Ingredient', unit: 'litre',
  stockQuantity: 5, costPrice: 500,
};

const staffExpense = (over: Partial<StaffFoodData> = {}) => {
  const cost = computeStaffFoodCost({
    dish: dish('Chicken White Handi'), dishProduct: handiProduct,
    ingredientById: new Map([[chicken.id, chicken], [oil.id, oil]]),
    sizeKind: 'half', quantity: 1,
  });
  const data: StaffFoodData = {
    staffName: 'Ali', dishName: 'Chicken White Handi', category: 'Chicken Handi',
    sizeLabel: 'Half', sizeKind: 'half', quantity: 1, date: '2026-12-19',
    menuPrice: 1249, consumption: cost.consumption, totalCost: cost.totalCost,
    recipeMissing: cost.recipeMissing, costIncomplete: cost.costIncomplete,
    hasShortfall: cost.hasShortfall, ...over,
  };
  return {
    id: 'staff-1', shopId: 'shop', category: 'Staff Food',
    description: serializeStaffFood(data), amount: data.totalCost,
    expenseDate: '2026-12-19T00:00:00.000Z', paidFromAccountId: null,
    data,
  };
};

test('staff meal: Half Handi cost 400, revenue 0, expense 400, BS ties', () => {
  const expense = staffExpense();
  assert.equal(expense.data.totalCost, 400);
  assert.deepEqual(parseStaffFood(expense.description), expense.data);
  assert.deepEqual(expenseCategoryBreakdown(expense), [{
    category: 'Staff Food',
    description: 'Staff Food: Ali — Chicken White Handi (Half)',
    amount: 400,
  }]);
  assert.equal(expensePayee(expense), ''); // staff name is not a vendor
  assert.match(expenseMemo(expense), /Ali/);

  // Inventory after deduction: chicken 9.5kg, oil 4.9 litre.
  const data: AccountingData = {
    sales: [], expenses: [expense], customers: [], accounts: [], financeTxs: [],
    products: [
      { ...chicken, stockQuantity: 9.5 }, { ...oil, stockQuantity: 4.9 }, handiProduct,
    ],
  };
  const pl = profitAndLoss(data, new Date('2026-12-01'), new Date('2026-12-31T23:59:59'));
  assert.equal(pl.totalRevenue, 0);
  assert.equal(pl.salesCount, 0);
  assert.equal(pl.cogs, 0);
  assert.deepEqual(pl.expensesByCategory, [{ category: 'Staff Food', amount: 400 }]);
  assert.equal(pl.netProfit, -400);

  const bs = balanceSheet(data, new Date('2026-12-31T23:59:59'));
  assert.equal(bs.inventory, 9.5 * 700 + 4.9 * 500); // 6650 + 2450 = 9100
  assert.equal(bs.difference, 0);
  // Opening equity absorbs the pre-meal stock (9500) exactly.
  assert.equal(bs.openingBalanceEquity, 9500);
});

test('staff consumption shows in the item ledger as Staff Food credit', () => {
  const expense = staffExpense();
  const data: any = {
    sales: [], expenses: [expense], customers: [], accounts: [], financeTxs: [],
    products: [{ ...chicken, stockQuantity: 9.5 }, oil],
    inventoryLogs: [],
  };
  const ledger = itemLedger(data, { ...chicken, stockQuantity: 9.5 }, 'ingredient');
  const entry = ledger.find(e => e.type === 'Staff Food');
  assert.ok(entry);
  assert.equal(entry.qtyOut, 0.5);
  assert.equal(entry.credit, 350);
  assert.equal(entry.name, 'Ali');
  assert.equal(ledger[ledger.length - 1].runningBalance, 9.5 * 700);
});

test('staff reversal restores qty minus clamped shortfall; names remembered', () => {
  assert.equal(staffFoodRestoreQty({
    ingredientId: 'chicken', name: 'Chicken', unit: 'kg', qty: 0.5,
    unitCost: 700, totalCost: 350, stockInHand: 0.3, shortfall: 0.2,
  }), 0.3);
  const a = staffExpense();
  const b = staffExpense({ staffName: 'Bilal' });
  assert.deepEqual(staffNamesFromExpenses([a, b, a]), ['Ali', 'Bilal']);
});

test('ready-made naan staff meal deducts stock at WAC', () => {
  const naan = {
    id: 'naan', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece',
    stockQuantity: 100, costPrice: 10,
    brand: serializeRecipe({
      half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true,
    }),
  };
  const cost = computeStaffFoodCost({
    dish: dish('Sada Naan'), dishProduct: naan,
    ingredientById: new Map(), sizeKind: 'regular', quantity: 4,
  });
  assert.equal(cost.totalCost, 40);
  assert.equal(cost.consumption[0].qty, 4);
  assert.equal(cost.consumption[0].ingredientId, 'naan');
});

test('Staff Food is a seeded COA expense account', () => {
  const coa = mergeCoa(null, []);
  const account = coa.accounts.find(a => a.name === 'Staff Food');
  assert.ok(account);
  assert.equal(account.type, 'Expense');
});

test('Special Dishes Half/Full plates only; rolls/naan stay single', () => {
  const specials = MENU_DISHES.filter(d => d.category === 'Special Dishes');
  assert.deepEqual(specials.map(d => [d.name, d.halfPrice, d.fullPrice]), [
    ['Special Shahi Daal', 270, 450],
    ['Special Chicken Qurma', 180, 300],
    ['Dawat Al Haram Special Lobia', 168, 280],
    ['Special Chicken Muggi Pulao', 348, 580],
  ]);
  assert.deepEqual(dishSizeOptions(dish('Special Shahi Daal')), [
    { label: 'Half', price: 270 }, { label: 'Full', price: 450 },
  ]);
  for (const d of MENU_DISHES.filter(x =>
    x.category === 'Roll Paratha & Shawarma' || x.category === 'Naan / Roti')) {
    assert.equal(d.sizeType, 'piece', d.name);
    assert.equal(dishSizeOptions(d).length, 1, d.name);
  }
});

test('old single recipe for a Special dish reads as Full plate recipe', () => {
  const old = parseRecipe(serializeRecipe({
    half: [], full: [], regular: [{ ingredientId: 'daal', qty: 0.2 }],
  }));
  const normalized = normalizeDishRecipe(old, 'portion');
  assert.deepEqual(normalized.full, [{ ingredientId: 'daal', qty: 0.2 }]);
  assert.deepEqual(normalized.half, []);
  assert.deepEqual(normalized.regular, []);
  // Piece dishes untouched; existing Full recipe wins over regular.
  assert.deepEqual(normalizeDishRecipe(old, 'piece'), old);
  const both = { half: [], full: [{ ingredientId: 'x', qty: 1 }], regular: [{ ingredientId: 'y', qty: 2 }] };
  assert.deepEqual(normalizeDishRecipe(both, 'portion'), both);

  // Half plate costing uses its own recipe once entered.
  const daalProduct = {
    id: 'daal-dish', name: 'Special Shahi Daal', category: 'Special Dishes',
    brand: serializeRecipe({
      half: [{ ingredientId: 'daal', qty: 0.1 }],
      full: [{ ingredientId: 'daal', qty: 0.2 }], regular: [],
    }),
    stockQuantity: 9999, costPrice: 0,
  };
  const daal = {
    id: 'daal', name: 'Daal', category: 'Ingredient', unit: 'kg',
    stockQuantity: 10, costPrice: 300,
  };
  const half = computeStaffFoodCost({
    dish: dish('Special Shahi Daal'), dishProduct: daalProduct,
    ingredientById: new Map([[daal.id, daal]]), sizeKind: 'half', quantity: 1,
  });
  assert.equal(half.totalCost, 30);
});

test('custom menu prices: POS options, 2kg from custom Full, persistence', () => {
  const overrides = {
    'Chicken White Handi': { halfPrice: 1300, fullPrice: 2400 },
    'Sada Naan': { price: 40 },
    'Special Shahi Daal': { halfPrice: 250 },
  };
  const priced = pricedMenuDishes(overrides);
  const handi = priced.find(d => d.name === 'Chicken White Handi')!;
  assert.deepEqual(dishSizeOptions(handi), [
    { label: 'Half', price: 1300 }, { label: 'Full', price: 2400 },
    { label: '2kg', price: 4800 }, { label: '3kg', price: 7200 },
  ]);
  assert.equal(kgPrice(handi, 1.5), 3600); // custom kg pro-rata custom Full
  assert.equal(priced.find(d => d.name === 'Sada Naan')!.price, 40);
  const daal = priced.find(d => d.name === 'Special Shahi Daal')!;
  assert.equal(daal.halfPrice, 250);
  assert.equal(daal.fullPrice, 450); // untouched field keeps default

  // Serialize/parse round-trip + config row in products list.
  assert.deepEqual(parseMenuPrices(serializeMenuPrices(overrides)), overrides);
  assert.deepEqual(menuPriceOverridesFromProducts([
    { name: '__MENU_PRICES_CONFIG__', brand: serializeMenuPrices(overrides) },
    { name: 'Chicken', brand: null },
  ]), overrides);
  assert.deepEqual(parseMenuPrices('garbage'), {});
  assert.deepEqual(menuPriceOverridesFromProducts([]), {});

  // Edited dishes -> only differences stored; reset (defaults) stores none.
  assert.deepEqual(overridesFromEditedDishes(priced), overrides);
  assert.deepEqual(overridesFromEditedDishes(MENU_DISHES), {});
});

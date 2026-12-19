// Recipe-based inventory costing for Dawat Al-Haram – Flavour House.
//
// Storage (interim, until dedicated recipes/recipe_items tables can be
// migrated): a dish's recipe is JSON in the dish product row's unused `brand`
// field, prefixed `recipe:v1:`. The products table already syncs to every
// device, so recipes travel with the dish. Ingredients are product rows with
// category 'Ingredient': stockQuantity = qty in hand (decimals allowed),
// costPrice = weighted average cost per unit, unit = kg/litre/gram/piece/ml.
//
// Recipe sizing (Talha, 2026-12-17): Half and Full have SEPARATE standard
// quantities. 2kg = Full x2, 3kg = Full x3, 1.5kg = Full + Half,
// 2.5kg = 2xFull + Half, other custom decimals pro-rata on the Full recipe.

export const INGREDIENT_CATEGORY = 'Ingredient';
/** Ready-made items created via Chart of Accounts (not menu dishes). */
export const READY_MADE_CATEGORY = 'Ready-made Product';
export const RECIPE_BRAND_PREFIX = 'recipe:v1:';

export type RecipeSizeKind = 'half' | 'full' | 'kg' | 'regular';
export type RecipeTab = 'half' | 'full' | 'regular';

/** Unit a recipe quantity was entered in (Talha: recipes are in grams). */
export type RecipeEntryUnit = 'g' | 'kg' | 'ml' | 'litre' | 'piece';

export interface RecipeLine {
  ingredientId: string;
  /** Standard quantity in the ingredient's BASE unit (its stock unit,
   *  e.g. kg). COGS and stock deduction always use this, unchanged. */
  qty: number;
  /** Quantity as entered in the recipe editor, e.g. 250 with entryUnit 'g'
   *  for a kg-base ingredient (qty = 0.25). Display/edit prefill only.
   *  Absent on recipes saved before the grams option existed. */
  entryQty?: number;
  entryUnit?: RecipeEntryUnit;
}

export type DishMode = 'cooked' | 'purchased';

export interface DishRecipe {
  half: RecipeLine[];
  full: RecipeLine[];
  regular: RecipeLine[];
  /** 'cooked' = recipe costing; 'purchased' = ready-made bought-in product
   *  (e.g. naan from a shop: buy Rs.10, sell Rs.30, COGS = WAC per piece).
   *  Undefined = default by category (Naan / Roti purchased, rest cooked). */
  mode?: DishMode;
  /** Purchased mode: opening stock/purchase has been recorded, so the dish
   *  row's stockQuantity/costPrice are real. Before that, the seeded 9999
   *  placeholder stock is ignored (effective stock 0). */
  stockInitialized?: boolean;
}

export interface IngredientLike {
  id: string;
  name?: string | null;
  category?: string | null;
  unit?: string | null;
  stockQuantity?: number | null;
  /** Weighted average cost per unit. */
  costPrice?: number | null;
}

export interface ConsumptionLine {
  ingredientId: string;
  name: string;
  unit: string;
  qty: number;
  unitCost: number;
  totalCost: number;
  stockInHand: number;
  /** Qty needed beyond stock in hand (stock clamps at 0; sale still completes). */
  shortfall: number;
}

export const emptyRecipe = (): DishRecipe => ({ half: [], full: [], regular: [] });

/** Default mode when none was explicitly saved: naan/roti are bought in. */
export const defaultDishMode = (category: string | null | undefined): DishMode =>
  category === 'Naan / Roti' ? 'purchased' : 'cooked';

export const dishModeOf = (
  category: string | null | undefined,
  brand: unknown,
): DishMode => parseRecipe(brand).mode ?? defaultDishMode(category);

/**
 * Effective stock/WAC for a purchased (ready-made) dish. Until opening
 * stock or a purchase is recorded, the menu-load placeholder (9999) must
 * not pollute inventory or COGS, so effective stock is 0.
 */
export const purchasedStock = (
  product: IngredientLike & { brand?: unknown } | null | undefined,
): { qty: number; wac: number; initialized: boolean } => {
  const initialized = parseRecipe(product?.brand).stockInitialized === true;
  if (!initialized) return { qty: 0, wac: Number(product?.costPrice) || 0, initialized };
  return {
    qty: Math.max(0, Number(product?.stockQuantity) || 0),
    wac: Number(product?.costPrice) || 0,
    initialized,
  };
};

/** Inventory value of a purchased dish (0 until stock is initialized). */
export const purchasedValue = (
  product: IngredientLike & { brand?: unknown } | null | undefined,
): number => {
  const s = purchasedStock(product);
  return roundMoney(s.qty * s.wac);
};

// ---------------------------------------------------------------------------
// Recipe entry units (grams). Ingredients are stocked/purchased in a base
// unit (kg, litre, gram, ml, piece) and WAC is per base unit, but recipes
// are written in grams/ml. The editor therefore offers g/kg for weight
// ingredients and ml/litre for volume, defaulting to g/ml, and converts to
// the base qty stored on the line. Piece (and any other) units stay as-is.

type UnitFamily = 'weight' | 'volume' | 'other';

const normalizeUnit = (unit: string | null | undefined): string =>
  (unit || '').trim().toLowerCase();

const unitFamily = (baseUnit: string | null | undefined): UnitFamily => {
  const u = normalizeUnit(baseUnit);
  if (['kg', 'g', 'gram', 'grams'].includes(u)) return 'weight';
  if (['litre', 'liter', 'l', 'ml'].includes(u)) return 'volume';
  return 'other';
};

/** Entry units offered for an ingredient stocked in `baseUnit`. */
export const recipeEntryUnits = (baseUnit: string | null | undefined): RecipeEntryUnit[] => {
  const family = unitFamily(baseUnit);
  if (family === 'weight') return ['g', 'kg'];
  if (family === 'volume') return ['ml', 'litre'];
  return ['piece'];
};

/** Default editor unit: grams for weight, ml for volume (Talha's recipes). */
export const defaultRecipeEntryUnit = (baseUnit: string | null | undefined): RecipeEntryUnit =>
  recipeEntryUnits(baseUnit)[0];

/** How many base units one entry unit is: 1g = 0.001kg, 1kg = 1000g, etc. */
const entryToBaseFactor = (entryUnit: RecipeEntryUnit, baseUnit: string | null | undefined): number => {
  const base = normalizeUnit(baseUnit);
  if (entryUnit === 'g' && base === 'kg') return 0.001;
  if (entryUnit === 'kg' && ['g', 'gram', 'grams'].includes(base)) return 1000;
  if (entryUnit === 'ml' && ['litre', 'liter', 'l'].includes(base)) return 0.001;
  if (entryUnit === 'litre' && base === 'ml') return 1000;
  return 1;
};

/** Entered qty (e.g. 250g) -> stored base qty (0.25kg). */
export const recipeBaseQty = (
  entryQty: number,
  entryUnit: RecipeEntryUnit,
  baseUnit: string | null | undefined,
): number => round6((Number(entryQty) || 0) * entryToBaseFactor(entryUnit, baseUnit));

/** Stored base qty (0.25kg) -> qty shown in an entry unit (250g). */
export const recipeEntryQty = (
  baseQty: number,
  entryUnit: RecipeEntryUnit,
  baseUnit: string | null | undefined,
): number => round6((Number(baseQty) || 0) / entryToBaseFactor(entryUnit, baseUnit));

/** Build a line from editor entry, keeping base qty + entered qty/unit. */
export const makeRecipeLine = (
  ingredientId: string,
  entryQty: number,
  entryUnit: RecipeEntryUnit,
  baseUnit: string | null | undefined,
): RecipeLine => ({
  ingredientId,
  qty: recipeBaseQty(entryQty, entryUnit, baseUnit),
  entryQty: round6(Number(entryQty) || 0),
  entryUnit,
});

/**
 * Qty + unit to show for a line: the entered values when saved, otherwise
 * the base qty converted into the default entry unit, so an old recipe
 * saved as 0.25kg opens showing 250g.
 */
export const recipeLineDisplay = (
  line: RecipeLine,
  baseUnit: string | null | undefined,
): { qty: number; unit: RecipeEntryUnit } => {
  const units = recipeEntryUnits(baseUnit);
  if (line.entryUnit && units.includes(line.entryUnit)
    && Number.isFinite(Number(line.entryQty)) && Number(line.entryQty) > 0) {
    return { qty: round6(Number(line.entryQty)), unit: line.entryUnit };
  }
  const unit = defaultRecipeEntryUnit(baseUnit);
  return { qty: recipeEntryQty(line.qty, unit, baseUnit), unit };
};

/**
 * Switch a line's entry unit (250g -> 0.25kg). The stored base qty is
 * untouched, so cost and deduction cannot drift on a unit switch.
 */
export const switchRecipeLineUnit = (
  line: RecipeLine,
  newUnit: RecipeEntryUnit,
  baseUnit: string | null | undefined,
): RecipeLine => ({
  ...line,
  entryQty: recipeEntryQty(line.qty, newUnit, baseUnit),
  entryUnit: newUnit,
});

const fmtRecipeQty = (n: number): string => {
  const v = round6(Number(n) || 0);
  return Number.isInteger(v) ? String(v) : String(Math.round(v * 1000) / 1000);
};

/** "250 g" / "100 ml" / "2 piece" for recipe list/detail display. */
export const formatRecipeLineQty = (
  line: RecipeLine,
  baseUnit: string | null | undefined,
): string => {
  const d = recipeLineDisplay(line, baseUnit);
  return `${fmtRecipeQty(d.qty)} ${d.unit}`;
};

const ENTRY_UNITS: RecipeEntryUnit[] = ['g', 'kg', 'ml', 'litre', 'piece'];

const cleanLines = (value: unknown): RecipeLine[] => {
  if (!Array.isArray(value)) return [];
  const out: RecipeLine[] = [];
  for (const row of value) {
    const ingredientId = typeof row?.ingredientId === 'string' ? row.ingredientId : '';
    const qty = Number(row?.qty);
    if (!ingredientId || !Number.isFinite(qty) || qty <= 0) continue;
    const entryQty = Number(row?.entryQty);
    const entryUnit = ENTRY_UNITS.includes(row?.entryUnit) ? row.entryUnit as RecipeEntryUnit : undefined;
    out.push({
      ingredientId,
      qty,
      ...(entryUnit && Number.isFinite(entryQty) && entryQty > 0 ? { entryQty, entryUnit } : {}),
    });
  }
  return out;
};

export const isRecipeBrand = (brand: unknown): boolean =>
  typeof brand === 'string' && brand.startsWith(RECIPE_BRAND_PREFIX);

export const parseRecipe = (brand: unknown): DishRecipe => {
  if (!isRecipeBrand(brand)) return emptyRecipe();
  try {
    const parsed = JSON.parse((brand as string).slice(RECIPE_BRAND_PREFIX.length));
    return {
      half: cleanLines(parsed?.half),
      full: cleanLines(parsed?.full),
      regular: cleanLines(parsed?.regular),
      ...(parsed?.mode === 'purchased' || parsed?.mode === 'cooked' ? { mode: parsed.mode } : {}),
      ...(parsed?.stockInitialized === true ? { stockInitialized: true } : {}),
    };
  } catch {
    return emptyRecipe();
  }
};

export const serializeRecipe = (recipe: DishRecipe): string =>
  RECIPE_BRAND_PREFIX + JSON.stringify({
    half: cleanLines(recipe.half),
    full: cleanLines(recipe.full),
    regular: cleanLines(recipe.regular),
    ...(recipe.mode ? { mode: recipe.mode } : {}),
    ...(recipe.stockInitialized ? { stockInitialized: true } : {}),
  });

/**
 * Special Dishes gained Half/Full plates (Talha, 2026-12-19): a recipe
 * saved when they were single-price ('regular' tab) is the Full plate
 * recipe. For Half/Full dishes with no Full recipe yet, the old regular
 * lines read as Full (Half stays empty to fill separately); saving from
 * the editor then persists them under Full. Piece dishes are untouched.
 */
export const normalizeDishRecipe = (
  recipe: DishRecipe,
  sizeType: 'kg' | 'portion' | 'piece' | undefined,
): DishRecipe => {
  if (sizeType === 'piece' || !sizeType) return recipe;
  if (recipe.full.length === 0 && recipe.regular.length > 0) {
    return { ...recipe, full: recipe.regular, regular: [] };
  }
  return recipe;
};

export const recipeHasLines = (recipe: DishRecipe, tab?: RecipeTab): boolean =>
  tab ? recipe[tab].length > 0
    : recipe.half.length > 0 || recipe.full.length > 0 || recipe.regular.length > 0;

export const isIngredient = (product: IngredientLike | null | undefined): boolean =>
  product?.category === INGREDIENT_CATEGORY;

const round6 = (n: number): number => Math.round(n * 1e6) / 1e6;
export const roundMoney = (n: number): number => Math.round(n * 100) / 100;

/**
 * Weighted average cost after a purchase.
 * newWAC = (qtyInHand x WAC + purchaseQty x rate) / (qtyInHand + purchaseQty).
 * With nothing (or a shortfall) in hand, the purchase rate becomes the WAC.
 */
export const weightedAverageCost = (
  qtyInHand: number,
  currentWac: number,
  purchaseQty: number,
  purchaseRate: number,
): number => {
  const inHand = Number(qtyInHand) || 0;
  const wac = Number(currentWac) || 0;
  const qty = Number(purchaseQty) || 0;
  const rate = Number(purchaseRate) || 0;
  if (qty <= 0) return roundMoney(wac);
  if (inHand <= 0) return roundMoney(rate);
  return roundMoney(((inHand * wac) + (qty * rate)) / (inHand + qty));
};

/** Inventory (balance-sheet) value of one ingredient: qty in hand x WAC. */
export const ingredientValue = (ingredient: IngredientLike): number =>
  roundMoney(Math.max(0, Number(ingredient.stockQuantity) || 0) * (Number(ingredient.costPrice) || 0));

export interface ScaledRecipe {
  /** ingredientId -> standard qty for ONE count of the chosen size. */
  quantities: Map<string, number>;
  /** True when a needed Half/Full recipe is missing (fallback was used). */
  incomplete: boolean;
}

const addScaled = (map: Map<string, number>, lines: RecipeLine[], factor: number) => {
  for (const line of lines) {
    map.set(line.ingredientId, round6((map.get(line.ingredientId) || 0) + line.qty * factor));
  }
};

/**
 * Standard ingredient quantities for one count of a size.
 * Half/Full use their own separate recipes; kg sizes multiply the Full
 * recipe, with a .5 fraction using the Half recipe (1.5kg = Full + Half).
 * A missing Half recipe falls back to 0.5 x Full (flagged incomplete), and a
 * missing Full recipe falls back to 2 x Half, so costing never silently
 * drops to zero just because one tab is still empty.
 */
export const scaledRecipeQuantities = (
  recipe: DishRecipe,
  sizeKind: RecipeSizeKind,
  kgAmount?: number,
): ScaledRecipe => {
  const quantities = new Map<string, number>();
  let incomplete = false;

  const addHalf = (factor: number) => {
    if (recipe.half.length > 0) addScaled(quantities, recipe.half, factor);
    else if (recipe.full.length > 0) { incomplete = true; addScaled(quantities, recipe.full, factor * 0.5); }
    else incomplete = true;
  };
  const addFull = (factor: number) => {
    if (recipe.full.length > 0) addScaled(quantities, recipe.full, factor);
    else if (recipe.half.length > 0) { incomplete = true; addScaled(quantities, recipe.half, factor * 2); }
    else incomplete = true;
  };

  if (sizeKind === 'half') addHalf(1);
  else if (sizeKind === 'full') addFull(1);
  else if (sizeKind === 'regular') {
    if (recipe.regular.length > 0) addScaled(quantities, recipe.regular, 1);
    else incomplete = true;
  } else {
    const kg = Number(kgAmount) || 0;
    if (kg <= 0) incomplete = true;
    else {
      const whole = Math.floor(kg);
      const frac = round6(kg - whole);
      if (whole > 0) addFull(whole);
      if (Math.abs(frac - 0.5) < 1e-9) addHalf(1);
      else if (frac > 0) addFull(frac);
    }
  }
  return { quantities, incomplete };
};

/** Live cost of one recipe tab at current ingredient WACs. */
export const recipeTabCost = (
  lines: RecipeLine[],
  ingredientById: Map<string, IngredientLike>,
): { cost: number; missingIngredient: boolean; zeroCost: boolean } => {
  let cost = 0;
  let missingIngredient = false;
  let zeroCost = false;
  for (const line of lines) {
    const ingredient = ingredientById.get(line.ingredientId);
    if (!ingredient) { missingIngredient = true; continue; }
    const unitCost = Number(ingredient.costPrice) || 0;
    if (unitCost <= 0) zeroCost = true;
    cost += line.qty * unitCost;
  }
  return { cost: roundMoney(cost), missingIngredient, zeroCost };
};

export interface SaleConsumption {
  consumption: ConsumptionLine[];
  totalCost: number;
  recipeMissing: boolean;
  /** Recipe exists but a tab/ingredient/cost is missing, so COGS is partial. */
  costIncomplete: boolean;
  hasShortfall: boolean;
}

/**
 * Ingredient consumption + COGS for a sold dish line, costed at the
 * ingredients' weighted average cost at sale time (historical snapshot).
 */
export const computeSaleConsumption = (
  recipe: DishRecipe,
  ingredientById: Map<string, IngredientLike>,
  sizeKind: RecipeSizeKind,
  kgAmount: number | undefined,
  count: number,
): SaleConsumption => {
  const recipeMissing = !recipeHasLines(recipe);
  const { quantities, incomplete } = scaledRecipeQuantities(recipe, sizeKind, kgAmount);
  const consumption: ConsumptionLine[] = [];
  let totalCost = 0;
  let costIncomplete = incomplete;
  let hasShortfall = false;

  for (const [ingredientId, perCountQty] of quantities) {
    const qty = round6(perCountQty * (Number(count) || 0));
    if (qty <= 0) continue;
    const ingredient = ingredientById.get(ingredientId);
    if (!ingredient) { costIncomplete = true; continue; }
    const unitCost = Number(ingredient.costPrice) || 0;
    if (unitCost <= 0) costIncomplete = true;
    const stockInHand = Number(ingredient.stockQuantity) || 0;
    const shortfall = round6(Math.max(0, qty - Math.max(0, stockInHand)));
    if (shortfall > 0) hasShortfall = true;
    const lineCost = roundMoney(qty * unitCost);
    totalCost += lineCost;
    consumption.push({
      ingredientId,
      name: ingredient.name || 'Ingredient',
      unit: ingredient.unit || 'piece',
      qty,
      unitCost,
      totalCost: lineCost,
      stockInHand,
      shortfall,
    });
  }

  return {
    consumption,
    totalCost: roundMoney(totalCost),
    recipeMissing,
    costIncomplete: costIncomplete || recipeMissing,
    hasShortfall,
  };
};

/** Fallback for old carts/sales that only carry a size label in the name. */
export const sizeFromLabel = (
  sizeLabel: string | null | undefined,
): { sizeKind: RecipeSizeKind; kgAmount?: number } => {
  const label = (sizeLabel || '').trim().toLowerCase();
  if (label === 'half') return { sizeKind: 'half' };
  if (label === 'full' || label === 'full (1kg)') return { sizeKind: 'full' };
  const kgMatch = label.match(/^(\d+(?:\.\d+)?)\s*kg$/);
  if (kgMatch) {
    const kg = parseFloat(kgMatch[1]);
    if (kg === 1) return { sizeKind: 'full' };
    return { sizeKind: 'kg', kgAmount: kg };
  }
  return { sizeKind: 'regular' };
};

export const COMMON_INGREDIENTS: Array<{ name: string; unit: string }> = [
  { name: 'Chicken', unit: 'kg' },
  { name: 'Mutton', unit: 'kg' },
  { name: 'Beef', unit: 'kg' },
  { name: 'Cooking Oil', unit: 'litre' },
  { name: 'Desi Ghee', unit: 'kg' },
  { name: 'Butter', unit: 'kg' },
  { name: 'Cream', unit: 'litre' },
  { name: 'Yogurt', unit: 'kg' },
  { name: 'Milk', unit: 'litre' },
  { name: 'Cheese', unit: 'kg' },
  { name: 'Tomato', unit: 'kg' },
  { name: 'Onion', unit: 'kg' },
  { name: 'Ginger', unit: 'kg' },
  { name: 'Garlic', unit: 'kg' },
  { name: 'Green Chilli', unit: 'kg' },
  { name: 'Potato', unit: 'kg' },
  { name: 'Lemon', unit: 'kg' },
  { name: 'Coriander', unit: 'kg' },
  { name: 'Mint', unit: 'kg' },
  { name: 'Mixed Spices', unit: 'kg' },
  { name: 'Salt', unit: 'kg' },
  { name: 'Sugar', unit: 'kg' },
  { name: 'Rice', unit: 'kg' },
  { name: 'Flour (Atta)', unit: 'kg' },
  { name: 'Daal', unit: 'kg' },
  { name: 'Lobia', unit: 'kg' },
];

export const INGREDIENT_UNITS = ['kg', 'litre', 'gram', 'ml', 'piece'] as const;

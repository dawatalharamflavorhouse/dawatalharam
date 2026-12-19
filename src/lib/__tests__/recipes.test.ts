import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSaleConsumption,
  defaultRecipeEntryUnit,
  formatRecipeLineQty,
  makeRecipeLine,
  parseRecipe,
  recipeEntryUnits,
  recipeLineDisplay,
  recipeTabCost,
  scaledRecipeQuantities,
  serializeRecipe,
  sizeFromLabel,
  switchRecipeLineUnit,
  weightedAverageCost,
  type DishRecipe,
  type IngredientLike,
} from '../recipes';

// Chicken Handi example: Half and Full recipes are separate standards
// (Half chicken 0.5kg but oil 0.08 litre, not simply half of Full's 0.1).
const recipe: DishRecipe = {
  half: [
    { ingredientId: 'chicken', qty: 0.5 },
    { ingredientId: 'oil', qty: 0.08 },
    { ingredientId: 'cream', qty: 0.06 },
  ],
  full: [
    { ingredientId: 'chicken', qty: 1 },
    { ingredientId: 'oil', qty: 0.1 },
    { ingredientId: 'cream', qty: 0.1 },
  ],
  regular: [{ ingredientId: 'flour', qty: 0.08 }],
};

const ingredients = new Map<string, IngredientLike>([
  ['chicken', { id: 'chicken', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 20, costPrice: 685.71 }],
  ['oil', { id: 'oil', name: 'Cooking Oil', category: 'Ingredient', unit: 'litre', stockQuantity: 10, costPrice: 550 }],
  ['cream', { id: 'cream', name: 'Cream', category: 'Ingredient', unit: 'litre', stockQuantity: 2, costPrice: 800 }],
  ['flour', { id: 'flour', name: 'Flour (Atta)', category: 'Ingredient', unit: 'kg', stockQuantity: 25, costPrice: 120 }],
]);

test('weighted average cost: 20kg @650 + 50kg @700 = 685.71', () => {
  assert.equal(weightedAverageCost(20, 650, 50, 700), 685.71);
  assert.equal(weightedAverageCost(0, 0, 50, 700), 700);
  assert.equal(weightedAverageCost(-5, 650, 50, 700), 700);
});

test('recipe JSON round-trips through the brand field', () => {
  assert.deepEqual(parseRecipe(serializeRecipe(recipe)), recipe);
  assert.deepEqual(parseRecipe('SomeBrand'), { half: [], full: [], regular: [] });
  assert.deepEqual(parseRecipe(null), { half: [], full: [], regular: [] });
});

test('Half and Full use their own separate recipes', () => {
  const half = scaledRecipeQuantities(recipe, 'half').quantities;
  assert.equal(half.get('chicken'), 0.5);
  assert.equal(half.get('oil'), 0.08);
  const full = scaledRecipeQuantities(recipe, 'full').quantities;
  assert.equal(full.get('chicken'), 1);
  assert.equal(full.get('oil'), 0.1);
});

test('2kg = Full x2 and 3kg = Full x3', () => {
  const two = scaledRecipeQuantities(recipe, 'kg', 2).quantities;
  assert.equal(two.get('chicken'), 2);
  assert.equal(two.get('oil'), 0.2);
  const three = scaledRecipeQuantities(recipe, 'kg', 3).quantities;
  assert.equal(three.get('chicken'), 3);
  assert.equal(three.get('cream'), 0.3);
});

test('1.5kg = Full + Half, 2.5kg = 2xFull + Half', () => {
  const oneHalf = scaledRecipeQuantities(recipe, 'kg', 1.5).quantities;
  assert.equal(oneHalf.get('chicken'), 1.5);
  assert.equal(oneHalf.get('oil'), 0.18); // 0.1 Full + 0.08 Half, not 1.5 x 0.1
  const twoHalf = scaledRecipeQuantities(recipe, 'kg', 2.5).quantities;
  assert.equal(twoHalf.get('chicken'), 2.5);
  assert.equal(twoHalf.get('oil'), 0.28);
});

test('other custom decimals are pro-rata on the Full recipe', () => {
  const q = scaledRecipeQuantities(recipe, 'kg', 1.25).quantities;
  assert.equal(q.get('chicken'), 1.25);
  assert.equal(q.get('oil'), 0.125);
});

test('COGS at sale-time WAC, multiplied by count', () => {
  // Full: 1x685.71 + 0.1x550 + 0.1x800 = 820.71; x2 count = 1641.42
  const sale = computeSaleConsumption(recipe, ingredients, 'full', undefined, 2);
  assert.equal(sale.totalCost, 1641.42);
  assert.equal(sale.recipeMissing, false);
  assert.equal(sale.hasShortfall, false);
  const chicken = sale.consumption.find(c => c.ingredientId === 'chicken');
  assert.equal(chicken?.qty, 2);
  assert.equal(chicken?.unitCost, 685.71);
});

test('shortfall is flagged but costing still uses full standard qty', () => {
  const low = new Map(ingredients);
  low.set('cream', { ...ingredients.get('cream')!, stockQuantity: 0.05 });
  const sale = computeSaleConsumption(recipe, low, 'full', undefined, 1);
  assert.equal(sale.hasShortfall, true);
  assert.equal(sale.consumption.find(c => c.ingredientId === 'cream')?.shortfall, 0.05);
  assert.equal(sale.totalCost, 820.71);
});

test('missing recipe costs zero and is flagged', () => {
  const sale = computeSaleConsumption({ half: [], full: [], regular: [] }, ingredients, 'full', undefined, 1);
  assert.equal(sale.totalCost, 0);
  assert.equal(sale.recipeMissing, true);
  assert.equal(sale.costIncomplete, true);
});

test('size label fallback parsing for old carts', () => {
  assert.deepEqual(sizeFromLabel('Half'), { sizeKind: 'half' });
  assert.deepEqual(sizeFromLabel('Full'), { sizeKind: 'full' });
  assert.deepEqual(sizeFromLabel('2kg'), { sizeKind: 'kg', kgAmount: 2 });
  assert.deepEqual(sizeFromLabel('1.5kg'), { sizeKind: 'kg', kgAmount: 1.5 });
  assert.deepEqual(sizeFromLabel('Regular'), { sizeKind: 'regular' });
});

// Recipes in grams (Talha, 2026-12-19): entry unit g/ml by default, stored
// base qty unchanged so WAC costing and stock deduction do not move.
test('grams entry: 250g chicken @ Rs.700/kg = 0.25kg base, cost Rs.175', () => {
  const line = makeRecipeLine('chicken', 250, 'g', 'kg');
  assert.deepEqual(line, { ingredientId: 'chicken', qty: 0.25, entryQty: 250, entryUnit: 'g' });
  const ings = new Map<string, IngredientLike>([
    ['chicken', { id: 'chicken', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 10, costPrice: 700 }],
  ]);
  assert.equal(recipeTabCost([line], ings).cost, 175);
  const sale = computeSaleConsumption(
    { half: [], full: [line], regular: [] }, ings, 'full', undefined, 1);
  assert.equal(sale.consumption[0].qty, 0.25); // deducts 0.25kg stock
  assert.equal(sale.totalCost, 175);
  assert.equal(formatRecipeLineQty(line, 'kg'), '250 g');
});

test('unit switch round-trips display, base qty untouched', () => {
  const grams = makeRecipeLine('chicken', 250, 'g', 'kg');
  const kg = switchRecipeLineUnit(grams, 'kg', 'kg');
  assert.deepEqual(recipeLineDisplay(kg, 'kg'), { qty: 0.25, unit: 'kg' });
  assert.equal(kg.qty, 0.25);
  const back = switchRecipeLineUnit(kg, 'g', 'kg');
  assert.deepEqual(recipeLineDisplay(back, 'kg'), { qty: 250, unit: 'g' });
  assert.equal(back.qty, grams.qty);
  // ml/litre and gram-base ingredients convert the other way too
  assert.equal(makeRecipeLine('oil', 100, 'ml', 'litre').qty, 0.1);
  assert.equal(makeRecipeLine('spice', 0.05, 'kg', 'gram').qty, 50);
  assert.deepEqual(recipeEntryUnits('kg'), ['g', 'kg']);
  assert.deepEqual(recipeEntryUnits('litre'), ['ml', 'litre']);
  assert.deepEqual(recipeEntryUnits('piece'), ['piece']);
  assert.equal(defaultRecipeEntryUnit('kg'), 'g');
  assert.equal(defaultRecipeEntryUnit('litre'), 'ml');
});

test('old recipe without entry unit loads and displays in grams', () => {
  const old = parseRecipe('recipe:v1:' + JSON.stringify({
    half: [{ ingredientId: 'chicken', qty: 0.125 }],
    full: [{ ingredientId: 'chicken', qty: 0.25 }, { ingredientId: 'oil', qty: 0.1 }],
    regular: [],
  }));
  assert.deepEqual(recipeLineDisplay(old.full[0], 'kg'), { qty: 250, unit: 'g' });
  assert.deepEqual(recipeLineDisplay(old.full[1], 'litre'), { qty: 100, unit: 'ml' });
  assert.equal(formatRecipeLineQty(old.half[0], 'kg'), '125 g');
  // entered qty/unit survive a save/load round-trip
  const withGrams: DishRecipe = {
    half: [makeRecipeLine('chicken', 125, 'g', 'kg')],
    full: [makeRecipeLine('chicken', 250, 'g', 'kg')],
    regular: [],
  };
  assert.deepEqual(parseRecipe(serializeRecipe(withGrams)), withGrams);
});

test('Half 125g and Full 250g stay separate; 2kg sale deducts 500g', () => {
  const gramsRecipe: DishRecipe = {
    half: [makeRecipeLine('chicken', 125, 'g', 'kg')],
    full: [makeRecipeLine('chicken', 250, 'g', 'kg')],
    regular: [],
  };
  assert.equal(scaledRecipeQuantities(gramsRecipe, 'half').quantities.get('chicken'), 0.125);
  assert.equal(scaledRecipeQuantities(gramsRecipe, 'full').quantities.get('chicken'), 0.25);
  const ings = new Map<string, IngredientLike>([
    ['chicken', { id: 'chicken', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 10, costPrice: 700 }],
  ]);
  const twoKg = computeSaleConsumption(gramsRecipe, ings, 'kg', 2, 1);
  assert.equal(twoKg.consumption[0].qty, 0.5); // 500g
  assert.equal(twoKg.totalCost, 350);
});

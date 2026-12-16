import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSaleConsumption,
  parseRecipe,
  scaledRecipeQuantities,
  serializeRecipe,
  sizeFromLabel,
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

import test from 'node:test';
import assert from 'node:assert/strict';
import { accountBalances, expenseAccounts, linkForItem, mergeCoa } from '../coa';
import { balanceSheet, profitAndLoss, type AccountingData } from '../accounting';
import { serializeBill } from '../bills';
import { serializeRecipe } from '../recipes';

const start = new Date('2026-12-01T00:00:00');
const end = new Date('2026-12-31T23:59:59');

test('seed COA: standard accounts, existing categories auto-mapped', () => {
  const coa = mergeCoa(null, ['Rent', 'Staff Food', 'Inventory Purchase']);
  const names = coa.accounts.map(a => a.name);
  for (const expected of ['Cash in Hand', 'Bank', 'Accounts Receivable',
    'Inventory - Ingredients', 'Inventory - Ready-made', 'Accounts Payable',
    'Owner Capital', 'Opening Balance Equity', 'Retained Earnings',
    'Sales - Food', 'COGS - Food', 'Rent', 'Utilities', 'Salary', 'Gas',
    'Electricity', 'Packaging', 'Delivery', 'Marketing', 'Repairs', 'Miscellaneous']) {
    assert.ok(names.includes(expected), expected);
  }
  // Unknown historical category gets an Expense account; inventory purchase does not.
  assert.equal(coa.accounts.find(a => a.name === 'Staff Food')?.type, 'Expense');
  assert.ok(!names.includes('Inventory Purchase'));
  assert.ok(expenseAccounts(coa).some(a => a.name === 'Staff Food'));
});

test('new expense account used in a bill appears in P&L and COA balance', () => {
  const coa = mergeCoa({
    kind: 'chart_of_accounts', version: 1,
    accounts: [{ id: 'acc-staff', name: 'Staff Food', type: 'Expense', detailType: 'Meals', active: true }],
    itemLinks: {},
  });
  const data: AccountingData = {
    sales: [], customers: [], products: [], accounts: [], financeTxs: [],
    expenses: [{
      id: 'bill1', shopId: 'shop', category: 'Staff Food', amount: 12000,
      expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: null,
      description: serializeBill({
        vendor: 'Hotel', dueDate: '2026-12-20', description: 'Staff meals', payments: [],
      }),
    }],
  };
  const pl = profitAndLoss(data, start, end);
  assert.equal(pl.totalExpenses, 12000);
  assert.equal(pl.expensesByCategory[0].category, 'Staff Food');
  const balances = accountBalances(data, coa, start, end);
  assert.equal(balances['acc-staff'], 12000);
  assert.equal(balances['accounts-payable'], 12000);
});

// Inventory item created via COA (Chicken, sub-account Inventory - Chicken),
// purchased via bill 50kg @700 unpaid, then a sale consumes 10kg (COGS 7,000):
// inventory account 28,000, AP 35,000, COGS account 7,000, BS ties.
test('inventory item via COA: bill purchase, sale COGS, account balances tie', () => {
  const coa = mergeCoa({
    kind: 'chart_of_accounts', version: 1,
    accounts: [{
      id: 'acc-inv-chicken', name: 'Inventory - Chicken', type: 'Inventory',
      detailType: 'Inventory', parentId: 'inventory-ingredients', active: true,
    }],
    itemLinks: { ing1: { inventoryAccountId: 'acc-inv-chicken', cogsAccountId: 'cogs-food' } },
  });
  assert.equal(linkForItem(coa, 'ing1', 'ingredient').inventoryAccountId, 'acc-inv-chicken');
  assert.equal(linkForItem(coa, 'other', 'readyMade').inventoryAccountId, 'inventory-ready-made');

  const data: AccountingData = {
    sales: [{
      id: 's1', customerId: null, totalAmount: 20000, totalCOGS: 7000,
      paymentMethod: 'cash', saleDate: '2026-12-11T12:00:00.000Z',
      items: [{
        productId: 'dish1', productName: 'Chicken White Handi', category: 'Chicken Handi',
        quantity: 1, unitPrice: 20000, totalPrice: 20000, totalCost: 7000,
        ingredientConsumption: [{
          ingredientId: 'ing1', name: 'Chicken', unit: 'kg', qty: 10,
          unitCost: 700, totalCost: 7000, stockInHand: 50, shortfall: 0,
        }],
      }],
    }],
    expenses: [{
      id: 'bill1', shopId: 'shop', category: 'Inventory Purchase', amount: 35000,
      expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: null,
      description: serializeBill({
        vendor: 'Chicken Supplier', dueDate: '2026-12-20', description: '', payments: [],
        kind: 'inventory',
        purchaseLines: [{
          productId: 'ing1', name: 'Chicken', itemKind: 'ingredient', unit: 'kg',
          qty: 50, rate: 700, amount: 35000, prevQty: 0, prevWac: 0, newQty: 50, newWac: 700,
        }],
      }),
    }],
    customers: [],
    products: [
      { id: 'ing1', name: 'Chicken', category: 'Ingredient', unit: 'kg', stockQuantity: 40, costPrice: 700 },
      {
        id: 'naan', name: 'Sada Naan', category: 'Naan / Roti', unit: 'piece',
        stockQuantity: 100, costPrice: 10,
        brand: serializeRecipe({ half: [], full: [], regular: [], mode: 'purchased', stockInitialized: true }),
      },
    ],
    accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 20000, isArchived: false }],
    financeTxs: [
      { id: 't1', accountId: 'cash', type: 'sale', direction: 'in', amount: 20000, description: 'Sale', occurredAt: '2026-12-11T12:00:00.000Z' },
    ],
  };
  const balances = accountBalances(data, coa, start, end);
  assert.equal(balances['acc-inv-chicken'], 28000);
  assert.equal(balances['inventory-ingredients'], 28000); // parent roll-up
  assert.equal(balances['inventory-ready-made'], 1000);
  assert.equal(balances['inventory'], 29000);
  assert.equal(balances['accounts-payable'], 35000);
  assert.equal(balances['cogs-food'], 7000);
  assert.equal(balances['sales-food'], 20000);
  assert.equal(balances['cash-in-hand'], 20000);
  const bs = balanceSheet(data, end);
  assert.equal(bs.inventory, 29000);
  assert.equal(bs.difference, 0);
  assert.equal(profitAndLoss(data, start, end).netProfit, 13000);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { accountBalances, ensureItemAccounts, itemAccountId, mergeCoa } from '../coa';
import { accountLedger, itemLedger, type LedgerData } from '../ledger';
import { balanceSheet } from '../accounting';
import { serializeBill } from '../bills';
import { serializeInventoryPurchase } from '../inventory';
import { applyPurchase } from '../inventory';

// Rice: buy 100kg @200 via bill, buy 50kg @230 paid expense -> WAC 210,
// ledger debits 20,000 + 11,500, balance 31,500. Sell dish using 2kg rice
// -> credit 420, balance 31,080, qty 148kg. COA/BS/Inventory all 31,080.
test('Inventory - Rice own ledger reconciles to COA, BS and inventory value', () => {
  const first = applyPurchase(0, 0, 100, 200);
  const second = applyPurchase(first.newQty, first.newWac, 50, 230);
  assert.equal(second.newWac, 210);
  assert.equal(second.newQty, 150);

  const rice = {
    id: 'rice1', name: 'Rice', category: 'Ingredient', unit: 'kg',
    stockQuantity: 148, costPrice: 210,
  };
  const data: LedgerData = {
    sales: [{
      id: 's1', totalAmount: 5000, totalCOGS: 420, paymentMethod: 'cash',
      saleDate: '2026-12-12T12:00:00.000Z',
      items: [{
        productName: 'Special Chicken Murgh Pulao — Full', quantity: 1,
        totalPrice: 5000, totalCost: 420,
        ingredientConsumption: [{
          ingredientId: 'rice1', name: 'Rice', unit: 'kg', qty: 2,
          unitCost: 210, totalCost: 420, stockInHand: 150, shortfall: 0,
        }],
      }],
    }],
    expenses: [
      {
        id: 'bill1', shopId: 'shop', category: 'Inventory Purchase', amount: 20000,
        expenseDate: '2026-12-10T00:00:00.000Z', paidFromAccountId: null,
        description: serializeBill({
          vendor: 'Rice Supplier', dueDate: '2026-12-20', description: '', payments: [],
          kind: 'inventory',
          purchaseLines: [{
            productId: 'rice1', name: 'Rice', itemKind: 'ingredient', unit: 'kg',
            qty: 100, rate: 200, amount: 20000, prevQty: 0, prevWac: 0, newQty: 100, newWac: 200,
          }],
        }),
      },
      {
        id: 'exp1', shopId: 'shop', category: 'Inventory Purchase', amount: 11500,
        expenseDate: '2026-12-11T00:00:00.000Z', paidFromAccountId: 'cash',
        description: serializeInventoryPurchase({
          vendor: 'Rice Supplier', description: '',
          lines: [{
            productId: 'rice1', name: 'Rice', itemKind: 'ingredient', unit: 'kg',
            qty: 50, rate: 230, amount: 11500, prevQty: 100, prevWac: 200, newQty: 150, newWac: 210,
          }],
        }),
      },
    ],
    customers: [], products: [rice],
    accounts: [{ id: 'cash', name: 'Shop Cash', type: 'shopCash', balance: 0, isArchived: false }],
    financeTxs: [], inventoryLogs: [],
  };

  const { coa, changed } = ensureItemAccounts(mergeCoa(null), [
    { id: 'rice1', name: 'Rice', kind: 'ingredient' },
  ]);
  assert.equal(changed, true);
  const riceAccount = coa.accounts.find(a => a.id === itemAccountId('rice1'));
  assert.equal(riceAccount?.name, 'Inventory - Rice');
  assert.equal(riceAccount?.parentId, 'inventory-ingredients');
  // Idempotent second run.
  assert.equal(ensureItemAccounts(coa, [{ id: 'rice1', name: 'Rice', kind: 'ingredient' }]).changed, false);

  const ledger = itemLedger(data, rice, 'ingredient');
  assert.equal(ledger.length, 3);
  assert.deepEqual(ledger.map(e => [e.type, e.debit, e.credit]), [
    ['Bill', 20000, 0],
    ['Expense Purchase', 11500, 0],
    ['Sale COGS', 0, 420],
  ]);
  const closing = ledger[ledger.length - 1];
  assert.equal(closing.runningQty, 148);
  assert.equal(closing.runningBalance, 31080);

  const start = new Date('2026-12-01T00:00:00');
  const end = new Date('2026-12-31T23:59:59');
  const balances = accountBalances(data, coa, start, end);
  assert.equal(balances[itemAccountId('rice1')], 31080);
  assert.equal(balances['inventory-ingredients'], 31080);
  assert.equal(balances['inventory'], 31080);
  assert.equal(balanceSheet(data, end).inventoryIngredients, 31080);

  const register = accountLedger(data, coa, riceAccount!, [{ product: rice, kind: 'ingredient' }]);
  assert.equal(register[register.length - 1].runningBalance, 31080);
  assert.equal(register[register.length - 1].runningQty, 148);
});

test('opening stock before ledger records shows as explicit opening line', () => {
  const rice = {
    id: 'rice1', name: 'Rice', category: 'Ingredient', unit: 'kg',
    stockQuantity: 10, costPrice: 200,
  };
  const data: LedgerData = {
    sales: [], expenses: [], customers: [], products: [rice],
    accounts: [], financeTxs: [], inventoryLogs: [],
  };
  const ledger = itemLedger(data, rice, 'ingredient');
  assert.equal(ledger.length, 1);
  assert.equal(ledger[0].type, 'Opening');
  assert.equal(ledger[0].runningQty, 10);
  assert.equal(ledger[0].runningBalance, 2000);
});

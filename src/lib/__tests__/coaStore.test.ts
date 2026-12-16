import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoaStore, coaConfigId, COA_CONFIG_CATEGORY } from '../coaStoreCore';
import { ensureItemAccounts, mergeCoa } from '../coa';

// Minimal in-memory Supabase mock: products table is writable by the shop
// user (shop-access RLS); daily_summaries insert is rejected (owner-only
// RLS) exactly like the live error Talha hit.
const mockClient = (opts: { productsError?: string; legacyDoc?: any } = {}) => {
  const products: any[] = [];
  const calls: string[] = [];
  const client = {
    from(table: string) {
      calls.push(table);
      return {
        select() {
          const filters: Record<string, any> = {};
          const chain: any = {
            eq(col: string, val: any) { filters[col] = val; return chain; },
            then(resolve: any) {
              if (table === 'products') {
                if (opts.productsError) {
                  return resolve({ data: null, error: { message: opts.productsError } });
                }
                const rows = products.filter(p =>
                  Object.entries(filters).every(([k, v]) => p[k] === v));
                return resolve({ data: rows, error: null });
              }
              if (table === 'daily_summaries' && opts.legacyDoc) {
                return resolve({ data: [{ id: 'legacy1', data: opts.legacyDoc }], error: null });
              }
              return resolve({ data: [], error: null });
            },
          };
          return chain;
        },
        async upsert(row: any) {
          if (table !== 'products') {
            return { error: { message: `new row violates row-level security policy for table "${table}"` } };
          }
          const idx = products.findIndex(p => p.id === row.id);
          if (idx >= 0) products[idx] = { ...products[idx], ...row };
          else products.push({ ...row });
          return { error: null };
        },
        async insert() {
          return { error: { message: `new row violates row-level security policy for table "${table}"` } };
        },
      };
    },
  };
  return { client, products, calls };
};

test('COA saves to hidden products config row and reloads (Chicken item + ledger)', async () => {
  const { client, products } = mockClient();
  const store = createCoaStore(client as any);
  const shopId = 'shop-1';

  // Simulate creating Chicken 3kg @600: own ledger account + link.
  const ensured = ensureItemAccounts(mergeCoa(null), [
    { id: 'chicken1', name: 'Chicken', kind: 'ingredient' },
  ]);
  const id = await store.saveCoa(shopId, null, ensured.coa);
  assert.equal(id, coaConfigId(shopId));
  assert.equal(products.length, 1);
  assert.equal(products[0].category, COA_CONFIG_CATEGORY);
  assert.equal(products[0].stockQuantity, 0);

  // Reload (fresh page): ledger account + link persist.
  const loaded = await store.loadCoa(shopId);
  assert.equal(loaded.storageOk, true);
  assert.equal(loaded.rowId, id);
  const chicken = loaded.coa.accounts.find(a => a.name === 'Inventory - Chicken');
  assert.ok(chicken, 'Inventory - Chicken ledger account persisted');
  assert.equal(loaded.coa.itemLinks['chicken1'].inventoryAccountId, chicken!.id);

  // Saving again updates the same row (no duplicates).
  await store.saveCoa(shopId, loaded.rowId, loaded.coa);
  assert.equal(products.length, 1);
});

test('custom account persists across reload', async () => {
  const { client } = mockClient();
  const store = createCoaStore(client as any);
  const coa = mergeCoa(null);
  coa.accounts.push({
    id: 'acc-staff-food', name: 'Staff Food', type: 'Expense',
    detailType: 'Meals', active: true,
  });
  await store.saveCoa('shop-1', null, coa);
  const loaded = await store.loadCoa('shop-1');
  assert.ok(loaded.coa.accounts.some(a => a.name === 'Staff Food'));
});

test('legacy daily_summaries document is read as fallback, then migrated on save', async () => {
  const legacy = mergeCoa(null);
  legacy.accounts.push({
    id: 'acc-legacy', name: 'Legacy Account', type: 'Expense',
    detailType: 'Other', active: true,
  });
  const { client, products } = mockClient({ legacyDoc: legacy });
  const store = createCoaStore(client as any);
  const loaded = await store.loadCoa('shop-1');
  assert.ok(loaded.coa.accounts.some(a => a.name === 'Legacy Account'));
  assert.equal(loaded.rowId, null);
  await store.saveCoa('shop-1', loaded.rowId, loaded.coa);
  assert.equal(products.length, 1, 'migrated into products config row');
});

test('storage read failure falls back to seed with storageOk false', async () => {
  const { client } = mockClient({ productsError: 'permission denied' });
  const store = createCoaStore(client as any);
  const loaded = await store.loadCoa('shop-1');
  assert.equal(loaded.storageOk, false);
  assert.ok(loaded.coa.accounts.length > 0, 'seeded COA still shown');
});

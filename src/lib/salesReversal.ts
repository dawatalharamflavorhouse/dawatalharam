import { supabase } from './supabase';
import { parseBottleSizeMl } from './bottles';
import { syncFinanceFromCloud } from './sync';

interface ReversalBottleChange {
  bottleId?: string;
  beforeRemainingMl?: number;
  beforeStatus?: string;
  beforeOpenedDate?: string | null;
}

interface ReversalSaleItem {
  productId: string;
  productName?: string;
  saleType?: string;
  bottleSize?: string | number | null;
  refillAmount?: number;
  quantity?: number;
  bottleChanges?: ReversalBottleChange[];
  dishName?: string;
  ingredientConsumption?: Array<{
    ingredientId: string;
    name?: string;
    unit?: string;
    qty?: number;
    shortfall?: number;
  }>;
}

export interface ReversalSaleInput {
  id: string;
  customerId?: string | null;
  paymentMethod?: string | null;
  totalAmount?: number;
  splitAmounts?: { credit?: number } | null;
  items: ReversalSaleItem[];
}

export const reverseSaleImpact = async (
  sale: ReversalSaleInput,
  shopId: string,
  actorMeta: Record<string, unknown>,
  isEdit: boolean = false,
  deleteSale: boolean = false,
) => {
  const bottleUpdates: Array<Record<string, unknown>> = [];
  const productUpdates: Array<Record<string, unknown>> = [];
  const inventoryLogs: Array<Record<string, unknown>> = [];

  // Reverse inventory changes
  for (const item of sale.items) {
    const { data: productSnap } = await supabase.from('products').select('*').eq('id', item.productId).single();

    const isELiquidLine = item.saleType === 'refill' || item.saleType === 'full_bottle';
    if (isELiquidLine) {
      const bottleSizeMl = parseBottleSizeMl(item.bottleSize, 30);
      const mlToRestore =
        item.saleType === 'refill'
          ? (Number(item.refillAmount) || 0) * (Number(item.quantity) || 0)
          : bottleSizeMl * (Number(item.quantity) || 0);

      if (mlToRestore > 0 && productSnap) {
        productUpdates.push({
          productId: item.productId,
          addition: mlToRestore
        });
      }

      const bottleChanges = Array.isArray(item.bottleChanges) ? item.bottleChanges : [];
      for (const bc of bottleChanges) {
        if (!bc?.bottleId) continue;
        bottleUpdates.push({
          bottleId: bc.bottleId,
          remainingMl: Number(bc.beforeRemainingMl) || 0,
          status: bc.beforeStatus || 'closed',
          openedDate: bc.beforeOpenedDate || null,
          updatedAt: new Date().toISOString()
        });
      }

      inventoryLogs.push({
        id: crypto.randomUUID(),
        productId: item.productId,
        productName: item.productName || 'Unknown Product',
        shopId,
        action: 'return',
        type: 'return',
        mlChange: mlToRestore,
        change: mlToRestore,
        quantityChange: item.saleType === 'full_bottle' ? Number(item.quantity) || 0 : 0,
        reason: isEdit ? `Sale edited (restored old): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}` : `Sale deleted (restored): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}`,
        notes: productSnap ? `Inventory restored` : `Product was missing`,
        ...actorMeta,
        createdAt: new Date().toISOString(),
        createdAtClient: new Date().toISOString()
      });
    } else if (item.dishName) {
      // Restaurant dish: the dish row itself was never deducted (cooked to
      // order); restore the exact ingredient quantities from the sale-time
      // consumption snapshot. The shortfall part was clamped at zero on
      // sale, so only the actually-deducted part is restored.
      const consumption = Array.isArray(item.ingredientConsumption) ? item.ingredientConsumption : [];
      for (const line of consumption) {
        const restoreQty = Math.max(0, (Number(line.qty) || 0) - (Number(line.shortfall) || 0));
        if (!line.ingredientId || restoreQty <= 0) continue;
        productUpdates.push({ productId: line.ingredientId, addition: restoreQty });
        inventoryLogs.push({
          id: crypto.randomUUID(),
          productId: line.ingredientId,
          productName: line.name || 'Ingredient',
          shopId,
          action: 'return',
          type: 'return',
          change: restoreQty,
          quantityChange: restoreQty,
          reason: isEdit ? `Sale edited (recipe restored): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}` : `Sale deleted (recipe restored): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}`,
          notes: `Recipe ingredients restored for ${item.productName || item.dishName}`,
          ...actorMeta,
          createdAt: new Date().toISOString(),
          createdAtClient: new Date().toISOString()
        });
      }
    } else {
      if (productSnap) {
        productUpdates.push({
          productId: item.productId,
          addition: Number(item.quantity) || 0
        });
      }

      inventoryLogs.push({
        id: crypto.randomUUID(),
        productId: item.productId,
        productName: item.productName || 'Unknown Product',
        shopId,
        action: 'return',
        type: 'return',
        change: Number(item.quantity) || 0,
        quantityChange: item.quantity,
        reason: isEdit ? `Sale edited (restored old): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}` : `Sale deleted (restored): ${(sale.id ? sale.id.slice(-6).toUpperCase() : '') || sale.id}`,
        notes: productSnap ? `Inventory restored` : `Product was missing`,
        ...actorMeta,
        createdAt: new Date().toISOString(),
        createdAtClient: new Date().toISOString()
      });
    }
  }

  // Reverse credit if applicable
  let creditToReverse = 0;
  if (sale.paymentMethod === 'credit') {
    creditToReverse = Number(sale.totalAmount) || 0;
  } else if (sale.paymentMethod === 'split') {
    creditToReverse = Number(sale.splitAmounts?.credit) || 0;
  }

  const { error } = await supabase.rpc('process_reversal', {
    p_shop_id: shopId,
    p_sale_id: sale.id,
    p_delete_sale: deleteSale,
    p_inventory_logs: inventoryLogs.length > 0 ? inventoryLogs : null,
    p_bottle_updates: bottleUpdates.length > 0 ? bottleUpdates : null,
    p_product_updates: productUpdates.length > 0 ? productUpdates : null,
    p_customer_id: sale.customerId || null,
    p_credit_decrement: creditToReverse
  });

  // The server's code travels with the error, so the screen can say it plainly
  // (for example 42501: only the shop admin can delete or edit a sale).
  if (error) {
    throw Object.assign(new Error(`Reversal Failed: ${error.message}`), {
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
  }

  // Reversals are never written optimistically to Dexie; refresh from server after RPC succeeds.
  await syncFinanceFromCloud(shopId);
};

export const deleteSaleWithReversal = async (
  sale: ReversalSaleInput,
  shopId: string,
  actorMeta: Record<string, unknown>,
) => {
  if (!shopId) throw new Error('Shop not loaded');
  await reverseSaleImpact(sale, shopId, actorMeta, false, true);
};

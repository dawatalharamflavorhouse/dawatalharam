// Recurring bills persistence + auto-generation. Templates: hidden config row
// in `products` (shop-access RLS, member writable, syncs — same pattern as
// the COA config). Generated bills/accruals: normal `expenses` rows with
// deterministic ids + occurrence keys, so catch-up on app load, reloads and
// a second device can never duplicate an occurrence.

import { supabase } from './supabase';
import { db, type ExpenseRow } from './db';
import type { ActorMeta } from './financeAccounts';
import { serializeBill } from './bills';
import { serializeAccrual, parseAccrual } from './accrual';
import { categoryLinesTotal } from './categoryLines';
import { recordInventoryPurchase } from './inventoryPurchaseService';
import { COA_CONFIG_CATEGORY } from './coaStoreCore';
import {
  RECURRING_CONFIG_NAME, addDays, collectExistingKeys, occurrenceKey,
  parseTemplates, planGeneration, recurringConfigId, serializeTemplates,
  templateTotal, type GenerationAction, type RecurringTemplate,
} from './recurring';

export const loadTemplates = async (shopId: string): Promise<RecurringTemplate[]> => {
  const { data, error } = await supabase.from('products')
    .select('id, brand').eq('shopId', shopId).eq('name', RECURRING_CONFIG_NAME);
  if (error) throw new Error(`Recurring bills could not be loaded: ${error.message}`);
  const row = (data || []).find((r: any) => parseTemplates(r?.brand).length >= 0
    && typeof r?.brand === 'string' && r.brand.startsWith('recurring:v1:'));
  return row ? parseTemplates(row.brand) : [];
};

export const saveTemplates = async (
  shopId: string, templates: RecurringTemplate[],
): Promise<void> => {
  const row = {
    id: recurringConfigId(shopId),
    shopId,
    name: RECURRING_CONFIG_NAME,
    category: COA_CONFIG_CATEGORY,
    brand: serializeTemplates(templates),
    unit: 'config',
    stockQuantity: 0,
    costPrice: 0,
    sellingPrice: 0,
    minStockLevel: 0,
    updatedAt: new Date().toISOString(),
  };
  const { error } = await supabase.from('products').upsert(row, { onConflict: 'id' });
  if (error) throw new Error(`Recurring bills could not be saved: ${error.message}`);
  await db.products.put(row as any);
};

const isDuplicate = (e: any): boolean =>
  String(e?.message || e).toLowerCase().includes('duplicate')
  || String(e?.code || '') === '23505';

const insertExpenseRow = async (row: ExpenseRow): Promise<boolean> => {
  const { error } = await supabase.from('expenses').insert(row as any);
  if (error) {
    if (isDuplicate(error)) return false; // another device created it first
    throw new Error(error.message);
  }
  await db.expenses.put(row);
  return true;
};

const baseRow = (
  shopId: string, actor: ActorMeta, id: string, category: string,
  description: string, amount: number, date: string,
): ExpenseRow => {
  const now = new Date().toISOString();
  const dateIso = new Date(`${date}T00:00:00`).toISOString();
  return {
    id, shopId, category, description, amount,
    expenseDate: dateIso, paidFromAccountId: null,
    createdAtClient: dateIso, createdAt: now, updatedAt: now,
    actorName: actor.actorName, actorRole: actor.actorRole, createdBy: actor.createdBy,
  } as ExpenseRow;
};

const runAction = async (
  shopId: string, actor: ActorMeta, action: GenerationAction,
): Promise<boolean> => {
  const t = action.template;
  const key = occurrenceKey(t.id, action.occurrenceDate);
  const recurring = {
    templateId: t.id, templateName: t.name, occurrenceDate: action.occurrenceDate, key,
  };
  if (action.type === 'accrual' || action.type === 'reversal') {
    const amount = categoryLinesTotal(t.categoryLines);
    if (!(amount > 0)) return false;
    const row = baseRow(
      shopId, actor,
      `recurring-${action.type}-${t.id}-${action.occurrenceDate}`,
      t.categoryLines[0]?.category || 'Miscellaneous',
      serializeAccrual({
        key, templateId: t.id, templateName: t.name,
        occurrenceDate: action.occurrenceDate, vendor: t.vendor,
        categoryLines: t.categoryLines,
        kind: action.type,
        memo: action.type === 'accrual'
          ? `Accrual: ${t.name} for period ending ${action.date} (bill ${action.occurrenceDate})`
          : `Accrual reversal: ${t.name} bill dated ${action.occurrenceDate}`,
      }),
      amount, action.date,
    );
    return insertExpenseRow(row);
  }
  // Bill occurrence.
  const total = templateTotal(t);
  if (!(total > 0) || Math.abs(total - Math.round(total)) > 0.01) {
    throw new Error(
      `Recurring bill "${t.name}" total must be whole rupees above 0 (currently Rs ${total}). Edit the template.`);
  }
  const dueDate = addDays(action.occurrenceDate, t.dueDays);
  const memo = t.memo || `${t.name} — recurring bill ${action.occurrenceDate}`;
  if (t.itemLines.length > 0) {
    try {
      await recordInventoryPurchase({
        shopId, actor, vendor: t.vendor, description: memo,
        date: action.occurrenceDate, dueDate,
        lines: t.itemLines.map(l => ({
          productId: l.productId, description: l.description || '', qty: l.qty, rate: l.rate,
        })),
        payment: { kind: 'bill' },
        categoryLines: t.categoryLines,
        terms: t.terms,
        expenseId: `recurring-bill-${t.id}-${action.occurrenceDate}`,
        recurring,
      });
      return true;
    } catch (e: any) {
      if (isDuplicate(e)) return false;
      throw e;
    }
  }
  const row = baseRow(
    shopId, actor, `recurring-bill-${t.id}-${action.occurrenceDate}`,
    t.categoryLines[0]?.category || 'Miscellaneous',
    serializeBill({
      vendor: t.vendor, dueDate, description: memo, payments: [],
      categoryLines: t.categoryLines, terms: t.terms, recurring,
    }),
    Math.round(total), action.occurrenceDate,
  );
  return insertExpenseRow(row);
};

export interface GenerationResult {
  billsCreated: number;
  accrualsCreated: number;
  reversalsCreated: number;
  createdNames: string[];
}

/**
 * Auto-create every due occurrence (catch-up) + period-end accruals.
 * Safe to call on every app load: existing occurrence keys are skipped and
 * deterministic row ids make concurrent devices collide harmlessly.
 */
export const generateDueRecurring = async (params: {
  shopId: string;
  actor: ActorMeta;
  today?: string;
  forceNextTemplateId?: string;
}): Promise<GenerationResult> => {
  const today = params.today || new Date().toISOString().slice(0, 10);
  const templates = await loadTemplates(params.shopId);
  if (templates.length === 0) {
    return { billsCreated: 0, accrualsCreated: 0, reversalsCreated: 0, createdNames: [] };
  }
  const { data, error } = await supabase.from('expenses')
    .select('id, description, expenseDate').eq('shopId', params.shopId);
  if (error) throw new Error(`Recurring bills check failed: ${error.message}`);
  const existing = collectExistingKeys(data || []);
  const actions = planGeneration(templates, existing, today, params.forceNextTemplateId);
  const result: GenerationResult = {
    billsCreated: 0, accrualsCreated: 0, reversalsCreated: 0, createdNames: [],
  };
  for (const action of actions) {
    const created = await runAction(params.shopId, params.actor, action);
    if (!created) continue;
    if (action.type === 'bill') {
      result.billsCreated += 1;
      result.createdNames.push(`${action.template.name} (${action.occurrenceDate})`);
    } else if (action.type === 'accrual') result.accrualsCreated += 1;
    else result.reversalsCreated += 1;
  }
  return result;
};

/**
 * Remove pending (not yet reversed) accruals for a template — used when the
 * template is paused, edited or deleted, so no stale Accrued Expenses
 * balance or wrong-period expense is left behind. Deleting the accrual row
 * reverses its P&L + liability effect exactly; it regenerates from the
 * updated template on the next run if still applicable.
 */
export const removePendingAccruals = async (
  shopId: string, templateId: string,
): Promise<number> => {
  const { data, error } = await supabase.from('expenses')
    .select('id, description').eq('shopId', shopId);
  if (error) throw new Error(error.message);
  const existing = collectExistingKeys(data || []);
  let removed = 0;
  for (const expense of data || []) {
    const accrual = parseAccrual(expense.description);
    if (!accrual || accrual.templateId !== templateId || accrual.kind !== 'accrual') continue;
    if (existing.reversalKeys.has(accrual.key) || existing.billKeys.has(accrual.key)) continue;
    const { error: delError } = await supabase.from('expenses').delete().eq('id', expense.id);
    if (delError) throw new Error(delError.message);
    await db.expenses.delete(expense.id);
    removed += 1;
  }
  return removed;
};

/** Delete one pending accrual entry (reverses its P&L + Accrued Expenses). */
export const deleteAccrualEntry = async (shopId: string, expenseId: string): Promise<void> => {
  const { error } = await supabase.from('expenses').delete().eq('id', expenseId);
  if (error) throw new Error(error.message);
  await db.expenses.delete(expenseId);
  void shopId;
};


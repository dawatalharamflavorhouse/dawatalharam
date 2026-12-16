// Chart of Accounts persistence.
//
// No new Supabase table is deployable from here, so the COA document
// (account definitions + inventory item account links) is stored as JSON in
// the existing, otherwise-unused `daily_summaries.data` column: one row per
// shop with data.kind = 'chart_of_accounts'. It syncs through Supabase like
// every other table. If the row cannot be read/written (offline, RLS), the
// seeded standard COA is used read-only and the UI says so — forms and
// reports keep working with the standard accounts.
// Future migration: supabase/migrations/20261217010000_chart_of_accounts.sql

import { supabase } from './supabase';
import { mergeCoa, type CoaDocument } from './coa';

export interface CoaLoadResult {
  coa: CoaDocument;
  /** daily_summaries row id when a stored document exists. */
  rowId: string | null;
  /** False when storage could not be read (seeded COA shown read-only). */
  storageOk: boolean;
}

export const loadCoa = async (
  shopId: string, existingExpenseCategories: string[] = [],
): Promise<CoaLoadResult> => {
  try {
    const { data, error } = await supabase
      .from('daily_summaries')
      .select('id, data')
      .eq('shopId', shopId);
    if (error) throw error;
    const row = (data || []).find((r: any) => r?.data?.kind === 'chart_of_accounts');
    return {
      coa: mergeCoa(row?.data || null, existingExpenseCategories),
      rowId: row?.id || null,
      storageOk: true,
    };
  } catch (e) {
    console.warn('[COA] could not load stored chart of accounts, using seed', e);
    return { coa: mergeCoa(null, existingExpenseCategories), rowId: null, storageOk: false };
  }
};

export const saveCoa = async (
  shopId: string, rowId: string | null, coa: CoaDocument,
): Promise<string> => {
  const payload = { shopId, summaryDate: null, data: coa as any };
  if (rowId) {
    const { error } = await supabase.from('daily_summaries').update(payload).eq('id', rowId);
    if (error) throw new Error(`Chart of Accounts could not be saved: ${error.message}`);
    return rowId;
  }
  const id = crypto.randomUUID();
  const { error } = await supabase.from('daily_summaries').insert({ id, ...payload });
  if (error) throw new Error(`Chart of Accounts could not be saved: ${error.message}`);
  return id;
};

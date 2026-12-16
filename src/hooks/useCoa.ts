import { useEffect, useState } from 'react';
import { expenseAccounts, mergeCoa, type CoaDocument } from '../lib/coa';
import { loadCoa } from '../lib/coaStore';

/**
 * Chart of Accounts for forms: seeded standard accounts immediately, then
 * the stored chart (custom accounts created in Chart of Accounts) merged in,
 * so new expense accounts appear in Bills & Expenses without a reload cycle
 * beyond opening the page.
 */
export const useCoa = (shopId: string | null | undefined): CoaDocument => {
  const [coa, setCoa] = useState<CoaDocument>(() => mergeCoa(null));
  useEffect(() => {
    if (!shopId) return;
    let active = true;
    loadCoa(shopId).then(result => { if (active) setCoa(result.coa); });
    return () => { active = false; };
  }, [shopId]);
  return coa;
};

/** Expense account names for category selects (stored value = account name). */
export const useExpenseAccountNames = (shopId: string | null | undefined): string[] =>
  expenseAccounts(useCoa(shopId)).map(a => a.name);

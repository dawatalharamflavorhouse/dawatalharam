// Universal edit/delete validation rules (pure, unit-tested).
// UI flows perform the accounting reversals; these guards decide what is
// allowed and produce the exact reason shown to the user.

export const validateBillEdit = (newTotal: number, alreadyPaid: number): string | null => {
  if (!(newTotal > 0)) return 'Bill total must be above 0.';
  if (newTotal < alreadyPaid) {
    return `Bill total cannot be less than the amount already paid (Rs ${alreadyPaid.toLocaleString()}). `
      + 'Delete or edit a payment first, then reduce the bill.';
  }
  return null;
};

export interface CoaDeleteCheckInput {
  system?: boolean;
  balance: number;
  childCount: number;
  linkedItemCount: number;
  /** Transactions referencing the account by name (expenses/bills). */
  transactionCount: number;
}

export const coaDeleteBlockReason = (input: CoaDeleteCheckInput): string | null => {
  if (input.system) {
    return 'This is a system account (needed for reports) and cannot be deleted. It can be renamed via Edit.';
  }
  if (input.childCount > 0) {
    return `This account has ${input.childCount} sub-account(s). Delete or move the sub-accounts first, or deactivate this account.`;
  }
  if (input.linkedItemCount > 0) {
    return `This account is the ledger for ${input.linkedItemCount} inventory item(s). Reassign the item(s) to another inventory account first, or deactivate.`;
  }
  if (Math.round(input.balance * 100) !== 0) {
    return `This account has a balance of Rs ${input.balance.toLocaleString()} and cannot be deleted. Deactivate it instead, or reverse its transactions first.`;
  }
  if (input.transactionCount > 0) {
    return `This account is used by ${input.transactionCount} expense/bill record(s). Edit those records to another account first, or deactivate this account.`;
  }
  return null;
};

export const inventoryItemDeleteBlockReason = (
  qty: number, value: number, usedInRecipes: string[],
): string | null => {
  if (qty > 0 || Math.round(value * 100) !== 0) {
    return `Item still has stock (${qty} in hand, value Rs ${value.toLocaleString()}). `
      + 'Adjust stock to zero (wastage/sale) before deleting, so inventory does not disappear from the Balance Sheet.';
  }
  if (usedInRecipes.length > 0) {
    return `Item is used in recipe(s): ${usedInRecipes.join(', ')}. Remove it from those recipes first.`;
  }
  return null;
};

export const customerDeleteBlockReason = (creditBalance: number): string | null =>
  creditBalance > 0
    ? `Customer has an outstanding balance of Rs ${creditBalance.toLocaleString()} (Accounts Receivable). Collect or write off the balance before deleting.`
    : null;

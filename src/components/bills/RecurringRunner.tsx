import React, { useEffect, useRef } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../../contexts/AuthContext';
import { buildActorMeta } from '../../lib/actor';
import { generateDueRecurring } from '../../lib/recurringService';

// Auto-create due recurring bills + period-end accruals on app load
// (catch-up if the app was closed; each bill dated its schedule date).
// Admin only — cashiers are view-only for bills. Idempotent: occurrence
// keys + deterministic row ids prevent duplicates on reload/multi-device.
const RecurringRunner: React.FC = () => {
  const { shopId, currentUser, userRole } = useAuth();
  const ranForRef = useRef<string | null>(null);

  useEffect(() => {
    if (!shopId || userRole === 'cashier' || !navigator.onLine) return;
    if (ranForRef.current === shopId) return;
    ranForRef.current = shopId;
    const raw = buildActorMeta({ currentUser, userRole });
    generateDueRecurring({
      shopId,
      actor: {
        createdBy: raw.createdBy,
        actorRole: raw.actorRole === 'cashier' ? 'cashier' : 'admin',
        actorName: raw.actorName,
      },
    }).then(r => {
      if (r.billsCreated > 0) {
        toast.success(
          `Recurring: ${r.billsCreated} bill(s) auto-created — ${r.createdNames.join(', ')}. See Purchases → Expenses → Bills.`,
          { duration: 8000 },
        );
      }
      if (r.accrualsCreated > 0) {
        toast.success(
          `Recurring: ${r.accrualsCreated} period-end accrual(s) recorded to Accrued Expenses.`,
          { duration: 8000 },
        );
      }
    }).catch(e => {
      console.warn('[Recurring] auto-create check failed', e);
      toast.error(
        `Recurring bills could not be checked: ${e?.message || e}. Open Purchases → Expenses → Recurring to retry.`,
        { duration: 10000 },
      );
    });
  }, [shopId, userRole, currentUser]);

  return null;
};

export default RecurringRunner;

import { useCallback, useEffect, useState } from 'react';

import {
  loadPendingPartPayments,
  removePendingPartPayment,
  type PendingPartPayment,
} from './pendingPartPaymentStorage';

/**
 * Loads failed "Someone already gave me part" cash payments for the signed-in user
 * on a specific trip so they persist across app restarts and stay account-isolated.
 */
export function usePendingPartPayments(userId: string | null, tripId: string) {
  const [items, setItems] = useState<PendingPartPayment[]>([]);

  const reload = useCallback(async () => {
    if (!userId) {
      setItems([]);
      return;
    }
    try {
      const rows = await loadPendingPartPayments(userId, tripId);
      setItems(rows);
    } catch {
      // Keep existing list on transient storage read error.
    }
  }, [userId, tripId]);

  useEffect(() => {
    let active = true;
    const run = async () => {
      if (!userId) {
        if (active) setItems([]);
        return;
      }
      try {
        const rows = await loadPendingPartPayments(userId, tripId);
        if (active) setItems(rows);
      } catch {
        // Ignore transient SQLite error on initial load.
      }
    };
    void run();
    return () => {
      active = false;
    };
  }, [userId, tripId]);

  const remove = useCallback(
    async (id: string) => {
      if (!userId) return;
      await removePendingPartPayment(userId, id);
      setItems((prev) => prev.filter((item) => item.id !== id));
    },
    [userId]
  );

  return { items, reload, remove };
}

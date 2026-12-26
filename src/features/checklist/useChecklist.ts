import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { ChecklistItemRow } from '@/types/database';
import {
  checklistQueryKeys,
  claimChecklistItem,
  fetchChecklistItemEvents,
  fetchChecklistItems,
  restoreChecklistItem,
  softDeleteChecklistItem,
  updateChecklistItem,
} from './checklistApi';

export function useChecklistItems(tripId: string | null) {
  return useQuery({
    queryKey: tripId ? checklistQueryKeys.items(tripId) : ['checklist_items', 'none'],
    queryFn: ({ signal }) => fetchChecklistItems(tripId!, signal),
    enabled: Boolean(tripId),
    staleTime: 30 * 1000,
    refetchOnWindowFocus: 'always',
  });
}

export function useChecklistItemEvents(itemId: string | null) {
  return useQuery({
    queryKey: itemId ? checklistQueryKeys.events(itemId) : ['checklist_item_events', 'none'],
    queryFn: ({ signal }) => fetchChecklistItemEvents(itemId!, signal),
    enabled: Boolean(itemId),
    staleTime: 10 * 1000,
  });
}

export function useClaimChecklistItem(tripId: string, userId: string | null) {
  const queryClient = useQueryClient();
  const key = checklistQueryKeys.items(tripId);

  return useMutation({
    retry: false,
    mutationFn: claimChecklistItem,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ChecklistItemRow[]>(key);
      if (userId) {
        queryClient.setQueryData<ChecklistItemRow[]>(key, (old) =>
          (old ?? []).map((item) =>
            item.id === vars.itemId
              ? {
                  ...item,
                  assigned_to: userId,
                  status: item.status === 'needed' ? 'claimed' : item.status,
                }
              : item
          )
        );
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(key, ctx.previous);
      }
    },
    onSuccess: (result) => {
      if (result.ok) {
        queryClient.setQueryData<ChecklistItemRow[]>(key, (old) =>
          (old ?? []).map((item) => (item.id === result.item.id ? result.item : item))
        );
      } else {
        // Another member got it first (or item deleted) — sync server truth immediately.
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
  });
}

export function useUpdateChecklistItem(tripId: string) {
  const queryClient = useQueryClient();
  const key = checklistQueryKeys.items(tripId);

  return useMutation({
    retry: false,
    mutationFn: updateChecklistItem,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ChecklistItemRow[]>(key);
      queryClient.setQueryData<ChecklistItemRow[]>(key, (old) =>
        (old ?? []).map((item) =>
          item.id === vars.itemId ? { ...item, ...vars.patch } : item
        )
      );
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(key, ctx.previous);
      }
    },
    onSuccess: (updated, vars) => {
      if (updated) {
        queryClient.setQueryData<ChecklistItemRow[]>(key, (old) =>
          (old ?? []).map((item) => (item.id === updated.id ? updated : item))
        );
      }
      void queryClient.invalidateQueries({ queryKey: checklistQueryKeys.events(vars.itemId) });
    },
  });
}

export function useDeleteChecklistItem(tripId: string) {
  const queryClient = useQueryClient();
  const key = checklistQueryKeys.items(tripId);

  return useMutation({
    retry: false,
    mutationFn: softDeleteChecklistItem,
    onMutate: async (vars) => {
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<ChecklistItemRow[]>(key);
      queryClient.setQueryData<ChecklistItemRow[]>(key, (old) =>
        (old ?? []).filter((item) => item.id !== vars.itemId)
      );
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) {
        queryClient.setQueryData(key, ctx.previous);
      }
    },
  });
}

export function useRestoreChecklistItem(tripId: string) {
  const queryClient = useQueryClient();
  const key = checklistQueryKeys.items(tripId);

  return useMutation({
    retry: false,
    mutationFn: restoreChecklistItem,
    onSuccess: (restored) => {
      queryClient.setQueryData<ChecklistItemRow[]>(key, (old) => {
        const list = old ?? [];
        if (list.some((item) => item.id === restored.id)) {
          return list.map((item) => (item.id === restored.id ? restored : item));
        }
        return [restored, ...list];
      });
      void queryClient.invalidateQueries({ queryKey: checklistQueryKeys.events(restored.id) });
    },
  });
}

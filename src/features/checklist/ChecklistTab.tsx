import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FlatList, Platform, Pressable, RefreshControl, View } from 'react-native';

import { CheckSquareIcon } from '@/components/AlpineIcons';
import { AuroraEmeraldPillFill, GlassBlurFill } from '@/components/GlassComponents';
import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Text } from '@/components/ui/text';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import { applyChecklistQueueOverlay, isLocalEntityId } from '@/features/offline/offlineQueueLogic';
import type { OverlaidChecklistItem } from '@/features/offline/types';
import type { TripMemberView } from '@/features/trips/tripsApi';
import { useAppTheme } from '@/hooks/useAppTheme';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { ChecklistItemRow } from '@/types/database';
import { checklistQueryKeys } from './checklistApi';
import { AddChecklistItemModal, EditChecklistItemModal } from './ChecklistModals';
import {
  useChecklistItems,
  useClaimChecklistItem,
  useDeleteChecklistItem,
  useRestoreChecklistItem,
  useUpdateChecklistItem,
} from './useChecklist';
import { useChecklistRealtime } from './useChecklistRealtime';
import {
  filterChecklistItems,
  formatChecklistStatus,
  type ChecklistFilter,
} from './validation';

export interface ChecklistTabProps {
  tripId: string;
  userId: string | null;
  members: TripMemberView[];
  isOffline: boolean;
  isEnded?: boolean;
  addModalOpen: boolean;
  onCloseAddModal: () => void;
  onOpenAddModal: () => void;
}

const FILTERS: readonly { value: ChecklistFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'mine', label: 'Mine' },
  { value: 'unclaimed', label: 'Unclaimed' },
];

export function ChecklistTab({
  tripId,
  userId,
  members,
  isOffline,
  isEnded = false,
  addModalOpen,
  onCloseAddModal,
  onOpenAddModal,
}: ChecklistTabProps) {
  const { colors, isDark } = useAppTheme();
  const queryClient = useQueryClient();
  const { entries: queueEntries, idMap, enqueue } = useOfflineQueue();

  useChecklistRealtime(tripId);

  const itemsQuery = useChecklistItems(tripId);
  const claimMutation = useClaimChecklistItem(tripId, userId);
  const updateMutation = useUpdateChecklistItem(tripId);
  const deleteMutation = useDeleteChecklistItem(tripId);
  const restoreMutation = useRestoreChecklistItem(tripId);

  const [filter, setFilter] = useState<ChecklistFilter>('all');
  const [editingItem, setEditingItem] = useState<ChecklistItemRow | null>(null);
  const [claimingId, setClaimingId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [undoItem, setUndoItem] = useState<ChecklistItemRow | null>(null);
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    };
  }, []);

  const memberNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of members) {
      map.set(m.user_id, m.user_id === userId ? 'You' : m.display_name);
    }
    return map;
  }, [members, userId]);

  const serverItems = useMemo(() => itemsQuery.data ?? [], [itemsQuery.data]);
  const allItems = useMemo(
    () => applyChecklistQueueOverlay(serverItems, queueEntries, idMap, tripId, userId),
    [serverItems, queueEntries, idMap, tripId, userId]
  );
  const counts = useMemo(
    () => ({
      all: allItems.length,
      mine: allItems.filter((i) => Boolean(userId) && i.assigned_to === userId).length,
      unclaimed: allItems.filter((i) => i.assigned_to === null).length,
    }),
    [allItems, userId]
  );
  const visibleItems = useMemo(
    () => filterChecklistItems(allItems, filter, userId),
    [allItems, filter, userId]
  );

  async function handleClaim(item: OverlaidChecklistItem) {
    if (claimingId) return;
    setBannerError(null);
    if (isOffline) {
      await enqueue({
        tripId,
        entityType: 'checklist_item',
        entityId: item.id,
        action: 'claim',
        expectedVersion: item.version ?? 1,
        payload: {},
      });
      return;
    }
    setClaimingId(item.id);
    try {
      const result = await claimMutation.mutateAsync({ itemId: item.id, isOffline });
      if (!result.ok) {
        setBannerError(result.message);
      }
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setClaimingId(null);
    }
  }

  function handleDelete(item: ChecklistItemRow) {
    setEditingItem(null);
    setBannerError(null);
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoItem(item);

    undoTimerRef.current = setTimeout(() => {
      setUndoItem(null);
    }, 5000);

    if (isOffline || isLocalEntityId(item.id)) {
      void enqueue({
        tripId,
        entityType: 'checklist_item',
        entityId: item.id,
        action: 'delete',
        expectedVersion: item.version ?? 1,
        payload: {},
      });
      return;
    }

    deleteMutation.mutate(
      { itemId: item.id, isOffline },
      {
        onError: (err) => {
          if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
          setUndoItem(null);
          setBannerError(normalizeError(err, { isOffline }).userMessage);
        },
      }
    );
  }

  async function handleUndoDelete() {
    if (!undoItem || restoreMutation.isPending) return;
    const target = undoItem;
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current);
    setUndoItem(null);
    setBannerError(null);

    if (isOffline || isLocalEntityId(target.id)) {
      await enqueue({
        tripId,
        entityType: 'checklist_item',
        entityId: target.id,
        action: 'restore',
        expectedVersion: (target.version ?? 1) + 1,
        payload: {},
      });
      return;
    }

    try {
      await restoreMutation.mutateAsync({ itemId: target.id, isOffline });
    } catch (err) {
      setBannerError(normalizeError(err, { isOffline }).userMessage);
    }
  }

  function renderItem({ item }: { item: OverlaidChecklistItem }) {
    const isUnassigned = item.assigned_to === null;
    const assigneeLabel = item.assigned_to
      ? memberNameById.get(item.assigned_to) ?? 'Member'
      : null;

    const badgeBg =
      item.status === 'packed'
        ? 'bg-primary'
        : item.status === 'claimed'
          ? 'bg-secondary'
          : 'bg-owed';
    const badgeFg =
      item.status === 'packed'
        ? 'text-primary-foreground'
        : item.status === 'claimed'
          ? 'text-secondary-foreground'
          : 'text-owed-foreground';

    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${item.name}, quantity ${item.quantity}, ${formatChecklistStatus(item.status)}${assigneeLabel ? `, assigned to ${assigneeLabel}` : ', unassigned'}`}
        disabled={isEnded}
        onPress={isEnded ? undefined : () => setEditingItem(item)}
        android_ripple={
          !isEnded && Platform.OS === 'android' ? { color: colors.secondary } : undefined
        }
        style={({ pressed }) => [
          isDark && {
            borderColor: 'rgba(255, 255, 255, 0.18)',
            borderTopColor: 'rgba(255, 255, 255, 0.32)',
            borderWidth: 1,
            borderRadius: 18,
            marginBottom: 8,
            overflow: 'hidden',
            ...(Platform.OS === 'web'
              ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
              : null),
          },
          pressed && !isEnded && { opacity: 0.85 },
        ]}
        className={cn('px-4 py-3.5', !isDark && 'border-b border-border bg-card')}
      >
        {isDark ? <GlassBlurFill /> : null}
        <View style={isDark ? { position: 'relative', zIndex: 1 } : undefined} className="flex-row items-center gap-3">
          {isDark ? (
            <View
              className={cn(
                'h-10 w-10 shrink-0 items-center justify-center rounded-xl border',
                item.status === 'packed'
                  ? 'border-primary/50 bg-primary/15'
                  : item.status === 'claimed'
                    ? 'border-border bg-secondary/80'
                    : 'border-owed/40 bg-owed/15'
              )}
            >
              <CheckSquareIcon
                size={18}
                color={
                  item.status === 'packed'
                    ? colors.primary
                    : item.status === 'claimed'
                      ? colors.foreground
                      : colors.owed
                }
              />
            </View>
          ) : null}
          <View className="min-w-0 flex-1 gap-1">
            <View className="flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <Text variant="heading" className="flex-shrink">
                {item.name}
              </Text>
              <Text
                className="text-sm font-semibold text-muted-foreground"
                style={{ fontVariant: ['tabular-nums'] }}
              >
                ×{item.quantity}
              </Text>
            </View>

            <View className="flex-row flex-wrap items-center gap-2">
              <View className={cn('px-2 py-0.5', isDark ? 'rounded-full' : 'rounded-md', badgeBg)}>
                <Text variant="mono" className={badgeFg}>
                  {formatChecklistStatus(item.status).toUpperCase()}
                </Text>
              </View>
              {item._syncState ? (
                <View
                  className={cn(
                    'rounded-full px-2 py-0.5',
                    item._syncState === 'pending' ? 'bg-owed' : 'bg-destructive'
                  )}
                >
                  <Text
                    variant="mono"
                    className={
                      item._syncState === 'pending'
                        ? 'text-owed-foreground'
                        : 'text-destructive-foreground'
                    }
                  >
                    {item._syncState === 'pending'
                      ? 'WAITING TO SYNC'
                      : item._syncState === 'conflict'
                        ? 'CONFLICT'
                        : 'SYNC FAILED'}
                  </Text>
                </View>
              ) : null}
              {assigneeLabel ? (
                <Text variant="muted">{assigneeLabel}</Text>
              ) : null}
            </View>
          </View>

          {isUnassigned && !isEnded ? (
            <Button
              label="I'll bring it"
              loading={claimingId === item.id}
              disabled={Boolean(claimingId)}
              onPress={() => void handleClaim(item)}
            />
          ) : null}
        </View>
      </Pressable>
    );
  }

  return (
    <View className="flex-1">
      <FlatList
        data={visibleItems}
        keyExtractor={(item) => item.id}
        renderItem={renderItem}
        className="flex-1 bg-transparent"
        contentContainerStyle={{
          paddingHorizontal: 16,
          paddingTop: 16,
          paddingBottom: 112,
          flexGrow: 1,
        }}
        refreshControl={
          <RefreshControl
            refreshing={itemsQuery.isRefetching}
            tintColor={colors.primary}
            colors={[colors.primary]}
            progressBackgroundColor={isDark ? '#0F1D20' : undefined}
            onRefresh={() => void itemsQuery.refetch()}
          />
        }
        ListHeaderComponent={
          <View className="mb-3 gap-3">
            {/* Wrapping filter chips (UI/UX Pro Max reflow rule) */}
            <View
              accessibilityRole="radiogroup"
              accessibilityLabel="Checklist filter"
              className="flex-row flex-wrap gap-2"
            >
              {FILTERS.map((f) => {
                const selected = filter === f.value;
                return (
                  <Pressable
                    key={f.value}
                    accessibilityRole="radio"
                    accessibilityState={{ selected }}
                    onPress={() => setFilter(f.value)}
                    android_ripple={
                      Platform.OS === 'android' ? { color: colors.secondary } : undefined
                    }
                    style={({ pressed }) => [
                      isDark && !selected && {
                        borderColor: 'rgba(255, 255, 255, 0.18)',
                        borderTopColor: 'rgba(255, 255, 255, 0.32)',
                        ...(Platform.OS === 'web'
                          ? ({ backdropFilter: 'blur(20px) saturate(140%)', WebkitBackdropFilter: 'blur(20px) saturate(140%)' } as object)
                          : null),
                      },
                      isDark && selected && {
                        borderColor: 'rgba(214, 255, 240, 0.45)',
                      },
                      pressed && { opacity: 0.8 },
                    ]}
                    className={cn(
                      'min-h-12 flex-row items-center justify-center gap-1.5 overflow-hidden border px-3.5',
                      isDark ? 'rounded-full' : 'rounded-lg',
                      selected
                        ? isDark
                          ? 'bg-transparent'
                          : 'border-primary bg-primary'
                        : isDark
                          ? 'bg-transparent'
                          : 'border-input bg-card'
                    )}
                  >
                    {isDark && selected ? <AuroraEmeraldPillFill /> : null}
                    {isDark && !selected ? <GlassBlurFill /> : null}
                    <View
                      style={isDark ? { position: 'relative', zIndex: 1 } : undefined}
                      className="flex-row items-center gap-1.5"
                    >
                      {isDark && !selected ? (
                        <View
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            f.value === 'mine'
                              ? 'bg-primary'
                              : f.value === 'unclaimed'
                                ? 'bg-owed'
                                : 'bg-muted-foreground'
                          )}
                        />
                      ) : null}
                      <Text
                        variant="label"
                        style={isDark && selected ? { color: '#FFFFFF', fontWeight: '600' } : undefined}
                        className={
                          selected
                            ? isDark
                              ? ''
                              : 'text-primary-foreground'
                            : 'text-foreground'
                        }
                      >
                        {f.label} ({counts[f.value]})
                      </Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>

            {isEnded ? (
              <StatusBanner
                tone="info"
                title="Trip has ended"
                message="The checklist is read-only. Ask a trip admin to reopen the trip to make changes."
              />
            ) : null}

            {isOffline ? (
              <StatusBanner
                tone="owed"
                title="You are offline"
                message="Changes are saved on this phone and will sync automatically when you reconnect."
              />
            ) : null}

            {bannerError ? (
              <StatusBanner
                tone="destructive"
                title="Checklist update failed"
                message={bannerError}
              />
            ) : null}

            {itemsQuery.isError && allItems.length === 0 ? (
              <StatusBanner
                tone="destructive"
                title="Could not load checklist"
                message={normalizeError(itemsQuery.error, { isOffline }).userMessage}
                actionLabel="Retry"
                onAction={() => void itemsQuery.refetch()}
                actionLoading={itemsQuery.isFetching}
              />
            ) : null}
          </View>
        }
        ListEmptyComponent={
          itemsQuery.isLoading ? (
            <Card>
              <CardContent className="gap-3 py-2">
                <View className="h-5 w-40 rounded bg-muted" />
                <View className="h-4 w-2/3 rounded bg-muted" />
              </CardContent>
            </Card>
          ) : itemsQuery.isError ? undefined : (
            <Card>
              <CardHeader>
                <Text variant="heading">
                  {filter === 'all'
                    ? 'Checklist is empty'
                    : filter === 'mine'
                      ? 'Nothing assigned to you'
                      : 'Everything is claimed'}
                </Text>
                <Text variant="muted">
                  {filter === 'all'
                    ? 'Add shared gear, food, or essentials so everyone knows what to bring.'
                    : filter === 'mine'
                      ? 'Tap "I\'ll bring it" on any unclaimed item to take responsibility for it.'
                      : 'Great — every item on the list has someone bringing it.'}
                </Text>
              </CardHeader>
              {filter === 'all' && !isEnded ? (
                <CardContent>
                  <Button label="+ Add first item" onPress={onOpenAddModal} />
                </CardContent>
              ) : undefined}
            </Card>
          )
        }
      />

      {/* 5-second Undo toast bar */}
      {undoItem ? (
        <View
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="mx-4 mb-3 flex-row items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-2.5"
        >
          <Text variant="label" className="flex-1">
            Deleted {undoItem.name}
          </Text>
          <Button
            label="Undo"
            variant="outline"
            loading={restoreMutation.isPending}
            onPress={handleUndoDelete}
          />
        </View>
      ) : null}

      <AddChecklistItemModal
        visible={addModalOpen}
        tripId={tripId}
        members={members}
        isOffline={isOffline}
        onClose={onCloseAddModal}
        onCreated={(created) => {
          onCloseAddModal();
          if (isLocalEntityId(created.id)) {
            return;
          }
          queryClient.setQueryData<ChecklistItemRow[]>(
            checklistQueryKeys.items(tripId),
            (old) => {
              const list = old ?? [];
              if (list.some((i) => i.id === created.id)) return list;
              return [created, ...list];
            }
          );
        }}
      />

      {editingItem ? (
        <EditChecklistItemModal
          key={editingItem.id}
          item={editingItem}
          members={members}
          isOffline={isOffline}
          onClose={() => setEditingItem(null)}
          onSavePatch={async (itemId, patch) => {
            if (isOffline || isLocalEntityId(itemId)) {
              await enqueue({
                tripId,
                entityType: 'checklist_item',
                entityId: itemId,
                action: 'update',
                expectedVersion: editingItem.version ?? 1,
                payload: { patch },
              });
              return;
            }
            await updateMutation.mutateAsync({ itemId, patch, isOffline });
          }}
          onDelete={handleDelete}
        />
      ) : null}
    </View>
  );
}

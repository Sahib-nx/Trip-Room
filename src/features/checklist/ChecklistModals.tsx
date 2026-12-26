import { useState } from 'react';
import {
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { StatusBanner } from '@/components/StatusBanner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Text } from '@/components/ui/text';
import type { TripMemberView } from '@/features/trips/tripsApi';
import { useTrackUnsavedChanges } from '@/features/updates/UpdateGuardContext';
import { useAppTheme } from '@/hooks/useAppTheme';
import { normalizeError } from '@/lib/errors';
import { cn } from '@/lib/utils';
import type { ChecklistItemRow, ChecklistItemStatus } from '@/types/database';
import { useOfflineQueue } from '@/features/offline/OfflineQueueProvider';
import { makeLocalEntityId } from '@/features/offline/offlineQueueLogic';
import { generateClientRequestId } from '@/features/expenses/expensesApi';
import { useChecklistItemEvents } from './useChecklist';
import {
  buildChecklistPatch,
  CHECKLIST_STATUS_OPTIONS,
  validateChecklistName,
  validateChecklistQuantity,
} from './validation';

export interface AddChecklistItemModalProps {
  visible: boolean;
  tripId: string;
  members: TripMemberView[];
  isOffline: boolean;
  onClose: () => void;
  onCreated: (item: ChecklistItemRow) => void;
}

export function AddChecklistItemModal({
  visible,
  tripId,
  members,
  isOffline,
  onClose,
  onCreated,
}: AddChecklistItemModalProps) {
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const { enqueue } = useOfflineQueue();

  const [name, setName] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [assignedTo, setAssignedTo] = useState<string | null>(null);
  const [nameError, setNameError] = useState<string | null>(null);
  const [qtyError, setQtyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  useTrackUnsavedChanges('checklist-add', visible && Boolean(name.trim() || quantity !== '1'));

  function resetAndClose() {
    if (isSaving) return;
    setName('');
    setQuantity('1');
    setAssignedTo(null);
    setNameError(null);
    setQtyError(null);
    setFormError(null);
    onClose();
  }

  async function handleSave() {
    if (isSaving) return;
    const nErr = validateChecklistName(name);
    const qErr = validateChecklistQuantity(quantity);
    setNameError(nErr);
    setQtyError(qErr);
    setFormError(null);
    if (nErr || qErr) return;

    setIsSaving(true);
    try {
      if (isOffline) {
        const reqId = generateClientRequestId('chk');
        const localId = makeLocalEntityId(reqId);
        const nowIso = new Date().toISOString();
        const effectiveStatus: ChecklistItemStatus = assignedTo ? 'claimed' : 'needed';
        await enqueue({
          tripId,
          entityType: 'checklist_item',
          entityId: localId,
          action: 'create',
          clientRequestId: reqId,
          payload: {
            name: name.trim(),
            quantity: Number(quantity.trim()),
            assignedTo,
            status: effectiveStatus,
          },
        });
        setName('');
        setQuantity('1');
        setAssignedTo(null);
        onCreated({
          id: localId,
          trip_id: tripId,
          name: name.trim(),
          quantity: Number(quantity.trim()),
          assigned_to: assignedTo,
          status: effectiveStatus,
          created_by: '',
          updated_by: '',
          client_request_id: reqId,
          version: 1,
          deleted_at: null,
          deleted_by: null,
          created_at: nowIso,
          updated_at: nowIso,
        });
        return;
      }

      const { createChecklistItem } = await import('./checklistApi');
      const created = await createChecklistItem({
        tripId,
        name,
        quantity: Number(quantity.trim()),
        assignedTo,
        status: assignedTo ? 'claimed' : 'needed',
        isOffline,
      });
      setName('');
      setQuantity('1');
      setAssignedTo(null);
      onCreated(created);
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={resetAndClose}
    >
      <KeyboardAvoidingView
        className="flex-1 justify-end bg-black/50"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[90%] gap-4 rounded-t-3xl border-t border-border bg-card px-5 pt-5"
        >
          <Text variant="heading">Add checklist item</Text>

          {formError ? (
            <StatusBanner tone="destructive" title="Could not add item" message={formError} />
          ) : null}

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 pb-2">
            <Input
              label="Item name"
              value={name}
              onChangeText={(val) => {
                setName(val);
                if (nameError) setNameError(null);
              }}
              onBlur={() => setNameError(validateChecklistName(name))}
              maxLength={80}
              placeholder="e.g. Sleeping bag"
              error={nameError}
              editable={!isSaving}
            />

            <Input
              label="Quantity"
              value={quantity}
              onChangeText={(val) => {
                setQuantity(val.replace(/[^\d]/g, ''));
                if (qtyError) setQtyError(null);
              }}
              onBlur={() => setQtyError(validateChecklistQuantity(quantity))}
              keyboardType="number-pad"
              maxLength={4}
              error={qtyError}
              editable={!isSaving}
            />

            <View className="gap-2">
              <Text variant="label">Assign to (optional)</Text>
              <View className="flex-row flex-wrap gap-2">
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected: assignedTo === null }}
                  onPress={() => setAssignedTo(null)}
                  android_ripple={
                    Platform.OS === 'android' ? { color: colors.secondary } : undefined
                  }
                  className={cn(
                    'min-h-12 items-center justify-center rounded-lg border px-3.5',
                    assignedTo === null
                      ? 'border-primary bg-primary'
                      : 'border-input bg-card'
                  )}
                >
                  <Text
                    variant="label"
                    className={
                      assignedTo === null ? 'text-primary-foreground' : 'text-foreground'
                    }
                  >
                    Unassigned
                  </Text>
                </Pressable>

                {members.map((member) => {
                  const selected = assignedTo === member.user_id;
                  return (
                    <Pressable
                      key={member.user_id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => setAssignedTo(member.user_id)}
                      android_ripple={
                        Platform.OS === 'android' ? { color: colors.secondary } : undefined
                      }
                      className={cn(
                        'min-h-12 items-center justify-center rounded-lg border px-3.5',
                        selected ? 'border-primary bg-primary' : 'border-input bg-card'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {member.display_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          </ScrollView>

          <View className="gap-2">
            <Button
              label={isSaving ? 'Adding...' : isOffline ? 'Save offline' : 'Add item'}
              size="lg"
              loading={isSaving}
              onPress={handleSave}
            />
            <Button
              label="Cancel"
              variant="secondary"
              disabled={isSaving}
              onPress={resetAndClose}
            />
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

export interface EditChecklistItemModalProps {
  item: ChecklistItemRow;
  members: TripMemberView[];
  isOffline: boolean;
  onClose: () => void;
  onSavePatch: (
    itemId: string,
    patch: Partial<Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>>
  ) => Promise<void>;
  onDelete: (item: ChecklistItemRow) => void;
}

export function EditChecklistItemModal({
  item,
  members,
  isOffline,
  onClose,
  onSavePatch,
  onDelete,
}: EditChecklistItemModalProps) {
  const insets = useSafeAreaInsets();
  const { colors } = useAppTheme();
  const eventsQuery = useChecklistItemEvents(item.id.startsWith('local:') ? null : item.id);

  const [name, setName] = useState(item.name);
  const [quantity, setQuantity] = useState(String(item.quantity));
  const [assignedTo, setAssignedTo] = useState<string | null>(item.assigned_to);
  const [status, setStatus] = useState<ChecklistItemStatus>(item.status);
  const [nameError, setNameError] = useState<string | null>(null);
  const [qtyError, setQtyError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const effectiveStatus: ChecklistItemStatus = assignedTo === null ? 'needed' : status;
  const isDirty =
    name.trim() !== item.name ||
    quantity.trim() !== String(item.quantity) ||
    assignedTo !== item.assigned_to ||
    effectiveStatus !== item.status;

  useTrackUnsavedChanges('checklist-edit', isDirty);

  async function handleSave() {
    if (isSaving) return;
    const nErr = validateChecklistName(name);
    const qErr = validateChecklistQuantity(quantity);
    setNameError(nErr);
    setQtyError(qErr);
    setFormError(null);
    if (nErr || qErr) return;

    const patch = buildChecklistPatch(item, {
      name,
      quantity: Number(quantity.trim()),
      assigned_to: assignedTo,
      status: effectiveStatus,
    });

    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    setIsSaving(true);
    try {
      await onSavePatch(item.id, patch);
      onClose();
    } catch (err) {
      setFormError(normalizeError(err, { isOffline }).userMessage);
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Modal
      visible
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={isSaving ? undefined : onClose}
    >
      <KeyboardAvoidingView
        className="flex-1 justify-end bg-black/50"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View
          accessibilityViewIsModal
          style={{ paddingBottom: Math.max(insets.bottom, 16) }}
          className="max-h-[90%] gap-4 rounded-t-3xl border-t border-border bg-card px-5 pt-5"
        >
          <Text variant="heading">Edit item</Text>

          {formError ? (
            <StatusBanner tone="destructive" title="Could not save" message={formError} />
          ) : null}

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 pb-2">
            <Input
              label="Item name"
              value={name}
              onChangeText={(val) => {
                setName(val);
                if (nameError) setNameError(null);
              }}
              onBlur={() => setNameError(validateChecklistName(name))}
              maxLength={80}
              error={nameError}
              editable={!isSaving}
            />

            <Input
              label="Quantity"
              value={quantity}
              onChangeText={(val) => {
                setQuantity(val.replace(/[^\d]/g, ''));
                if (qtyError) setQtyError(null);
              }}
              onBlur={() => setQtyError(validateChecklistQuantity(quantity))}
              keyboardType="number-pad"
              maxLength={4}
              error={qtyError}
              editable={!isSaving}
            />

            <View className="gap-2">
              <Text variant="label">Assigned member</Text>
              <View className="flex-row flex-wrap gap-2">
                <Pressable
                  accessibilityRole="radio"
                  accessibilityState={{ selected: assignedTo === null }}
                  onPress={() => {
                    setAssignedTo(null);
                    setStatus('needed');
                  }}
                  android_ripple={
                    Platform.OS === 'android' ? { color: colors.secondary } : undefined
                  }
                  className={cn(
                    'min-h-12 items-center justify-center rounded-lg border px-3.5',
                    assignedTo === null
                      ? 'border-primary bg-primary'
                      : 'border-input bg-card'
                  )}
                >
                  <Text
                    variant="label"
                    className={
                      assignedTo === null ? 'text-primary-foreground' : 'text-foreground'
                    }
                  >
                    Unassigned
                  </Text>
                </Pressable>
                {members.map((member) => {
                  const selected = assignedTo === member.user_id;
                  return (
                    <Pressable
                      key={member.user_id}
                      accessibilityRole="radio"
                      accessibilityState={{ selected }}
                      onPress={() => {
                        setAssignedTo(member.user_id);
                        if (status === 'needed') setStatus('claimed');
                      }}
                      android_ripple={
                        Platform.OS === 'android' ? { color: colors.secondary } : undefined
                      }
                      className={cn(
                        'min-h-12 items-center justify-center rounded-lg border px-3.5',
                        selected ? 'border-primary bg-primary' : 'border-input bg-card'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {member.display_name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            <View className="gap-2">
              <Text variant="label">Status</Text>
              <View className="flex-row gap-2 rounded-lg bg-muted p-1">
                {CHECKLIST_STATUS_OPTIONS.map((opt) => {
                  const selected = effectiveStatus === opt.value;
                  const locked = assignedTo === null && opt.value !== 'needed';
                  return (
                    <Pressable
                      key={opt.value}
                      accessibilityRole="radio"
                      accessibilityState={{ selected, disabled: locked }}
                      disabled={locked}
                      onPress={() => setStatus(opt.value)}
                      className={cn(
                        'min-h-12 flex-1 items-center justify-center rounded-md px-2',
                        selected ? 'bg-primary' : 'bg-transparent',
                        locked && 'opacity-40'
                      )}
                    >
                      <Text
                        variant="label"
                        className={selected ? 'text-primary-foreground' : 'text-foreground'}
                      >
                        {opt.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {assignedTo === null ? (
                <Text variant="muted">Assign a member to mark this item claimed or packed.</Text>
              ) : null}
            </View>

            {/* Recent activity (who changed what) */}
            <View className="gap-2 border-t border-border pt-3">
              <Text variant="label">Recent activity</Text>
              {eventsQuery.isLoading ? (
                <Text variant="muted">Loading history...</Text>
              ) : eventsQuery.isError ? (
                <Text variant="muted">Could not load activity right now.</Text>
              ) : (eventsQuery.data ?? []).length === 0 ? (
                <Text variant="muted">No activity recorded yet.</Text>
              ) : (
                (eventsQuery.data ?? []).map((ev) => (
                  <View key={ev.id} className="gap-0.5 border-b border-border pb-2">
                    <Text className="text-sm leading-5 text-foreground">
                      <Text variant="label">{ev.actorName}: </Text>
                      {ev.summary}
                    </Text>
                    <Text variant="muted">
                      {new Date(ev.created_at).toLocaleString()}
                    </Text>
                  </View>
                ))
              )}
            </View>
          </ScrollView>

          <View className="gap-2">
            <Button
              label={isSaving ? 'Saving...' : isOffline ? 'Save offline' : 'Save changes'}
              size="lg"
              loading={isSaving}
              onPress={handleSave}
            />
            <View className="flex-row gap-2">
              <Button
                label="Delete"
                variant="destructive"
                disabled={isSaving}
                onPress={() => onDelete(item)}
                className="flex-1"
              />
              <Button
                label="Cancel"
                variant="secondary"
                disabled={isSaving}
                onPress={onClose}
                className="flex-1"
              />
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

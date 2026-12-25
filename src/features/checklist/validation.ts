import type { ChecklistItemRow, ChecklistItemStatus } from '@/types/database';

export const CHECKLIST_NAME_MAX_LENGTH = 80;
export const CHECKLIST_MAX_QUANTITY = 9999;

export type ChecklistFilter = 'all' | 'mine' | 'unclaimed';

export const CHECKLIST_STATUS_OPTIONS: readonly {
  value: ChecklistItemStatus;
  label: string;
}[] = [
  { value: 'needed', label: 'Needed' },
  { value: 'claimed', label: 'Claimed' },
  { value: 'packed', label: 'Packed' },
];

export function validateChecklistName(raw: string): string | null {
  const value = raw.trim();
  if (!value) return 'Enter an item name.';
  if (value.length > CHECKLIST_NAME_MAX_LENGTH) {
    return `Item name must be ${CHECKLIST_NAME_MAX_LENGTH} characters or fewer.`;
  }
  return null;
}

export function validateChecklistQuantity(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return 'Enter a quantity.';
  if (!/^\d+$/.test(trimmed)) return 'Quantity must be a whole number.';
  const num = Number(trimmed);
  if (!Number.isInteger(num) || num < 1 || num > CHECKLIST_MAX_QUANTITY) {
    return `Quantity must be between 1 and ${CHECKLIST_MAX_QUANTITY}.`;
  }
  return null;
}

export function formatChecklistStatus(status: ChecklistItemStatus): string {
  if (status === 'packed') return 'Packed';
  if (status === 'claimed') return 'Claimed';
  return 'Needed';
}

/**
 * Builds a minimal partial-update payload containing ONLY the fields the user actually changed,
 * so two members editing different fields concurrently never overwrite each other.
 * Also enforces the unassigned => needed consistency invariant.
 */
export function buildChecklistPatch(
  original: Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>,
  next: {
    name: string;
    quantity: number;
    assigned_to: string | null;
    status: ChecklistItemStatus;
  }
): Partial<Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>> {
  const patch: Partial<Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>> =
    {};

  const cleanName = next.name.trim();
  if (cleanName !== original.name) {
    patch.name = cleanName;
  }
  if (next.quantity !== original.quantity) {
    patch.quantity = next.quantity;
  }
  if (next.assigned_to !== original.assigned_to) {
    patch.assigned_to = next.assigned_to;
  }

  const effectiveStatus: ChecklistItemStatus =
    next.assigned_to === null ? 'needed' : next.status;
  if (effectiveStatus !== original.status) {
    patch.status = effectiveStatus;
  }

  return patch;
}

export function filterChecklistItems(
  items: readonly ChecklistItemRow[],
  filter: ChecklistFilter,
  userId: string | null
): ChecklistItemRow[] {
  if (filter === 'mine') {
    return items.filter((item) => Boolean(userId) && item.assigned_to === userId);
  }
  if (filter === 'unclaimed') {
    return items.filter((item) => item.assigned_to === null);
  }
  return [...items];
}

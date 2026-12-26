import type {
  ChecklistItemRow,
  ChecklistItemStatus,
  ExpensePaymentSource,
  ExpenseSplitMode,
  KittyContributionRow,
} from '@/types/database';
import type { ExpenseSnapshot, ExpenseWithSplits, KittySnapshot } from '../expenses/expensesApi';
import type { SplitEntry } from '../expenses/money';

export type OfflineEntityType = 'checklist_item' | 'expense' | 'kitty_contribution';

export type OfflineActionType = 'create' | 'update' | 'claim' | 'delete' | 'restore';

export type OfflineEntryStatus = 'pending' | 'conflict' | 'failed';

export type ChecklistCreatePayload = {
  name: string;
  quantity: number;
  assignedTo: string | null;
  status: ChecklistItemStatus;
};

export type ChecklistUpdatePayload = {
  patch: Partial<Pick<ChecklistItemRow, 'name' | 'quantity' | 'assigned_to' | 'status'>>;
};

export type ExpenseWritePayload = {
  title: string;
  amountPaise: number;
  paymentSource: ExpensePaymentSource;
  paidBy: string | null;
  kittyHolderId: string | null;
  expenseDate: string;
  splitMode: ExpenseSplitMode;
  isPersonal: boolean;
  splits: SplitEntry[];
};

export type KittyWritePayload = {
  contributorId: string;
  holderId: string;
  amountPaise: number;
  contributionDate: string;
  note: string;
};

export type OfflineQueuePayload =
  | ChecklistCreatePayload
  | ChecklistUpdatePayload
  | ExpenseWritePayload
  | KittyWritePayload
  | Record<string, never>;

export type OfflineLatestSnapshot =
  | ChecklistItemRow
  | ExpenseSnapshot
  | KittySnapshot
  | null;

export interface OfflineQueueEntry {
  id: string;
  seq: number;
  userId: string;
  tripId: string;
  entityType: OfflineEntityType;
  entityId: string; // UUID on server, or `local:<clientRequestId>` for offline creates
  action: OfflineActionType;
  clientRequestId: string | null;
  expectedVersion: number | null;
  payload: OfflineQueuePayload;
  status: OfflineEntryStatus;
  errorCode: string | null;
  errorMessage: string | null;
  latestServer: OfflineLatestSnapshot;
  createdAt: number;
  updatedAt: number;
}

export interface NewOfflineQueueEntryInput {
  tripId: string;
  entityType: OfflineEntityType;
  entityId: string;
  action: OfflineActionType;
  clientRequestId?: string | null;
  expectedVersion?: number | null;
  payload: OfflineQueuePayload;
}

export interface OfflineIdMap {
  [localId: string]: string; // local:<clientRequestId> -> server UUID
}

export interface TripQueueCounts {
  pending: number;
  conflict: number;
  failed: number;
  total: number;
  financeUnsynced: number;
  checklistUnsynced: number;
}

export type ItemSyncState = 'pending' | 'conflict' | 'failed';

export type OverlaidChecklistItem = ChecklistItemRow & {
  _syncState?: ItemSyncState;
  _queueEntryId?: string;
};

export type OverlaidExpenseItem = ExpenseWithSplits & {
  _syncState?: ItemSyncState;
  _queueEntryId?: string;
};

export type OverlaidKittyItem = KittyContributionRow & {
  _syncState?: ItemSyncState;
  _queueEntryId?: string;
};

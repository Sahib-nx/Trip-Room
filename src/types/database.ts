export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type TripType = 'trip' | 'trek' | 'camp';
export type TripSplitStyle = 'equal_all' | 'per_expense';
export type TripMemberRole = 'admin' | 'member';
export type TripInvitationStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';
export type ChecklistItemStatus = 'needed' | 'claimed' | 'packed';
export type ExpensePaymentSource = 'member' | 'kitty';
export type ExpenseSplitMode = 'equal' | 'custom';
export type FinanceEntityType = 'expense' | 'kitty_contribution' | 'settlement';
export type FinanceHistoryAction =
  | 'created'
  | 'updated'
  | 'deleted'
  | 'restored'
  | 'confirmed'
  | 'rejected'
  | 'cancelled';
export type SettlementStatus = 'pending' | 'confirmed' | 'rejected' | 'cancelled';

export type SettlementRow = {
  id: string;
  trip_id: string;
  from_user_id: string;
  to_user_id: string;
  amount_paise: number;
  status: SettlementStatus;
  note: string | null;
  related_expense_id: string | null;
  client_request_id: string | null;
  created_by: string;
  responded_by: string | null;
  responded_at: string | null;
  created_at: string;
  updated_at: string;
};

export type ExpenseRow = {
  id: string;
  trip_id: string;
  title: string;
  amount_paise: number;
  payment_source: ExpensePaymentSource;
  paid_by: string | null;
  kitty_holder_id: string | null;
  expense_date: string;
  split_mode: ExpenseSplitMode;
  is_personal: boolean;
  client_request_id: string | null;
  version: number;
  deleted_at: string | null;
  deleted_by: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

export type ExpenseSplitRow = {
  expense_id: string;
  trip_id: string;
  user_id: string;
  amount_paise: number;
};

export type KittyContributionRow = {
  id: string;
  trip_id: string;
  contributor_id: string;
  holder_id: string;
  amount_paise: number;
  contribution_date: string;
  note: string | null;
  client_request_id: string | null;
  version: number;
  deleted_at: string | null;
  deleted_by: string | null;
  created_by: string;
  updated_by: string;
  created_at: string;
  updated_at: string;
};

export type FinanceHistoryRow = {
  id: number;
  trip_id: string;
  entity_type: FinanceEntityType;
  entity_id: string;
  action: FinanceHistoryAction;
  actor_id: string;
  actor_name: string;
  old_value: Json | null;
  new_value: Json | null;
  created_at: string;
};
export type ChecklistEventAction =
  | 'created'
  | 'updated'
  | 'claimed'
  | 'assigned'
  | 'status_changed'
  | 'deleted'
  | 'restored';

export type ChecklistItemRow = {
  id: string;
  trip_id: string;
  name: string;
  quantity: number;
  assigned_to: string | null;
  status: ChecklistItemStatus;
  created_by: string;
  updated_by: string;
  client_request_id: string | null;
  version: number;
  deleted_at: string | null;
  deleted_by: string | null;
  created_at: string;
  updated_at: string;
};

export type ChecklistItemEventRow = {
  id: number;
  trip_id: string;
  item_id: string;
  actor_id: string;
  action: ChecklistEventAction;
  summary: string;
  changes: Json;
  created_at: string;
};

export type ProfileRow = {
  id: string;
  username: string;
  display_name: string;
  avatar_path: string | null;
  created_at: string;
  updated_at: string;
};

export type UserPrivateDetailsRow = {
  user_id: string;
  upi_id: string | null;
  updated_at: string;
};

export type TripRow = {
  id: string;
  name: string;
  trip_type: TripType;
  start_date: string;
  end_date: string;
  created_by: string;
  split_style: TripSplitStyle;
  ended_at: string | null;
  ended_by: string | null;
  created_at: string;
  updated_at: string;
};

export type TripMemberRow = {
  trip_id: string;
  user_id: string;
  role: TripMemberRole;
  joined_at: string;
};

export type TripInvitationRow = {
  id: string;
  trip_id: string;
  inviter_id: string;
  invitee_id: string;
  status: TripInvitationStatus;
  created_at: string;
  responded_at: string | null;
};

export type TripInviteLinkRow = {
  trip_id: string;
  token: string;
  short_code: string;
  expires_at: string;
  created_by: string;
  updated_at: string;
};

export type UserSearchResult = {
  id: string;
  username: string;
  display_name: string;
  avatar_path: string | null;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: {
          id: string;
          username: string;
          display_name: string;
          avatar_path?: string | null;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          username?: string;
          display_name?: string;
          avatar_path?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      user_private_details: {
        Row: UserPrivateDetailsRow;
        Insert: {
          user_id: string;
          upi_id?: string | null;
          updated_at?: string;
        };
        Update: {
          user_id?: string;
          upi_id?: string | null;
          updated_at?: string;
        };
        Relationships: [];
      };
      trips: {
        Row: TripRow;
        Insert: {
          id?: string;
          name: string;
          trip_type: TripType;
          start_date: string;
          end_date: string;
          created_by: string;
        };
        Update: {
          name?: string;
          trip_type?: TripType;
          start_date?: string;
          end_date?: string;
        };
        Relationships: [];
      };
      trip_members: {
        Row: TripMemberRow;
        Insert: {
          trip_id: string;
          user_id: string;
          role?: TripMemberRole;
        };
        Update: {
          role?: TripMemberRole;
        };
        Relationships: [
          {
            foreignKeyName: 'trip_members_trip_id_fkey';
            columns: ['trip_id'];
            isOneToOne: false;
            referencedRelation: 'trips';
            referencedColumns: ['id'];
          },
        ];
      };
      trip_invitations: {
        Row: TripInvitationRow;
        Insert: {
          id?: string;
          trip_id: string;
          inviter_id: string;
          invitee_id: string;
          status?: TripInvitationStatus;
        };
        Update: {
          status?: TripInvitationStatus;
          responded_at?: string | null;
        };
        Relationships: [];
      };
      trip_invite_links: {
        Row: TripInviteLinkRow;
        Insert: {
          trip_id: string;
          token: string;
          short_code: string;
          expires_at: string;
          created_by: string;
        };
        Update: {
          token?: string;
          short_code?: string;
          expires_at?: string;
          created_by?: string;
        };
        Relationships: [];
      };
      invite_code_attempts: {
        Row: {
          id: number;
          user_id: string;
          attempted_at: string;
        };
        Insert: {
          user_id: string;
          attempted_at?: string;
        };
        Update: {
          attempted_at?: string;
        };
        Relationships: [];
      };
      checklist_items: {
        Row: ChecklistItemRow;
        Insert: {
          id?: string;
          trip_id: string;
          name: string;
          quantity?: number;
          assigned_to?: string | null;
          status?: ChecklistItemStatus;
          created_by?: string;
          updated_by?: string;
          deleted_at?: string | null;
        };
        Update: {
          name?: string;
          quantity?: number;
          assigned_to?: string | null;
          status?: ChecklistItemStatus;
          deleted_at?: string | null;
          updated_by?: string;
        };
        Relationships: [];
      };
      checklist_item_events: {
        Row: ChecklistItemEventRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      expenses: {
        Row: ExpenseRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      expense_splits: {
        Row: ExpenseSplitRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      kitty_contributions: {
        Row: KittyContributionRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      finance_history: {
        Row: FinanceHistoryRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
      settlements: {
        Row: SettlementRow;
        Insert: never;
        Update: never;
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      create_trip: {
        Args: {
          p_name: string;
          p_trip_type: string;
          p_start_date: string;
          p_end_date: string;
          p_split_style?: string;
        };
        Returns: TripRow;
      };
      set_trip_split_style: {
        Args: {
          p_trip_id: string;
          p_split_style: string;
        };
        Returns: Json;
      };
      search_users_by_username: {
        Args: { p_prefix: string };
        Returns: UserSearchResult[];
      };
      respond_to_trip_invitation: {
        Args: { p_invitation_id: string; p_accept: boolean };
        Returns: string;
      };
      reset_trip_invite_link: {
        Args: { p_trip_id: string; p_expires_in_hours?: number };
        Returns: TripInviteLinkRow;
      };
      get_invite_preview_by_token: {
        Args: { p_token: string };
        Returns: Json;
      };
      join_trip_by_invite_token: {
        Args: { p_token: string };
        Returns: Json;
      };
      join_trip_by_invite_code: {
        Args: { p_code: string };
        Returns: Json;
      };
      promote_trip_member_to_admin: {
        Args: { p_trip_id: string; p_user_id: string };
        Returns: undefined;
      };
      remove_trip_member: {
        Args: { p_trip_id: string; p_user_id: string };
        Returns: Json;
      };
      leave_trip: {
        Args: { p_trip_id: string };
        Returns: Json;
      };
      delete_trip: {
        Args: { p_trip_id: string };
        Returns: Json;
      };
      transfer_admin_and_leave_trip: {
        Args: { p_trip_id: string; p_new_admin_id: string };
        Returns: Json;
      };
      claim_checklist_item: {
        Args: { p_item_id: string };
        Returns: Json;
      };
      create_checklist_item_idempotent: {
        Args: {
          p_trip_id: string;
          p_name: string;
          p_quantity: number;
          p_assigned_to: string | null;
          p_status: string;
          p_client_request_id?: string | null;
        };
        Returns: Json;
      };
      update_checklist_item_checked: {
        Args: {
          p_item_id: string;
          p_expected_version: number;
          p_patch: Json;
        };
        Returns: Json;
      };
      delete_checklist_item_checked: {
        Args: { p_item_id: string; p_expected_version: number };
        Returns: Json;
      };
      restore_checklist_item_checked: {
        Args: { p_item_id: string; p_expected_version: number };
        Returns: Json;
      };
      create_expense: {
        Args: {
          p_trip_id: string;
          p_title: string;
          p_amount_paise: number;
          p_payment_source: string;
          p_paid_by: string | null;
          p_kitty_holder_id: string | null;
          p_expense_date: string;
          p_split_mode: string;
          p_splits: Json;
          p_client_request_id?: string | null;
          p_is_personal?: boolean;
        };
        Returns: Json;
      };
      update_expense: {
        Args: {
          p_expense_id: string;
          p_expected_version: number;
          p_title: string;
          p_amount_paise: number;
          p_payment_source: string;
          p_paid_by: string | null;
          p_kitty_holder_id: string | null;
          p_expense_date: string;
          p_split_mode: string;
          p_splits: Json;
          p_is_personal?: boolean | null;
        };
        Returns: Json;
      };
      delete_expense: {
        Args: { p_expense_id: string; p_expected_version: number };
        Returns: Json;
      };
      restore_expense: {
        Args: { p_expense_id: string; p_expected_version: number };
        Returns: Json;
      };
      create_kitty_contribution: {
        Args: {
          p_trip_id: string;
          p_contributor_id: string;
          p_holder_id: string;
          p_amount_paise: number;
          p_contribution_date: string;
          p_note?: string | null;
          p_client_request_id?: string | null;
        };
        Returns: Json;
      };
      update_kitty_contribution: {
        Args: {
          p_contribution_id: string;
          p_expected_version: number;
          p_contributor_id: string;
          p_holder_id: string;
          p_amount_paise: number;
          p_contribution_date: string;
          p_note?: string | null;
        };
        Returns: Json;
      };
      delete_kitty_contribution: {
        Args: { p_contribution_id: string; p_expected_version: number };
        Returns: Json;
      };
      restore_kitty_contribution: {
        Args: { p_contribution_id: string; p_expected_version: number };
        Returns: Json;
      };
      end_trip: {
        Args: { p_trip_id: string };
        Returns: Json;
      };
      reopen_trip: {
        Args: { p_trip_id: string };
        Returns: Json;
      };
      get_member_net_balance_paise: {
        Args: { p_trip_id: string; p_user_id: string };
        Returns: number;
      };
      record_settlement_payment: {
        Args: {
          p_trip_id: string;
          p_to_user_id: string;
          p_amount_paise: number;
          p_note?: string | null;
          p_client_request_id?: string | null;
        };
        Returns: Json;
      };
      record_settlement_received: {
        Args: {
          p_trip_id: string;
          p_from_user_id: string;
          p_amount_paise: number;
          p_note?: string | null;
          p_client_request_id?: string | null;
          p_related_expense_id?: string | null;
        };
        Returns: Json;
      };
      cancel_recorded_cash_settlement: {
        Args: { p_settlement_id: string };
        Returns: Json;
      };
      respond_to_settlement: {
        Args: { p_settlement_id: string; p_confirm: boolean };
        Returns: Json;
      };
      cancel_settlement: {
        Args: { p_settlement_id: string };
        Returns: Json;
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};

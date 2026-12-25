export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

export type TripType = 'trip' | 'trek' | 'camp';
export type TripMemberRole = 'admin' | 'member';
export type TripInvitationStatus = 'pending' | 'accepted' | 'declined' | 'cancelled';
export type ChecklistItemStatus = 'needed' | 'claimed' | 'packed';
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
        Relationships: [];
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
        };
        Returns: TripRow;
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
      leave_trip: {
        Args: { p_trip_id: string };
        Returns: Json;
      };
      claim_checklist_item: {
        Args: { p_item_id: string };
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

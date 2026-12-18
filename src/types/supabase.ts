export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      achievements: {
        Row: {
          achievement: string
          athlete_id: string | null
          id: number
        }
        Insert: {
          achievement: string
          athlete_id?: string | null
          id?: number
        }
        Update: {
          achievement?: string
          athlete_id?: string | null
          id?: number
        }
        Relationships: [
          {
            foreignKeyName: "achievements_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      activities: {
        Row: {
          category: string
          created_at: string | null
          date: string
          description: string | null
          id: string
          image_url: string | null
          title: string
          updated_at: string | null
        }
        Insert: {
          category: string
          created_at?: string | null
          date: string
          description?: string | null
          id?: string
          image_url?: string | null
          title: string
          updated_at?: string | null
        }
        Update: {
          category?: string
          created_at?: string | null
          date?: string
          description?: string | null
          id?: string
          image_url?: string | null
          title?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      admin_audit_logs: {
        Row: {
          action: string
          actor_email: string
          actor_id: string | null
          created_at: string
          details: Json
          id: string
          ip_address: string | null
          target_email: string | null
          target_user_id: string | null
          user_agent: string | null
        }
        Insert: {
          action: string
          actor_email: string
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          ip_address?: string | null
          target_email?: string | null
          target_user_id?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          actor_email?: string
          actor_id?: string | null
          created_at?: string
          details?: Json
          id?: string
          ip_address?: string | null
          target_email?: string | null
          target_user_id?: string | null
          user_agent?: string | null
        }
        Relationships: []
      }
      profiles: {
        Row: {
          avatar_url: string | null
          can_manage_election_codes: boolean
          created_at: string | null
          created_by: string | null
          email: string
          full_name: string | null
          id: string
          is_active: boolean
          must_change_password: boolean
          password_reset_at: string | null
          permissions: string[]
          role: string
          updated_at: string | null
        }
        Insert: {
          avatar_url?: string | null
          can_manage_election_codes?: boolean
          created_at?: string | null
          created_by?: string | null
          email: string
          full_name?: string | null
          id: string
          is_active?: boolean
          must_change_password?: boolean
          password_reset_at?: string | null
          permissions?: string[]
          role?: string
          updated_at?: string | null
        }
        Update: {
          avatar_url?: string | null
          can_manage_election_codes?: boolean
          created_at?: string | null
          created_by?: string | null
          email?: string
          full_name?: string | null
          id?: string
          is_active?: boolean
          must_change_password?: boolean
          password_reset_at?: string | null
          permissions?: string[]
          role?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      anonymous_reports: {
        Row: {
          category: string | null
          created_at: string | null
          id: string
          report_content: string
          status: string | null
          updated_at: string | null
        }
        Insert: {
          category?: string | null
          created_at?: string | null
          id?: string
          report_content: string
          status?: string | null
          updated_at?: string | null
        }
        Update: {
          category?: string | null
          created_at?: string | null
          id?: string
          report_content?: string
          status?: string | null
          updated_at?: string | null
        }
        Relationships: []
      }
      athlete_caps: {
        Row: {
          athlete_id: string | null
          competition_name: string
          created_at: string | null
          id: string
          location: string
          updated_at: string | null
          year: number
        }
        Insert: {
          athlete_id?: string | null
          competition_name: string
          created_at?: string | null
          id?: string
          location: string
          updated_at?: string | null
          year: number
        }
        Update: {
          athlete_id?: string | null
          competition_name?: string
          created_at?: string | null
          id?: string
          location?: string
          updated_at?: string | null
          year?: number
        }
        Relationships: [
          {
            foreignKeyName: "athlete_caps_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      athlete_records: {
        Row: {
          athlete_id: string | null
          created_at: string | null
          date: string | null
          id: string
          record: string
          updated_at: string | null
        }
        Insert: {
          athlete_id?: string | null
          created_at?: string | null
          date?: string | null
          id?: string
          record: string
          updated_at?: string | null
        }
        Update: {
          athlete_id?: string | null
          created_at?: string | null
          date?: string | null
          id?: string
          record?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "athlete_records_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      athlete_specialties: {
        Row: {
          athlete_id: string | null
          created_at: string | null
          id: string
          specialty: string
          updated_at: string | null
        }
        Insert: {
          athlete_id?: string | null
          created_at?: string | null
          id?: string
          specialty: string
          updated_at?: string | null
        }
        Update: {
          athlete_id?: string | null
          created_at?: string | null
          id?: string
          specialty?: string
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "athlete_specialties_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      athletes: {
        Row: {
          bio: string | null
          caps: string | null
          club: string | null
          coach: string | null
          created_at: string | null
          date_of_birth: string | null
          height_meters: number | null
          id: string
          image: string | null
          name: string
          nationality: string | null
          nickname: string | null
          personal_bests: string | null
          place_of_birth: string | null
          specialties: string | null
          sport: string | null
          training_base: string | null
          updated_at: string | null
          weight_kg: number | null
        }
        Insert: {
          bio?: string | null
          caps?: string | null
          club?: string | null
          coach?: string | null
          created_at?: string | null
          date_of_birth?: string | null
          height_meters?: number | null
          id?: string
          image?: string | null
          name: string
          nationality?: string | null
          nickname?: string | null
          personal_bests?: string | null
          place_of_birth?: string | null
          specialties?: string | null
          sport?: string | null
          training_base?: string | null
          updated_at?: string | null
          weight_kg?: number | null
        }
        Update: {
          bio?: string | null
          caps?: string | null
          club?: string | null
          coach?: string | null
          created_at?: string | null
          date_of_birth?: string | null
          height_meters?: number | null
          id?: string
          image?: string | null
          name?: string
          nationality?: string | null
          nickname?: string | null
          personal_bests?: string | null
          place_of_birth?: string | null
          specialties?: string | null
          sport?: string | null
          training_base?: string | null
          updated_at?: string | null
          weight_kg?: number | null
        }
        Relationships: []
      }
      board_members: {
        Row: {
          bio: string | null
          created_at: string | null
          display_order: number | null
          id: string
          image: string | null
          name: string
          position: string
          updated_at: string | null
        }
        Insert: {
          bio?: string | null
          created_at?: string | null
          display_order?: number | null
          id?: string
          image?: string | null
          name: string
          position: string
          updated_at?: string | null
        }
        Update: {
          bio?: string | null
          created_at?: string | null
          display_order?: number | null
          id?: string
          image?: string | null
          name?: string
          position?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      election_audit_logs: {
        Row: {
          action: string
          actor_email: string | null
          actor_id: string | null
          actor_role: string
          created_at: string
          details: Json
          election_id: string | null
          id: string
          ip_address: string | null
          target_id: string | null
          user_agent: string | null
        }
        Insert: {
          action: string
          actor_email?: string | null
          actor_id?: string | null
          actor_role: string
          created_at?: string
          details?: Json
          election_id?: string | null
          id?: string
          ip_address?: string | null
          target_id?: string | null
          user_agent?: string | null
        }
        Update: {
          action?: string
          actor_email?: string | null
          actor_id?: string | null
          actor_role?: string
          created_at?: string
          details?: Json
          election_id?: string | null
          id?: string
          ip_address?: string | null
          target_id?: string | null
          user_agent?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "election_audit_logs_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_candidates: {
        Row: {
          bio: string | null
          created_at: string
          display_order: number
          full_name: string
          id: string
          is_active: boolean
          nominated_by: string | null
          photo_url: string | null
          race_id: string
          seconded_by: string | null
          updated_at: string
        }
        Insert: {
          bio?: string | null
          created_at?: string
          display_order?: number
          full_name: string
          id?: string
          is_active?: boolean
          nominated_by?: string | null
          photo_url?: string | null
          race_id: string
          seconded_by?: string | null
          updated_at?: string
        }
        Update: {
          bio?: string | null
          created_at?: string
          display_order?: number
          full_name?: string
          id?: string
          is_active?: boolean
          nominated_by?: string | null
          photo_url?: string | null
          race_id?: string
          seconded_by?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "election_candidates_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "election_races"
            referencedColumns: ["id"]
          },
        ]
      }
      election_committee_actions: {
        Row: {
          action_type: string
          cancelled_at: string | null
          cancelled_by: string | null
          confirmed_at: string | null
          confirmed_by: string | null
          election_id: string
          id: string
          notes: string | null
          proposal_payload: Json
          proposed_at: string
          proposed_by: string
          status: string
        }
        Insert: {
          action_type: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          election_id: string
          id?: string
          notes?: string | null
          proposal_payload?: Json
          proposed_at?: string
          proposed_by: string
          status?: string
        }
        Update: {
          action_type?: string
          cancelled_at?: string | null
          cancelled_by?: string | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          election_id?: string
          id?: string
          notes?: string | null
          proposal_payload?: Json
          proposed_at?: string
          proposed_by?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "election_committee_actions_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_delegates: {
        Row: {
          access_code_hash: string | null
          access_code_issued_at: string | null
          access_code_purpose: string | null
          access_code_used_at: string | null
          created_at: string
          election_id: string
          failed_login_attempts: number
          full_name: string
          id: string
          id_document_path: string | null
          is_permanently_locked: boolean
          kyc_status: string
          kyc_submission_version: number
          locked_until: string | null
          organization_category: string
          organization_name: string
          phone_e164: string | null
          pin_hash: string | null
          rejection_reason: string | null
          selfie_path: string | null
          updated_at: string
        }
        Insert: {
          access_code_hash?: string | null
          access_code_issued_at?: string | null
          access_code_purpose?: string | null
          access_code_used_at?: string | null
          created_at?: string
          election_id: string
          failed_login_attempts?: number
          full_name: string
          id?: string
          id_document_path?: string | null
          is_permanently_locked?: boolean
          kyc_status?: string
          kyc_submission_version?: number
          locked_until?: string | null
          organization_category: string
          organization_name: string
          phone_e164?: string | null
          pin_hash?: string | null
          rejection_reason?: string | null
          selfie_path?: string | null
          updated_at?: string
        }
        Update: {
          access_code_hash?: string | null
          access_code_issued_at?: string | null
          access_code_purpose?: string | null
          access_code_used_at?: string | null
          created_at?: string
          election_id?: string
          failed_login_attempts?: number
          full_name?: string
          id?: string
          id_document_path?: string | null
          is_permanently_locked?: boolean
          kyc_status?: string
          kyc_submission_version?: number
          locked_until?: string | null
          organization_category?: string
          organization_name?: string
          phone_e164?: string | null
          pin_hash?: string | null
          rejection_reason?: string | null
          selfie_path?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "election_delegates_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_kyc_approvals: {
        Row: {
          approved_at: string
          delegate_id: string
          id: string
          officer_id: string
          submission_version: number
        }
        Insert: {
          approved_at?: string
          delegate_id: string
          id?: string
          officer_id: string
          submission_version: number
        }
        Update: {
          approved_at?: string
          delegate_id?: string
          id?: string
          officer_id?: string
          submission_version?: number
        }
        Relationships: [
          {
            foreignKeyName: "election_kyc_approvals_delegate_id_fkey"
            columns: ["delegate_id"]
            isOneToOne: false
            referencedRelation: "election_delegates"
            referencedColumns: ["id"]
          },
        ]
      }
      election_published_receipts: {
        Row: {
          election_id: string
          id: string
          receipt_code: string
          round_number: number
        }
        Insert: {
          election_id: string
          id?: string
          receipt_code: string
          round_number: number
        }
        Update: {
          election_id?: string
          id?: string
          receipt_code?: string
          round_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "election_published_receipts_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_races: {
        Row: {
          allow_abstain: boolean
          created_at: string
          description: string | null
          display_order: number
          election_id: string
          id: string
          position_title: string
          seats_to_fill: number
          updated_at: string
        }
        Insert: {
          allow_abstain?: boolean
          created_at?: string
          description?: string | null
          display_order: number
          election_id: string
          id?: string
          position_title: string
          seats_to_fill?: number
          updated_at?: string
        }
        Update: {
          allow_abstain?: boolean
          created_at?: string
          description?: string | null
          display_order?: number
          election_id?: string
          id?: string
          position_title?: string
          seats_to_fill?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "election_races_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_results: {
        Row: {
          abstain_count: number
          ballot_mode: string
          candidate_tallies: Json
          certified_at: string
          election_id: string
          id: string
          outcome: string
          race_id: string
          round_number: number
          seats_to_fill: number
          tied_candidate_ids: string[]
          total_ballots: number
          winner_candidate_id: string | null
          winner_candidate_ids: string[]
        }
        Insert: {
          abstain_count?: number
          ballot_mode: string
          candidate_tallies?: Json
          certified_at?: string
          election_id: string
          id?: string
          outcome: string
          race_id: string
          round_number: number
          seats_to_fill?: number
          tied_candidate_ids?: string[]
          total_ballots: number
          winner_candidate_id?: string | null
          winner_candidate_ids?: string[]
        }
        Update: {
          abstain_count?: number
          ballot_mode?: string
          candidate_tallies?: Json
          certified_at?: string
          election_id?: string
          id?: string
          outcome?: string
          race_id?: string
          round_number?: number
          seats_to_fill?: number
          tied_candidate_ids?: string[]
          total_ballots?: number
          winner_candidate_id?: string | null
          winner_candidate_ids?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "election_results_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "election_results_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "election_races"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "election_results_winner_candidate_id_fkey"
            columns: ["winner_candidate_id"]
            isOneToOne: false
            referencedRelation: "election_candidates"
            referencedColumns: ["id"]
          },
        ]
      }
      election_round_races: {
        Row: {
          ballot_mode: string
          created_at: string
          election_id: string
          eligible_candidate_ids: string[] | null
          id: string
          race_id: string
          round_number: number
        }
        Insert: {
          ballot_mode: string
          created_at?: string
          election_id: string
          eligible_candidate_ids?: string[] | null
          id?: string
          race_id: string
          round_number: number
        }
        Update: {
          ballot_mode?: string
          created_at?: string
          election_id?: string
          eligible_candidate_ids?: string[] | null
          id?: string
          race_id?: string
          round_number?: number
        }
        Relationships: [
          {
            foreignKeyName: "election_round_races_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "election_round_races_race_id_fkey"
            columns: ["race_id"]
            isOneToOne: false
            referencedRelation: "election_races"
            referencedColumns: ["id"]
          },
        ]
      }
      election_round_summaries: {
        Row: {
          accredited_count: number
          ballots_cast_count: number
          certified_at: string
          certified_by_1: string
          certified_by_2: string
          election_id: string
          id: string
          integrity_verified: boolean
          published_at: string | null
          published_by_1: string | null
          published_by_2: string | null
          quorum_met: boolean
          quorum_required: number
          round_number: number
          total_eligible_count: number
        }
        Insert: {
          accredited_count: number
          ballots_cast_count: number
          certified_at?: string
          certified_by_1: string
          certified_by_2: string
          election_id: string
          id?: string
          integrity_verified: boolean
          published_at?: string | null
          published_by_1?: string | null
          published_by_2?: string | null
          quorum_met: boolean
          quorum_required: number
          round_number: number
          total_eligible_count: number
        }
        Update: {
          accredited_count?: number
          ballots_cast_count?: number
          certified_at?: string
          certified_by_1?: string
          certified_by_2?: string
          election_id?: string
          id?: string
          integrity_verified?: boolean
          published_at?: string | null
          published_by_1?: string | null
          published_by_2?: string | null
          quorum_met?: boolean
          quorum_required?: number
          round_number?: number
          total_eligible_count?: number
        }
        Relationships: [
          {
            foreignKeyName: "election_round_summaries_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      election_turnout: {
        Row: {
          delegate_id: string
          election_id: string
          round_number: number
          voted_at: string
        }
        Insert: {
          delegate_id: string
          election_id: string
          round_number: number
          voted_at?: string
        }
        Update: {
          delegate_id?: string
          election_id?: string
          round_number?: number
          voted_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "election_turnout_delegate_id_fkey"
            columns: ["delegate_id"]
            isOneToOne: false
            referencedRelation: "election_delegates"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "election_turnout_election_id_fkey"
            columns: ["election_id"]
            isOneToOne: false
            referencedRelation: "elections"
            referencedColumns: ["id"]
          },
        ]
      }
      elections: {
        Row: {
          approved_roll_hash: string | null
          created_at: string
          created_by: string | null
          current_round: number
          description: string | null
          id: string
          kyc_purged_at: string | null
          other_appointments: Json
          quorum_percentage: number
          roll_frozen_at: string | null
          slug: string
          status: string
          title: string
          updated_at: string
          voting_ends_at: string | null
          voting_opens_at: string | null
        }
        Insert: {
          approved_roll_hash?: string | null
          created_at?: string
          created_by?: string | null
          current_round?: number
          description?: string | null
          id?: string
          kyc_purged_at?: string | null
          other_appointments?: Json
          quorum_percentage?: number
          roll_frozen_at?: string | null
          slug: string
          status?: string
          title: string
          updated_at?: string
          voting_ends_at?: string | null
          voting_opens_at?: string | null
        }
        Update: {
          approved_roll_hash?: string | null
          created_at?: string
          created_by?: string | null
          current_round?: number
          description?: string | null
          id?: string
          kyc_purged_at?: string | null
          other_appointments?: Json
          quorum_percentage?: number
          roll_frozen_at?: string | null
          slug?: string
          status?: string
          title?: string
          updated_at?: string
          voting_ends_at?: string | null
          voting_opens_at?: string | null
        }
        Relationships: []
      }
      events: {
        Row: {
          category: string | null
          created_at: string | null
          date: string | null
          description: string | null
          display_date: string | null
          id: string
          image: string | null
          location: string | null
          participants: string[] | null
          title: string
        }
        Insert: {
          category?: string | null
          created_at?: string | null
          date?: string | null
          description?: string | null
          display_date?: string | null
          id?: string
          image?: string | null
          location?: string | null
          participants?: string[] | null
          title: string
        }
        Update: {
          category?: string | null
          created_at?: string | null
          date?: string | null
          description?: string | null
          display_date?: string | null
          id?: string
          image?: string | null
          location?: string | null
          participants?: string[] | null
          title?: string
        }
        Relationships: []
      }
      ferry_schedules: {
        Row: {
          arrival_port: string
          arrival_time: string
          booking_status: string
          created_at: string | null
          departure_port: string
          departure_time: string
          id: string
          operator: string
          price: number | null
          route: string
          travel_record_id: string | null
          updated_at: string | null
        }
        Insert: {
          arrival_port: string
          arrival_time: string
          booking_status?: string
          created_at?: string | null
          departure_port: string
          departure_time: string
          id?: string
          operator: string
          price?: number | null
          route: string
          travel_record_id?: string | null
          updated_at?: string | null
        }
        Update: {
          arrival_port?: string
          arrival_time?: string
          booking_status?: string
          created_at?: string | null
          departure_port?: string
          departure_time?: string
          id?: string
          operator?: string
          price?: number | null
          route?: string
          travel_record_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "ferry_schedules_travel_record_id_fkey"
            columns: ["travel_record_id"]
            isOneToOne: false
            referencedRelation: "travel_records"
            referencedColumns: ["id"]
          },
        ]
      }
      flights: {
        Row: {
          airline: string
          arrival_airport: string
          arrival_time: string
          booking_status: string
          created_at: string | null
          departure_airport: string
          departure_time: string
          flight_number: string
          id: string
          price: number | null
          travel_record_id: string | null
          updated_at: string | null
        }
        Insert: {
          airline: string
          arrival_airport: string
          arrival_time: string
          booking_status?: string
          created_at?: string | null
          departure_airport: string
          departure_time: string
          flight_number: string
          id?: string
          price?: number | null
          travel_record_id?: string | null
          updated_at?: string | null
        }
        Update: {
          airline?: string
          arrival_airport?: string
          arrival_time?: string
          booking_status?: string
          created_at?: string | null
          departure_airport?: string
          departure_time?: string
          flight_number?: string
          id?: string
          price?: number | null
          travel_record_id?: string | null
          updated_at?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "flights_travel_record_id_fkey"
            columns: ["travel_record_id"]
            isOneToOne: false
            referencedRelation: "travel_records"
            referencedColumns: ["id"]
          },
        ]
      }
      gallery_items: {
        Row: {
          created_at: string | null
          date: string
          description: string | null
          id: string
          section: string
          title: string
          type: string
          updated_at: string | null
          url: string
        }
        Insert: {
          created_at?: string | null
          date: string
          description?: string | null
          id?: string
          section?: string
          title: string
          type: string
          updated_at?: string | null
          url: string
        }
        Update: {
          created_at?: string | null
          date?: string
          description?: string | null
          id?: string
          section?: string
          title?: string
          type?: string
          updated_at?: string | null
          url?: string
        }
        Relationships: []
      }
      news_posts: {
        Row: {
          author: string | null
          category: string | null
          content: string | null
          created_at: string | null
          excerpt: string | null
          id: string
          image_url: string | null
          title: string
          updated_at: string | null
        }
        Insert: {
          author?: string | null
          category?: string | null
          content?: string | null
          created_at?: string | null
          excerpt?: string | null
          id?: string
          image_url?: string | null
          title: string
          updated_at?: string | null
        }
        Update: {
          author?: string | null
          category?: string | null
          content?: string | null
          created_at?: string | null
          excerpt?: string | null
          id?: string
          image_url?: string | null
          title?: string
          updated_at?: string | null
        }
        Relationships: []
      }
      personal_bests: {
        Row: {
          athlete_id: string | null
          date: string
          event: string
          id: number
          location: string
          time: string
        }
        Insert: {
          athlete_id?: string | null
          date: string
          event: string
          id?: number
          location: string
          time: string
        }
        Update: {
          athlete_id?: string | null
          date?: string
          event?: string
          id?: number
          location?: string
          time?: string
        }
        Relationships: [
          {
            foreignKeyName: "personal_bests_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      records: {
        Row: {
          athlete_id: string | null
          id: number
          record: string
        }
        Insert: {
          athlete_id?: string | null
          id?: number
          record: string
        }
        Update: {
          athlete_id?: string | null
          id?: number
          record?: string
        }
        Relationships: [
          {
            foreignKeyName: "records_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      reschedule_requests: {
        Row: {
          admin_notes: string | null
          created_at: string
          id: string
          reason: string
          registration_id: string
          requested_date: string
          requested_time: string
          status: string
          updated_at: string
        }
        Insert: {
          admin_notes?: string | null
          created_at?: string
          id?: string
          reason: string
          registration_id: string
          requested_date: string
          requested_time: string
          status?: string
          updated_at?: string
        }
        Update: {
          admin_notes?: string | null
          created_at?: string
          id?: string
          reason?: string
          registration_id?: string
          requested_date?: string
          requested_time?: string
          status?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reschedule_requests_registration_id_fkey"
            columns: ["registration_id"]
            isOneToOne: false
            referencedRelation: "swimming_registrations"
            referencedColumns: ["id"]
          },
        ]
      }
      specialties: {
        Row: {
          athlete_id: string | null
          id: number
          specialty: string
        }
        Insert: {
          athlete_id?: string | null
          id?: number
          specialty: string
        }
        Update: {
          athlete_id?: string | null
          id?: number
          specialty?: string
        }
        Relationships: [
          {
            foreignKeyName: "specialties_athlete_id_fkey"
            columns: ["athlete_id"]
            isOneToOne: false
            referencedRelation: "athletes"
            referencedColumns: ["id"]
          },
        ]
      }
      swimming_packages: {
        Row: {
          created_at: string | null
          description: string | null
          duration_weeks: number | null
          id: string
          max_participants: number | null
          name: string
          price: number
          sessions_per_week: number | null
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          description?: string | null
          duration_weeks?: number | null
          id?: string
          max_participants?: number | null
          name: string
          price: number
          sessions_per_week?: number | null
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          description?: string | null
          duration_weeks?: number | null
          id?: string
          max_participants?: number | null
          name?: string
          price?: number
          sessions_per_week?: number | null
          updated_at?: string | null
        }
        Relationships: []
      }
      swimming_registrations: {
        Row: {
          class_date: string | null
          class_time: string | null
          created_at: string
          email: string | null
          id: string
          name: string
          notes: string | null
          package_id: string
          phone: string | null
          status: string | null
          transaction_id: string
          tutor_name: string | null
          updated_at: string
        }
        Insert: {
          class_date?: string | null
          class_time?: string | null
          created_at?: string
          email?: string | null
          id?: string
          name: string
          notes?: string | null
          package_id: string
          phone?: string | null
          status?: string | null
          transaction_id: string
          tutor_name?: string | null
          updated_at?: string
        }
        Update: {
          class_date?: string | null
          class_time?: string | null
          created_at?: string
          email?: string | null
          id?: string
          name?: string
          notes?: string | null
          package_id?: string
          phone?: string | null
          status?: string | null
          transaction_id?: string
          tutor_name?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "swimming_registrations_package_id_fkey"
            columns: ["package_id"]
            isOneToOne: false
            referencedRelation: "swimming_packages"
            referencedColumns: ["id"]
          },
        ]
      }
      travel_record_board_members: {
        Row: {
          board_member_id: string
          created_at: string | null
          id: string
          travel_record_id: string
        }
        Insert: {
          board_member_id: string
          created_at?: string | null
          id?: string
          travel_record_id: string
        }
        Update: {
          board_member_id?: string
          created_at?: string | null
          id?: string
          travel_record_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "travel_record_board_members_board_member_id_fkey"
            columns: ["board_member_id"]
            isOneToOne: false
            referencedRelation: "board_members"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "travel_record_board_members_travel_record_id_fkey"
            columns: ["travel_record_id"]
            isOneToOne: false
            referencedRelation: "travel_records"
            referencedColumns: ["id"]
          },
        ]
      }
      travel_records: {
        Row: {
          created_at: string | null
          departure_date: string
          destination: string
          id: string
          notes: string | null
          purpose: string
          return_date: string | null
          status: string
          title: string
          updated_at: string | null
        }
        Insert: {
          created_at?: string | null
          departure_date: string
          destination: string
          id?: string
          notes?: string | null
          purpose: string
          return_date?: string | null
          status?: string
          title: string
          updated_at?: string | null
        }
        Update: {
          created_at?: string | null
          departure_date?: string
          destination?: string
          id?: string
          notes?: string | null
          purpose?: string
          return_date?: string | null
          status?: string
          title?: string
          updated_at?: string | null
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      [_ in never]: never
    }
    Enums: {
      [_ in never]: never
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

export type Tables<
  PublicTableNameOrOptions extends
    | keyof (Database["public"]["Tables"])
    | { schema: keyof Database },
  TableName extends PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof (Database[PublicTableNameOrOptions["schema"]]["Tables"])
    : never = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? (Database[PublicTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Row: infer R
    }
      ? R
      : never)
  : PublicTableNameOrOptions extends keyof (Database["public"]["Tables"])
    ? (Database["public"]["Tables"][PublicTableNameOrOptions] extends {
        Row: infer R
      }
        ? R
        : never)
    : never

export type TablesInsert<
  PublicTableNameOrOptions extends
    | keyof (Database["public"]["Tables"])
    | { schema: keyof Database },
  TableName extends PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof (Database[PublicTableNameOrOptions["schema"]]["Tables"])
    : never = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? (Database[PublicTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
      ? I
      : never)
  : PublicTableNameOrOptions extends keyof (Database["public"]["Tables"])
    ? (Database["public"]["Tables"][PublicTableNameOrOptions] extends {
        Insert: infer I
      }
        ? I
        : never)
    : never

export type TablesUpdate<
  PublicTableNameOrOptions extends
    | keyof (Database["public"]["Tables"])
    | { schema: keyof Database },
  TableName extends PublicTableNameOrOptions extends { schema: keyof Database }
    ? keyof (Database[PublicTableNameOrOptions["schema"]]["Tables"])
    : never = never,
> = PublicTableNameOrOptions extends { schema: keyof Database }
  ? (Database[PublicTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
      ? U
      : never)
  : PublicTableNameOrOptions extends keyof (Database["public"]["Tables"])
    ? (Database["public"]["Tables"][PublicTableNameOrOptions] extends {
        Update: infer U
      }
        ? U
        : never)
    : never

export type Enums<
  PublicEnumNameOrOptions extends
    | keyof (Database["public"]["Enums"])
    | { schema: keyof Database },
  EnumName extends PublicEnumNameOrOptions extends { schema: keyof Database }
    ? keyof (Database[PublicEnumNameOrOptions["schema"]]["Enums"])
    : never = never,
> = PublicEnumNameOrOptions extends { schema: keyof Database }
  ? (Database[PublicEnumNameOrOptions["schema"]]["Enums"][EnumName])
  : PublicEnumNameOrOptions extends keyof (Database["public"]["Enums"])
    ? (Database["public"]["Enums"][PublicEnumNameOrOptions])
    : never
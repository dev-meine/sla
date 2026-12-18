/*
  # Sierra Leone Aquatics (SLA) Remote Voting Platform — Foundation Schema, RLS, RPCs & 2026 Seed

  1. RBAC & Profile Extensions (`public.profiles`, `app_private`)
     - Expands `profiles_role_check` with `'electoral_officer'` and `profiles_permissions_valid_check` with `'elections'`
     - Locks `electoral_officer` permissions strictly to `ARRAY['elections']`
     - Adds trigger-immutable `can_manage_election_codes boolean NOT NULL DEFAULT false`, enabled strictly for
       Tim's two verified Super Admin UUIDs (`2bee19e1-813b-4aef-82a6-a077b930a376`, `c1e397e5-01da-463e-a302-012475f5758b`)
     - Appends `'elections'` to existing `super_admin` profiles and syncs `auth.users.raw_app_meta_data`
     - Adds `app_private.is_electoral_officer()`, `app_private.can_manage_election_codes()`, and updates
       `app_private.can_manage_storage_object(text, boolean)` to allow `images/elections/*` for Super Admins

  2. Private KYC Storage Bucket (`storage.buckets`: `election-kyc`)
     - Private (`public = false`), 3 MB limit, JPEG/PNG/WebP allowlist, ZERO anon/authenticated storage policies

  3. Public Election Domain Tables (`public.election_*`, 100% Edge Function Mediated)
     - `elections`, `election_races` (single & multi-seat 1..10), `election_candidates`, `election_round_races`,
       `election_delegates` (nullable phone with partial unique index), `election_kyc_approvals`,
       `election_committee_actions` (2-of-3 distinct officers), `election_turnout` (NO receipt_code, NO ballot FK),
       `election_round_summaries`, `election_results`, `election_published_receipts`, `election_audit_logs` (append-only)
     - Explicit FK indexes on every foreign key, RLS enabled, `REVOKE ALL` from PUBLIC/anon/authenticated,
       explicit `TO service_role USING (false) WITH CHECK (false)` deny policy matching `public.admin_users`

  4. Sealed Private Tables (`app_private.election_*`, Zero PostgREST Exposure)
     - `app_private.election_ballots` (NO delegate_id, NO receipt_code, NO created_at)
     - `app_private.election_ballot_receipts` (NO delegate_id, NO created_at, NO ballot FK)
     - `app_private.election_delegate_sessions`
     - `app_private.election_auth_rate_limits`

  5. Atomic `SECURITY DEFINER` RPCs (`app_private.*` + `service_role`-only `public.rpc_*` wrappers)
     - `cast_delegate_ballot`, `unseal_and_certify_round`, `review_delegate_kyc`, `compute_approved_roll_hash`,
       `close_election_voting`, plus session & rate-limit helpers for Edge Functions

  6. Idempotent 2026 Elective General Assembly Seed
     - 1 draft election (`2026-elective-general-assembly`), 9 official positions & nominees (matching existing
       `board_members` WebP portraits), and all 20 eligible voting delegates (17 `+232` phones + 3 NULL phones)
*/

-- ============================================================================
-- 1. RBAC & Profile Extensions
-- ============================================================================

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS can_manage_election_codes boolean NOT NULL DEFAULT false;

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_role_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN (
    'super_admin',
    'media_manager',
    'technical_coordinator',
    'safesport_officer',
    'electoral_officer',
    'custom'
  ));

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_permissions_valid_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_permissions_valid_check
  CHECK (permissions <@ ARRAY[
    'athletes',
    'technical_staff',
    'registrations',
    'posts',
    'activities',
    'gallery',
    'board',
    'travel',
    'reports',
    'elections'
  ]::text[]);

ALTER TABLE public.profiles
  DROP CONSTRAINT IF EXISTS profiles_electoral_officer_permissions_check;

ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_electoral_officer_permissions_check
  CHECK (role <> 'electoral_officer' OR permissions = ARRAY['elections']::text[]);

-- Drop trigger temporarily so this migration remains safely idempotent if re-run
DROP TRIGGER IF EXISTS trg_prevent_election_code_privilege_change ON public.profiles;

-- Pin can_manage_election_codes strictly to Tim's two verified Super Admin UUIDs
UPDATE public.profiles
SET can_manage_election_codes = (
  id IN (
    '2bee19e1-813b-4aef-82a6-a077b930a376'::uuid,
    'c1e397e5-01da-463e-a302-012475f5758b'::uuid
  )
  AND role = 'super_admin'
)
WHERE can_manage_election_codes IS DISTINCT FROM (
  id IN (
    '2bee19e1-813b-4aef-82a6-a077b930a376'::uuid,
    'c1e397e5-01da-463e-a302-012475f5758b'::uuid
  )
  AND role = 'super_admin'
);

-- Append 'elections' module to existing super_admin profiles and sync auth app_metadata
UPDATE public.profiles
SET permissions = array_append(permissions, 'elections')
WHERE role = 'super_admin'
  AND NOT ('elections' = ANY(permissions));

UPDATE auth.users u
SET raw_app_meta_data = COALESCE(u.raw_app_meta_data, '{}'::jsonb) || jsonb_build_object(
  'role', p.role,
  'permissions', to_jsonb(p.permissions)
)
FROM public.profiles p
WHERE u.id = p.id
  AND p.role = 'super_admin';

-- Immutability guard: block ANY INSERT granting true or ANY UPDATE mutating can_manage_election_codes
CREATE OR REPLACE FUNCTION app_private.prevent_election_code_privilege_change()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.can_manage_election_codes = true THEN
      RAISE EXCEPTION 'can_manage_election_codes is immutable and cannot be granted via INSERT.';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.can_manage_election_codes IS DISTINCT FROM OLD.can_manage_election_codes THEN
    RAISE EXCEPTION 'can_manage_election_codes is immutable and cannot be modified.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION app_private.prevent_election_code_privilege_change() FROM PUBLIC;

CREATE TRIGGER trg_prevent_election_code_privilege_change
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION app_private.prevent_election_code_privilege_change();

-- New RBAC helper functions in app_private
CREATE OR REPLACE FUNCTION app_private.is_electoral_officer()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role = 'electoral_officer'
      AND p.is_active = true
      AND p.must_change_password = false
  );
$$;

REVOKE ALL ON FUNCTION app_private.is_electoral_officer() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.is_electoral_officer() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION app_private.can_manage_election_codes()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.role = 'super_admin'
      AND p.is_active = true
      AND p.must_change_password = false
      AND p.can_manage_election_codes = true
  );
$$;

REVOKE ALL ON FUNCTION app_private.can_manage_election_codes() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.can_manage_election_codes() TO authenticated, service_role;

-- Allow top_folder = 'elections' in images bucket strictly for Super Admins
CREATE OR REPLACE FUNCTION app_private.can_manage_storage_object(object_name text, is_insert boolean)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  top_folder text;
  ext text;
BEGIN
  IF object_name IS NULL
     OR object_name = ''
     OR object_name LIKE '%..%'
     OR left(object_name, 1) = '/'
     OR object_name LIKE '%//%' THEN
    RETURN false;
  END IF;

  IF is_insert THEN
    ext := lower(COALESCE(storage.extension(object_name), ''));
    IF ext NOT IN ('jpg', 'jpeg', 'png', 'gif', 'webp') THEN
      RETURN false;
    END IF;
  END IF;

  IF app_private.is_super_admin() THEN
    RETURN true;
  END IF;

  top_folder := (storage.foldername(object_name))[1];

  IF top_folder IS NULL THEN
    IF is_insert THEN
      RETURN false;
    END IF;
    RETURN (
      app_private.has_module_permission('athletes')
      OR app_private.has_module_permission('technical_staff')
      OR app_private.has_module_permission('board')
      OR app_private.has_module_permission('gallery')
      OR app_private.has_module_permission('activities')
      OR app_private.has_module_permission('posts')
    );
  END IF;

  CASE lower(top_folder)
    WHEN 'athletes' THEN
      RETURN app_private.has_module_permission('athletes');
    WHEN 'staff' THEN
      RETURN app_private.has_module_permission('technical_staff');
    WHEN 'board', 'board-members' THEN
      RETURN app_private.has_module_permission('board');
    WHEN 'gallery' THEN
      RETURN app_private.has_module_permission('gallery');
    WHEN 'events', 'activities' THEN
      RETURN app_private.has_module_permission('activities');
    WHEN 'news', 'posts' THEN
      RETURN app_private.has_module_permission('posts');
    WHEN 'elections' THEN
      RETURN app_private.is_super_admin();
    ELSE
      RETURN false;
  END CASE;
END;
$$;

REVOKE ALL ON FUNCTION app_private.can_manage_storage_object(text, boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_private.can_manage_storage_object(text, boolean) TO authenticated, service_role;

-- ============================================================================
-- 2. Private KYC Storage Bucket (`election-kyc`, zero client storage policies)
-- ============================================================================

INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'election-kyc',
  'election-kyc',
  false,
  3145728,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = 3145728,
  allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- ============================================================================
-- 3. Public Election Domain Tables (100% Edge Function Mediated)
-- ============================================================================

-- 3.1 public.elections
CREATE TABLE IF NOT EXISTS public.elections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'),
  title text NOT NULL CHECK (char_length(trim(title)) >= 3),
  description text,
  status text NOT NULL DEFAULT 'draft' CHECK (
    status IN ('draft', 'registration_open', 'roll_frozen', 'voting_open', 'voting_closed', 'certified')
  ),
  current_round integer NOT NULL DEFAULT 1 CHECK (current_round >= 1),
  quorum_percentage integer NOT NULL DEFAULT 50 CHECK (quorum_percentage >= 1 AND quorum_percentage <= 100),
  voting_opens_at timestamptz,
  voting_ends_at timestamptz,
  roll_frozen_at timestamptz,
  approved_roll_hash text,
  kyc_purged_at timestamptz,
  other_appointments jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_elections_created_by ON public.elections(created_by);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.elections'::regclass
      AND tgname = 'update_elections_updated_at'
  ) THEN
    CREATE TRIGGER update_elections_updated_at
      BEFORE UPDATE ON public.elections
      FOR EACH ROW
      EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END $$;

-- 3.2 public.election_races (supports single-seat and multi-seat 1..10)
CREATE TABLE IF NOT EXISTS public.election_races (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  position_title text NOT NULL CHECK (char_length(trim(position_title)) >= 2),
  display_order integer NOT NULL CHECK (display_order >= 1),
  seats_to_fill integer NOT NULL DEFAULT 1 CHECK (seats_to_fill >= 1 AND seats_to_fill <= 10),
  allow_abstain boolean NOT NULL DEFAULT true,
  description text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT election_races_election_order_unique UNIQUE (election_id, display_order)
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.election_races'::regclass
      AND tgname = 'update_election_races_updated_at'
  ) THEN
    CREATE TRIGGER update_election_races_updated_at
      BEFORE UPDATE ON public.election_races
      FOR EACH ROW
      EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END $$;

-- 3.3 public.election_candidates
CREATE TABLE IF NOT EXISTS public.election_candidates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  race_id uuid NOT NULL REFERENCES public.election_races(id) ON DELETE CASCADE,
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  nominated_by text,
  seconded_by text,
  photo_url text CHECK (photo_url IS NULL OR photo_url ~* '^https?://'),
  bio text,
  display_order integer NOT NULL DEFAULT 1 CHECK (display_order >= 1),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_election_candidates_race_order
  ON public.election_candidates(race_id, display_order);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.election_candidates'::regclass
      AND tgname = 'update_election_candidates_updated_at'
  ) THEN
    CREATE TRIGGER update_election_candidates_updated_at
      BEFORE UPDATE ON public.election_candidates
      FOR EACH ROW
      EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END $$;

-- 3.4 public.election_round_races
CREATE TABLE IF NOT EXISTS public.election_round_races (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  race_id uuid NOT NULL REFERENCES public.election_races(id) ON DELETE CASCADE,
  ballot_mode text NOT NULL CHECK (ballot_mode IN ('unopposed', 'contested')),
  eligible_candidate_ids uuid[],
  seats_to_fill integer CHECK (seats_to_fill IS NULL OR (seats_to_fill >= 1 AND seats_to_fill <= 10)),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT election_round_races_unique UNIQUE (election_id, round_number, race_id)
);

-- Idempotent additive column guard for existing deployments
ALTER TABLE public.election_round_races
  ADD COLUMN IF NOT EXISTS seats_to_fill integer;

ALTER TABLE public.election_round_races
  DROP CONSTRAINT IF EXISTS election_round_races_seats_to_fill_check;

ALTER TABLE public.election_round_races
  ADD CONSTRAINT election_round_races_seats_to_fill_check
  CHECK (seats_to_fill IS NULL OR (seats_to_fill >= 1 AND seats_to_fill <= 10));

CREATE INDEX IF NOT EXISTS idx_election_round_races_race_id
  ON public.election_round_races(race_id);

-- 3.5 public.election_delegates
CREATE TABLE IF NOT EXISTS public.election_delegates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  organization_name text NOT NULL CHECK (char_length(trim(organization_name)) >= 2),
  organization_category text NOT NULL CHECK (
    organization_category IN ('club', 'school_corporate', 'regional_association', 'standing_committee')
  ),
  full_name text NOT NULL CHECK (char_length(trim(full_name)) >= 2),
  phone_e164 text CHECK (phone_e164 IS NULL OR phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  access_code_hash text,
  access_code_purpose text CHECK (
    access_code_purpose IS NULL OR access_code_purpose IN ('initial_onboarding', 'pin_reset')
  ),
  access_code_issued_at timestamptz,
  access_code_used_at timestamptz,
  pin_hash text,
  kyc_status text NOT NULL DEFAULT 'not_started' CHECK (
    kyc_status IN ('not_started', 'submitted', 'partially_approved', 'approved', 'rejected')
  ),
  kyc_submission_version integer NOT NULL DEFAULT 0 CHECK (kyc_submission_version >= 0),
  id_document_path text,
  selfie_path text,
  rejection_reason text,
  failed_login_attempts integer NOT NULL DEFAULT 0 CHECK (failed_login_attempts >= 0),
  locked_until timestamptz,
  is_permanently_locked boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_election_delegates_election_org_unique
  ON public.election_delegates(election_id, lower(organization_name));

CREATE UNIQUE INDEX IF NOT EXISTS idx_election_delegates_election_phone_unique
  ON public.election_delegates(election_id, phone_e164)
  WHERE phone_e164 IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_election_delegates_election_kyc
  ON public.election_delegates(election_id, kyc_status);

CREATE INDEX IF NOT EXISTS idx_election_delegates_phone_e164
  ON public.election_delegates(phone_e164)
  WHERE phone_e164 IS NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.election_delegates'::regclass
      AND tgname = 'update_election_delegates_updated_at'
  ) THEN
    CREATE TRIGGER update_election_delegates_updated_at
      BEFORE UPDATE ON public.election_delegates
      FOR EACH ROW
      EXECUTE FUNCTION public.update_updated_at_column();
  END IF;
END $$;

-- 3.6 public.election_kyc_approvals
CREATE TABLE IF NOT EXISTS public.election_kyc_approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delegate_id uuid NOT NULL REFERENCES public.election_delegates(id) ON DELETE CASCADE,
  submission_version integer NOT NULL CHECK (submission_version >= 1),
  officer_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  approved_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT election_kyc_approvals_unique UNIQUE (delegate_id, submission_version, officer_id)
);

CREATE INDEX IF NOT EXISTS idx_election_kyc_approvals_officer_id
  ON public.election_kyc_approvals(officer_id);

-- 3.7 public.election_committee_actions
CREATE TABLE IF NOT EXISTS public.election_committee_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  action_type text NOT NULL CHECK (
    action_type IN (
      'open_registration',
      'freeze_roll',
      'open_voting',
      'extend_voting_window',
      'close_voting',
      'unseal_and_certify',
      'publish_results',
      'open_runoff',
      'purge_kyc'
    )
  ),
  proposal_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (
    status IN ('pending', 'executed', 'cancelled', 'superseded')
  ),
  proposed_by uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  proposed_at timestamptz NOT NULL DEFAULT now(),
  confirmed_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  confirmed_at timestamptz,
  cancelled_by uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  cancelled_at timestamptz,
  notes text,
  CONSTRAINT election_committee_actions_distinct_officers CHECK (
    confirmed_by IS NULL OR proposed_by <> confirmed_by
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_election_committee_actions_one_pending
  ON public.election_committee_actions(election_id, action_type)
  WHERE status = 'pending';

CREATE INDEX IF NOT EXISTS idx_election_committee_actions_election_proposed
  ON public.election_committee_actions(election_id, proposed_at DESC);
CREATE INDEX IF NOT EXISTS idx_election_committee_actions_proposed_by
  ON public.election_committee_actions(proposed_by);
CREATE INDEX IF NOT EXISTS idx_election_committee_actions_confirmed_by
  ON public.election_committee_actions(confirmed_by);
CREATE INDEX IF NOT EXISTS idx_election_committee_actions_cancelled_by
  ON public.election_committee_actions(cancelled_by);

-- 3.8 public.election_turnout (STRICT SECRET BALLOT: NO receipt_code, NO ballot FK)
CREATE TABLE IF NOT EXISTS public.election_turnout (
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  delegate_id uuid NOT NULL REFERENCES public.election_delegates(id) ON DELETE CASCADE,
  voted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (election_id, round_number, delegate_id)
);

CREATE INDEX IF NOT EXISTS idx_election_turnout_delegate_id
  ON public.election_turnout(delegate_id);

-- 3.9 public.election_round_summaries
CREATE TABLE IF NOT EXISTS public.election_round_summaries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  total_eligible_count integer NOT NULL CHECK (total_eligible_count >= 0),
  accredited_count integer NOT NULL CHECK (accredited_count >= 0),
  quorum_required integer NOT NULL CHECK (quorum_required >= 0),
  ballots_cast_count integer NOT NULL CHECK (ballots_cast_count >= 0),
  quorum_met boolean NOT NULL,
  integrity_verified boolean NOT NULL,
  certified_at timestamptz NOT NULL DEFAULT now(),
  certified_by_1 uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  certified_by_2 uuid NOT NULL REFERENCES auth.users(id) ON DELETE RESTRICT,
  published_at timestamptz,
  published_by_1 uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  published_by_2 uuid REFERENCES auth.users(id) ON DELETE RESTRICT,
  CONSTRAINT election_round_summaries_unique UNIQUE (election_id, round_number),
  CONSTRAINT election_round_summaries_distinct_certifiers CHECK (certified_by_1 <> certified_by_2),
  CONSTRAINT election_round_summaries_distinct_publishers CHECK (
    published_by_1 IS NULL OR published_by_2 IS NULL OR published_by_1 <> published_by_2
  )
);

CREATE INDEX IF NOT EXISTS idx_election_round_summaries_cert_1
  ON public.election_round_summaries(certified_by_1);
CREATE INDEX IF NOT EXISTS idx_election_round_summaries_cert_2
  ON public.election_round_summaries(certified_by_2);
CREATE INDEX IF NOT EXISTS idx_election_round_summaries_pub_1
  ON public.election_round_summaries(published_by_1);
CREATE INDEX IF NOT EXISTS idx_election_round_summaries_pub_2
  ON public.election_round_summaries(published_by_2);

-- 3.10 public.election_results
CREATE TABLE IF NOT EXISTS public.election_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  race_id uuid NOT NULL REFERENCES public.election_races(id) ON DELETE CASCADE,
  ballot_mode text NOT NULL CHECK (ballot_mode IN ('unopposed', 'contested')),
  seats_to_fill integer NOT NULL DEFAULT 1 CHECK (seats_to_fill >= 1 AND seats_to_fill <= 10),
  total_ballots integer NOT NULL CHECK (total_ballots >= 0),
  abstain_count integer NOT NULL DEFAULT 0 CHECK (abstain_count >= 0),
  candidate_tallies jsonb NOT NULL DEFAULT '[]'::jsonb,
  winner_candidate_id uuid REFERENCES public.election_candidates(id) ON DELETE SET NULL,
  winner_candidate_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  tied_candidate_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  outcome text NOT NULL CHECK (outcome IN ('elected', 'not_carried', 'tied', 'no_quorum')),
  certified_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT election_results_unique UNIQUE (election_id, round_number, race_id)
);

CREATE INDEX IF NOT EXISTS idx_election_results_race_id
  ON public.election_results(race_id);
CREATE INDEX IF NOT EXISTS idx_election_results_winner_candidate_id
  ON public.election_results(winner_candidate_id);

-- 3.11 public.election_published_receipts
CREATE TABLE IF NOT EXISTS public.election_published_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  receipt_code text NOT NULL,
  CONSTRAINT election_published_receipts_unique UNIQUE (election_id, round_number, receipt_code)
);

-- 3.12 public.election_audit_logs (append-only immutable log)
CREATE TABLE IF NOT EXISTS public.election_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid REFERENCES public.elections(id) ON DELETE CASCADE,
  actor_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_email text,
  actor_role text NOT NULL,
  action text NOT NULL,
  target_id uuid,
  details jsonb NOT NULL DEFAULT '{}'::jsonb,
  ip_address text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_election_audit_logs_election_created
  ON public.election_audit_logs(election_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_election_audit_logs_actor_id
  ON public.election_audit_logs(actor_id);

CREATE OR REPLACE FUNCTION app_private.prevent_election_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RAISE EXCEPTION 'public.election_audit_logs is append-only and cannot be modified or deleted.';
END;
$$;

REVOKE ALL ON FUNCTION app_private.prevent_election_audit_log_mutation() FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_trigger
    WHERE tgrelid = 'public.election_audit_logs'::regclass
      AND tgname = 'trg_election_audit_logs_append_only'
  ) THEN
    CREATE TRIGGER trg_election_audit_logs_append_only
      BEFORE UPDATE OR DELETE ON public.election_audit_logs
      FOR EACH ROW
      EXECUTE FUNCTION app_private.prevent_election_audit_log_mutation();
  END IF;
END $$;

-- Lock down ALL public.election_* tables: RLS enabled + REVOKE ALL + service_role-only deny policy
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'elections',
    'election_races',
    'election_candidates',
    'election_round_races',
    'election_delegates',
    'election_kyc_approvals',
    'election_committee_actions',
    'election_turnout',
    'election_round_summaries',
    'election_results',
    'election_published_receipts',
    'election_audit_logs'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', tbl);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', tbl);

    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = 'public'
        AND tablename = tbl
        AND policyname = 'Edge Functions only (service_role)'
    ) THEN
      EXECUTE format(
        'CREATE POLICY "Edge Functions only (service_role)" ON public.%I FOR ALL TO service_role USING (false) WITH CHECK (false)',
        tbl
      );
    END IF;
  END LOOP;
END $$;

-- ============================================================================
-- 4. Sealed Private Tables (`app_private.election_*`, Zero PostgREST Exposure)
-- ============================================================================

-- 4.1 app_private.election_ballots
-- STRICT SECRET BALLOT: NO delegate_id, NO receipt_code, NO created_at.
-- `race_ballot_id` is a fresh random UUID per (ballot, race) — NEVER shared across races,
-- enabling exact multi-seat ballot submission reconciliation with zero cross-race linkability.
CREATE TABLE IF NOT EXISTS app_private.election_ballots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  race_id uuid NOT NULL REFERENCES public.election_races(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  race_ballot_id uuid NOT NULL DEFAULT gen_random_uuid(),
  candidate_id uuid REFERENCES public.election_candidates(id) ON DELETE RESTRICT,
  ballot_choice text NOT NULL CHECK (ballot_choice IN ('candidate', 'for', 'against', 'abstain')),
  CONSTRAINT election_ballots_choice_candidate_check CHECK (
    (ballot_choice = 'abstain' AND candidate_id IS NULL)
    OR (ballot_choice <> 'abstain' AND candidate_id IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_private_election_ballots_round_race
  ON app_private.election_ballots(election_id, round_number, race_id);
CREATE INDEX IF NOT EXISTS idx_private_election_ballots_race_id
  ON app_private.election_ballots(race_id);
CREATE INDEX IF NOT EXISTS idx_private_election_ballots_candidate_id
  ON app_private.election_ballots(candidate_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_private_election_ballots_unique_cand_per_ballot
  ON app_private.election_ballots(race_ballot_id, candidate_id)
  WHERE candidate_id IS NOT NULL;

-- 4.2 app_private.election_ballot_receipts
-- STRICT SECRET BALLOT: NO delegate_id, NO created_at, NO ballot FK.
CREATE TABLE IF NOT EXISTS app_private.election_ballot_receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  round_number integer NOT NULL CHECK (round_number >= 1),
  receipt_code text NOT NULL,
  CONSTRAINT election_ballot_receipts_unique UNIQUE (election_id, round_number, receipt_code)
);

-- 4.3 app_private.election_delegate_sessions
CREATE TABLE IF NOT EXISTS app_private.election_delegate_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  election_id uuid NOT NULL REFERENCES public.elections(id) ON DELETE CASCADE,
  delegate_id uuid NOT NULL REFERENCES public.election_delegates(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  session_scope text NOT NULL CHECK (session_scope IN ('onboarding', 'pin_reset', 'voter')),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_private_delegate_sessions_election_id
  ON app_private.election_delegate_sessions(election_id);
CREATE INDEX IF NOT EXISTS idx_private_delegate_sessions_delegate_id
  ON app_private.election_delegate_sessions(delegate_id);

-- 4.4 app_private.election_auth_rate_limits
CREATE TABLE IF NOT EXISTS app_private.election_auth_rate_limits (
  bucket_key text PRIMARY KEY,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  window_started_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz
);

REVOKE ALL ON TABLE app_private.election_ballots FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_private.election_ballot_receipts FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_private.election_delegate_sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE app_private.election_auth_rate_limits FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE app_private.election_ballots TO service_role;
GRANT ALL ON TABLE app_private.election_ballot_receipts TO service_role;
GRANT ALL ON TABLE app_private.election_delegate_sessions TO service_role;
GRANT ALL ON TABLE app_private.election_auth_rate_limits TO service_role;

-- ============================================================================
-- 5. Atomic SECURITY DEFINER RPCs (`app_private.*` + `public.rpc_*` wrappers)
-- ============================================================================

-- 5.1 Deterministic SHA-256 hash of sorted approved delegate IDs
CREATE OR REPLACE FUNCTION app_private.compute_approved_roll_hash(p_election_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT encode(
    extensions.digest(
      COALESCE(
        (
          SELECT string_agg(d.id::text, ',' ORDER BY d.id ASC)
          FROM public.election_delegates d
          WHERE d.election_id = p_election_id
            AND d.kyc_status = 'approved'
        ),
        ''
      ),
      'sha256'
    ),
    'hex'
  );
$$;

REVOKE ALL ON FUNCTION app_private.compute_approved_roll_hash(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.compute_approved_roll_hash(uuid) TO service_role;

-- 5.2 Atomic 2-of-3 KYC review
CREATE OR REPLACE FUNCTION app_private.review_delegate_kyc(
  p_delegate_id uuid,
  p_officer_id uuid,
  p_decision text,
  p_rejection_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_delegate public.election_delegates%ROWTYPE;
  v_election RECORD;
  v_is_officer boolean;
  v_approval_count integer;
  v_new_status text;
  v_clean_reason text;
BEGIN
  IF p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Invalid KYC decision. Expected approve or reject.';
  END IF;

  IF p_decision = 'reject' THEN
    v_clean_reason := trim(COALESCE(p_rejection_reason, ''));
    IF char_length(v_clean_reason) < 5 THEN
      RAISE EXCEPTION 'A clear rejection reason (at least 5 characters) is required.';
    END IF;
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_officer_id
      AND p.role = 'electoral_officer'
      AND p.is_active = true
      AND p.must_change_password = false
  ) INTO v_is_officer;

  IF NOT v_is_officer THEN
    RAISE EXCEPTION 'Only an active Electoral Officer may review delegate KYC.';
  END IF;

  SELECT *
  INTO v_delegate
  FROM public.election_delegates
  WHERE id = p_delegate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delegate record not found.';
  END IF;

  SELECT id, status
  INTO v_election
  FROM public.elections
  WHERE id = v_delegate.election_id
  FOR SHARE;

  IF NOT FOUND OR v_election.status <> 'registration_open' THEN
    RAISE EXCEPTION 'KYC reviews are only permitted while registration is open.';
  END IF;

  IF v_delegate.kyc_status NOT IN ('submitted', 'partially_approved') THEN
    RAISE EXCEPTION 'Delegate KYC is not awaiting committee review (current status: %).', v_delegate.kyc_status;
  END IF;

  IF v_delegate.kyc_submission_version < 1
     OR v_delegate.id_document_path IS NULL
     OR v_delegate.selfie_path IS NULL THEN
    RAISE EXCEPTION 'Delegate has no complete KYC upload on file.';
  END IF;

  IF p_decision = 'approve' THEN
    BEGIN
      INSERT INTO public.election_kyc_approvals (delegate_id, submission_version, officer_id)
      VALUES (p_delegate_id, v_delegate.kyc_submission_version, p_officer_id);
    EXCEPTION WHEN unique_violation THEN
      RAISE EXCEPTION 'You have already approved this delegate''s current KYC submission.';
    END;

    SELECT count(*)::integer
    INTO v_approval_count
    FROM public.election_kyc_approvals
    WHERE delegate_id = p_delegate_id
      AND submission_version = v_delegate.kyc_submission_version;

    v_new_status := CASE WHEN v_approval_count >= 2 THEN 'approved' ELSE 'partially_approved' END;

    UPDATE public.election_delegates
    SET kyc_status = v_new_status,
        rejection_reason = NULL,
        updated_at = now()
    WHERE id = p_delegate_id;

    RETURN jsonb_build_object(
      'delegate_id', p_delegate_id,
      'election_id', v_delegate.election_id,
      'kyc_status', v_new_status,
      'kyc_submission_version', v_delegate.kyc_submission_version,
      'approvals_count', v_approval_count,
      'rejection_reason', NULL
    );
  ELSE
    DELETE FROM public.election_kyc_approvals
    WHERE delegate_id = p_delegate_id;

    UPDATE public.election_delegates
    SET kyc_status = 'rejected',
        rejection_reason = v_clean_reason,
        updated_at = now()
    WHERE id = p_delegate_id;

    RETURN jsonb_build_object(
      'delegate_id', p_delegate_id,
      'election_id', v_delegate.election_id,
      'kyc_status', 'rejected',
      'kyc_submission_version', v_delegate.kyc_submission_version,
      'approvals_count', 0,
      'rejection_reason', v_clean_reason
    );
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION app_private.review_delegate_kyc(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.review_delegate_kyc(uuid, uuid, text, text) TO service_role;

-- 5.3 Atomic secret-ballot casting (single-seat unopposed/contested + multi-seat contested)
CREATE OR REPLACE FUNCTION app_private.cast_delegate_ballot(
  p_election_id uuid,
  p_delegate_id uuid,
  p_selections jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_election RECORD;
  v_delegate RECORD;
  v_active_race_count integer;
  v_distinct_input_races integer;
  v_race RECORD;
  v_sel jsonb;
  v_choice text;
  v_single_cand_id uuid;
  v_selected_ids uuid[];
  v_eligible_ids uuid[];
  v_cid uuid;
  v_race_ballot_id uuid;
  v_alphabet text := '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  v_bytes bytea;
  v_code text;
  v_attempts integer := 0;
BEGIN
  -- Acquire FOR SHARE so concurrent delegates vote in parallel while close_voting (FOR UPDATE) waits
  SELECT id, status, current_round, voting_ends_at
  INTO v_election
  FROM public.elections
  WHERE id = p_election_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Election not found.';
  END IF;

  IF v_election.status <> 'voting_open' THEN
    RAISE EXCEPTION 'Voting is not currently open for this election.';
  END IF;

  IF v_election.voting_ends_at IS NOT NULL AND now() > v_election.voting_ends_at THEN
    RAISE EXCEPTION 'The voting window has closed.';
  END IF;

  -- Lock delegate row to serialize any concurrent double-submit attempts
  SELECT id, election_id, kyc_status
  INTO v_delegate
  FROM public.election_delegates
  WHERE id = p_delegate_id
    AND election_id = p_election_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Accredited delegate record not found.';
  END IF;

  IF v_delegate.kyc_status <> 'approved' THEN
    RAISE EXCEPTION 'Your accreditation (KYC) has not been approved for voting.';
  END IF;

  -- Fast idempotent check for mid-flight retry after network drop
  IF EXISTS (
    SELECT 1
    FROM public.election_turnout t
    WHERE t.election_id = p_election_id
      AND t.round_number = v_election.current_round
      AND t.delegate_id = p_delegate_id
  ) THEN
    RETURN jsonb_build_object(
      'already_voted', true,
      'round_number', v_election.current_round
    );
  END IF;

  IF p_selections IS NULL OR jsonb_typeof(p_selections) <> 'array' THEN
    RAISE EXCEPTION 'Ballot selections must be a JSON array.';
  END IF;

  SELECT count(*)::integer
  INTO v_active_race_count
  FROM public.election_round_races rr
  WHERE rr.election_id = p_election_id
    AND rr.round_number = v_election.current_round;

  IF v_active_race_count < 1 THEN
    RAISE EXCEPTION 'No active races are configured for round %.', v_election.current_round;
  END IF;

  IF jsonb_array_length(p_selections) <> v_active_race_count THEN
    RAISE EXCEPTION 'Ballot must include exactly one selection for each of the % active positions.', v_active_race_count;
  END IF;

  SELECT count(DISTINCT (elem ->> 'race_id'))::integer
  INTO v_distinct_input_races
  FROM jsonb_array_elements(p_selections) AS elem
  WHERE (elem ->> 'race_id') IS NOT NULL;

  IF v_distinct_input_races <> v_active_race_count THEN
    RAISE EXCEPTION 'Duplicate or missing race_id detected in ballot selections.';
  END IF;

  -- Record turnout first (inside transaction; rolls back automatically if any validation raises)
  BEGIN
    INSERT INTO public.election_turnout (election_id, round_number, delegate_id, voted_at)
    VALUES (p_election_id, v_election.current_round, p_delegate_id, now());
  EXCEPTION WHEN unique_violation THEN
    RETURN jsonb_build_object(
      'already_voted', true,
      'round_number', v_election.current_round
    );
  END;

  -- Validate and seal anonymous ballot rows for every active race in this round
  FOR v_race IN
    SELECT
      rr.race_id,
      rr.ballot_mode,
      rr.eligible_candidate_ids,
      r.position_title,
      COALESCE(rr.seats_to_fill, r.seats_to_fill) AS seats_to_fill,
      r.allow_abstain
    FROM public.election_round_races rr
    JOIN public.election_races r ON r.id = rr.race_id
    WHERE rr.election_id = p_election_id
      AND rr.round_number = v_election.current_round
    ORDER BY r.display_order ASC
  LOOP
    SELECT elem
    INTO v_sel
    FROM jsonb_array_elements(p_selections) AS elem
    WHERE (elem ->> 'race_id') = v_race.race_id::text
    LIMIT 1;

    IF v_sel IS NULL THEN
      RAISE EXCEPTION 'Missing ballot selection for position: %.', v_race.position_title;
    END IF;

    v_choice := v_sel ->> 'ballot_choice';
    IF v_choice IS NULL OR v_choice NOT IN ('candidate', 'for', 'against', 'abstain') THEN
      RAISE EXCEPTION 'Invalid ballot choice for position: %.', v_race.position_title;
    END IF;

    SELECT COALESCE(array_agg(c.id), '{}'::uuid[])
    INTO v_eligible_ids
    FROM public.election_candidates c
    WHERE c.race_id = v_race.race_id
      AND c.is_active = true
      AND (v_race.eligible_candidate_ids IS NULL OR c.id = ANY(v_race.eligible_candidate_ids));

    v_race_ballot_id := gen_random_uuid();

    IF v_choice = 'abstain' THEN
      IF NOT v_race.allow_abstain THEN
        RAISE EXCEPTION 'Abstention is not permitted for position: %.', v_race.position_title;
      END IF;

      IF (v_sel ->> 'candidate_id') IS NOT NULL
         OR (v_sel ? 'candidate_ids' AND jsonb_typeof(v_sel -> 'candidate_ids') = 'array' AND jsonb_array_length(v_sel -> 'candidate_ids') > 0) THEN
        RAISE EXCEPTION 'Abstain selection must not specify a candidate for position: %.', v_race.position_title;
      END IF;

      INSERT INTO app_private.election_ballots (
        election_id, race_id, round_number, race_ballot_id, candidate_id, ballot_choice
      ) VALUES (
        p_election_id, v_race.race_id, v_election.current_round, v_race_ballot_id, NULL, 'abstain'
      );

    ELSIF v_race.ballot_mode = 'unopposed' THEN
      IF v_choice NOT IN ('for', 'against') THEN
        RAISE EXCEPTION 'Unopposed position "%" requires for, against, or abstain.', v_race.position_title;
      END IF;

      IF cardinality(v_eligible_ids) <> 1 THEN
        RAISE EXCEPTION 'Unopposed position "%" does not have exactly one eligible candidate.', v_race.position_title;
      END IF;

      BEGIN
        v_single_cand_id := NULLIF(v_sel ->> 'candidate_id', '')::uuid;
      EXCEPTION WHEN invalid_text_representation THEN
        RAISE EXCEPTION 'Invalid candidate_id for position: %.', v_race.position_title;
      END;

      IF v_single_cand_id IS NULL OR v_single_cand_id <> v_eligible_ids[1] THEN
        RAISE EXCEPTION 'Selected candidate does not match the unopposed nominee for "%".', v_race.position_title;
      END IF;

      INSERT INTO app_private.election_ballots (
        election_id, race_id, round_number, race_ballot_id, candidate_id, ballot_choice
      ) VALUES (
        p_election_id, v_race.race_id, v_election.current_round, v_race_ballot_id, v_single_cand_id, v_choice
      );

    ELSE
      -- Contested race (single-seat or multi-seat via candidate_ids array)
      IF v_choice <> 'candidate' THEN
        RAISE EXCEPTION 'Contested position "%" requires candidate selection or abstain.', v_race.position_title;
      END IF;

      v_selected_ids := '{}'::uuid[];

      IF v_sel ? 'candidate_ids' AND v_sel -> 'candidate_ids' IS NOT NULL AND jsonb_typeof(v_sel -> 'candidate_ids') <> 'null' THEN
        IF jsonb_typeof(v_sel -> 'candidate_ids') <> 'array' THEN
          RAISE EXCEPTION 'candidate_ids must be an array for position: %.', v_race.position_title;
        END IF;
        BEGIN
          SELECT COALESCE(array_agg(val::uuid), '{}'::uuid[])
          INTO v_selected_ids
          FROM jsonb_array_elements_text(v_sel -> 'candidate_ids') AS val;
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'Invalid UUID in candidate_ids for position: %.', v_race.position_title;
        END;
      ELSIF NULLIF(v_sel ->> 'candidate_id', '') IS NOT NULL THEN
        BEGIN
          v_selected_ids := ARRAY[(v_sel ->> 'candidate_id')::uuid];
        EXCEPTION WHEN invalid_text_representation THEN
          RAISE EXCEPTION 'Invalid candidate_id for position: %.', v_race.position_title;
        END;
      END IF;

      IF cardinality(v_selected_ids) < 1 OR cardinality(v_selected_ids) > v_race.seats_to_fill THEN
        RAISE EXCEPTION 'Position "%" requires between 1 and % candidate selection(s).',
          v_race.position_title, v_race.seats_to_fill;
      END IF;

      IF (SELECT count(DISTINCT x) FROM unnest(v_selected_ids) AS x) <> cardinality(v_selected_ids) THEN
        RAISE EXCEPTION 'Duplicate candidate selections are not allowed for position: %.', v_race.position_title;
      END IF;

      FOREACH v_cid IN ARRAY v_selected_ids
      LOOP
        IF NOT (v_cid = ANY(v_eligible_ids)) THEN
          RAISE EXCEPTION 'Selected candidate is not eligible for position: %.', v_race.position_title;
        END IF;

        INSERT INTO app_private.election_ballots (
          election_id, race_id, round_number, race_ballot_id, candidate_id, ballot_choice
        ) VALUES (
          p_election_id, v_race.race_id, v_election.current_round, v_race_ballot_id, v_cid, 'candidate'
        );
      END LOOP;
    END IF;
  END LOOP;

  -- Generate unbiased random receipt code SLA-XXXX-XXXX via extensions.gen_random_bytes
  LOOP
    v_attempts := v_attempts + 1;
    IF v_attempts > 20 THEN
      RAISE EXCEPTION 'Unable to generate a unique ballot receipt code.';
    END IF;

    v_bytes := extensions.gen_random_bytes(8);
    v_code := 'SLA-'
      || substr(v_alphabet, (get_byte(v_bytes, 0) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 1) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 2) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 3) % 32) + 1, 1)
      || '-'
      || substr(v_alphabet, (get_byte(v_bytes, 4) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 5) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 6) % 32) + 1, 1)
      || substr(v_alphabet, (get_byte(v_bytes, 7) % 32) + 1, 1);

    BEGIN
      INSERT INTO app_private.election_ballot_receipts (election_id, round_number, receipt_code)
      VALUES (p_election_id, v_election.current_round, v_code);
      EXIT;
    EXCEPTION WHEN unique_violation THEN
      -- Retry with fresh entropy
    END;
  END LOOP;

  RETURN jsonb_build_object(
    'already_voted', false,
    'round_number', v_election.current_round,
    'receipt_code', v_code
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.cast_delegate_ballot(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.cast_delegate_ballot(uuid, uuid, jsonb) TO service_role;

-- 5.4 Atomic voting closure (acquires FOR UPDATE so in-flight FOR SHARE ballots finish cleanly)
CREATE OR REPLACE FUNCTION app_private.close_election_voting(p_election_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_election public.elections%ROWTYPE;
  v_turnout_count integer;
BEGIN
  SELECT *
  INTO v_election
  FROM public.elections
  WHERE id = p_election_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Election not found.';
  END IF;

  IF v_election.status <> 'voting_open' THEN
    RAISE EXCEPTION 'Cannot close voting: election status is "%".', v_election.status;
  END IF;

  UPDATE public.elections
  SET status = 'voting_closed',
      voting_ends_at = LEAST(COALESCE(voting_ends_at, now()), now()),
      updated_at = now()
  WHERE id = p_election_id;

  SELECT count(*)::integer
  INTO v_turnout_count
  FROM public.election_turnout
  WHERE election_id = p_election_id
    AND round_number = v_election.current_round;

  RETURN jsonb_build_object(
    'election_id', p_election_id,
    'round_number', v_election.current_round,
    'status', 'voting_closed',
    'turnout_count', v_turnout_count
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.close_election_voting(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.close_election_voting(uuid) TO service_role;

-- 5.5 Atomic unseal, reconciliation & certification
CREATE OR REPLACE FUNCTION app_private.unseal_and_certify_round(
  p_election_id uuid,
  p_officer_1 uuid,
  p_officer_2 uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_election public.elections%ROWTYPE;
  v_valid_officers integer;
  v_total_eligible integer;
  v_accredited integer;
  v_quorum_required integer;
  v_turnout_count integer;
  v_receipt_count integer;
  v_stray_ballots integer;
  v_quorum_met boolean;
  v_certified_at timestamptz := now();
  v_race RECORD;
  v_race_submissions integer;
  v_race_rows integer;
  v_invalid_multi_ballots integer;
  v_abstain_count integer;
  v_cand RECORD;
  v_for_count integer;
  v_against_count integer;
  v_tallies jsonb;
  v_outcome text;
  v_winner_id uuid;
  v_winner_ids uuid[];
  v_tied_ids uuid[];
  v_total_cand_votes integer;
  v_positive_cand_count integer;
  v_cutoff_votes integer;
  v_next_votes integer;
BEGIN
  IF p_officer_1 IS NULL OR p_officer_2 IS NULL OR p_officer_1 = p_officer_2 THEN
    RAISE EXCEPTION 'Two distinct Electoral Officers are required to unseal and certify results.';
  END IF;

  SELECT count(*)::integer
  INTO v_valid_officers
  FROM public.profiles p
  WHERE p.id IN (p_officer_1, p_officer_2)
    AND p.role = 'electoral_officer'
    AND p.is_active = true
    AND p.must_change_password = false;

  IF v_valid_officers <> 2 THEN
    RAISE EXCEPTION 'Both certifying officers must be active Electoral Officer accounts.';
  END IF;

  SELECT *
  INTO v_election
  FROM public.elections
  WHERE id = p_election_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Election not found.';
  END IF;

  IF v_election.status <> 'voting_closed' THEN
    RAISE EXCEPTION 'Results can only be unsealed after voting is closed (current status: %).', v_election.status;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.election_round_summaries s
    WHERE s.election_id = p_election_id
      AND s.round_number = v_election.current_round
  ) THEN
    RAISE EXCEPTION 'Round % has already been certified.', v_election.current_round;
  END IF;

  SELECT count(*)::integer
  INTO v_total_eligible
  FROM public.election_delegates
  WHERE election_id = p_election_id;

  SELECT count(*)::integer
  INTO v_accredited
  FROM public.election_delegates
  WHERE election_id = p_election_id
    AND kyc_status = 'approved';

  v_quorum_required := CEIL(v_total_eligible::numeric * v_election.quorum_percentage::numeric / 100.0)::integer;

  SELECT count(*)::integer
  INTO v_turnout_count
  FROM public.election_turnout
  WHERE election_id = p_election_id
    AND round_number = v_election.current_round;

  SELECT count(*)::integer
  INTO v_receipt_count
  FROM app_private.election_ballot_receipts
  WHERE election_id = p_election_id
    AND round_number = v_election.current_round;

  IF v_turnout_count <> v_receipt_count THEN
    RAISE EXCEPTION 'Ballot box integrity check failed: turnout count (%) does not match receipt count (%).',
      v_turnout_count, v_receipt_count;
  END IF;

  -- Ensure no stray ballot rows exist for races outside election_round_races
  SELECT count(*)::integer
  INTO v_stray_ballots
  FROM app_private.election_ballots b
  WHERE b.election_id = p_election_id
    AND b.round_number = v_election.current_round
    AND NOT EXISTS (
      SELECT 1
      FROM public.election_round_races rr
      WHERE rr.election_id = p_election_id
        AND rr.round_number = v_election.current_round
        AND rr.race_id = b.race_id
    );

  IF v_stray_ballots > 0 THEN
    RAISE EXCEPTION 'Ballot box integrity check failed: % stray ballot row(s) detected.', v_stray_ballots;
  END IF;

  v_quorum_met := (v_quorum_required > 0 AND v_turnout_count >= v_quorum_required);

  -- Verify every active race reconciles cleanly before writing results
  FOR v_race IN
    SELECT
      rr.race_id,
      rr.ballot_mode,
      rr.eligible_candidate_ids,
      r.position_title,
      COALESCE(rr.seats_to_fill, r.seats_to_fill) AS seats_to_fill
    FROM public.election_round_races rr
    JOIN public.election_races r ON r.id = rr.race_id
    WHERE rr.election_id = p_election_id
      AND rr.round_number = v_election.current_round
    ORDER BY r.display_order ASC
  LOOP
    SELECT
      count(DISTINCT b.race_ballot_id)::integer,
      count(*)::integer
    INTO v_race_submissions, v_race_rows
    FROM app_private.election_ballots b
    WHERE b.election_id = p_election_id
      AND b.round_number = v_election.current_round
      AND b.race_id = v_race.race_id;

    IF v_race_submissions <> v_turnout_count THEN
      RAISE EXCEPTION 'Integrity check failed on "%": ballot submissions (%) != turnout (%).',
        v_race.position_title, v_race_submissions, v_turnout_count;
    END IF;

    IF v_race.seats_to_fill = 1 AND v_race_rows <> v_turnout_count THEN
      RAISE EXCEPTION 'Integrity check failed on single-seat race "%": ballot rows (%) != turnout (%).',
        v_race.position_title, v_race_rows, v_turnout_count;
    END IF;

    IF v_race.seats_to_fill > 1 THEN
      SELECT count(*)::integer
      INTO v_invalid_multi_ballots
      FROM (
        SELECT
          b.race_ballot_id,
          count(*) AS row_cnt,
          bool_or(b.ballot_choice = 'abstain') AS has_abstain
        FROM app_private.election_ballots b
        WHERE b.election_id = p_election_id
          AND b.round_number = v_election.current_round
          AND b.race_id = v_race.race_id
        GROUP BY b.race_ballot_id
      ) grouped
      WHERE grouped.row_cnt > v_race.seats_to_fill
         OR (grouped.has_abstain AND grouped.row_cnt > 1);

      IF v_invalid_multi_ballots > 0 THEN
        RAISE EXCEPTION 'Integrity check failed on multi-seat race "%": % invalid ballot grouping(s).',
          v_race.position_title, v_invalid_multi_ballots;
      END IF;
    END IF;

    SELECT count(*)::integer
    INTO v_abstain_count
    FROM app_private.election_ballots b
    WHERE b.election_id = p_election_id
      AND b.round_number = v_election.current_round
      AND b.race_id = v_race.race_id
      AND b.ballot_choice = 'abstain';

    v_winner_id := NULL;
    v_winner_ids := '{}'::uuid[];
    v_tied_ids := '{}'::uuid[];
    v_tallies := '[]'::jsonb;

    IF v_race.ballot_mode = 'unopposed' THEN
      SELECT c.id, c.full_name
      INTO v_cand
      FROM public.election_candidates c
      WHERE c.race_id = v_race.race_id
        AND c.is_active = true
        AND (v_race.eligible_candidate_ids IS NULL OR c.id = ANY(v_race.eligible_candidate_ids))
      ORDER BY c.display_order ASC
      LIMIT 1;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Unopposed race "%" has no active eligible candidate.', v_race.position_title;
      END IF;

      SELECT
        count(*) FILTER (WHERE b.ballot_choice = 'for')::integer,
        count(*) FILTER (WHERE b.ballot_choice = 'against')::integer
      INTO v_for_count, v_against_count
      FROM app_private.election_ballots b
      WHERE b.election_id = p_election_id
        AND b.round_number = v_election.current_round
        AND b.race_id = v_race.race_id
        AND b.candidate_id = v_cand.id;

      v_tallies := jsonb_build_array(
        jsonb_build_object(
          'candidate_id', v_cand.id,
          'full_name', v_cand.full_name,
          'votes', v_for_count,
          'votes_for', v_for_count,
          'votes_against', v_against_count,
          'percentage', COALESCE(ROUND((v_for_count::numeric * 100.0) / NULLIF(v_turnout_count, 0), 2), 0),
          'percentage_for', COALESCE(ROUND((v_for_count::numeric * 100.0) / NULLIF(v_turnout_count, 0), 2), 0),
          'percentage_against', COALESCE(ROUND((v_against_count::numeric * 100.0) / NULLIF(v_turnout_count, 0), 2), 0)
        )
      );

      IF NOT v_quorum_met THEN
        v_outcome := 'no_quorum';
      ELSIF v_for_count > v_against_count THEN
        v_outcome := 'elected';
        v_winner_id := v_cand.id;
        v_winner_ids := ARRAY[v_cand.id];
      ELSIF v_for_count = v_against_count AND v_for_count > 0 THEN
        v_outcome := 'tied';
        v_tied_ids := ARRAY[v_cand.id];
      ELSE
        v_outcome := 'not_carried';
      END IF;

    ELSE
      -- Contested race (handles both 1-seat and multi-seat)
      WITH eligible_cands AS (
        SELECT c.id, c.full_name, c.display_order
        FROM public.election_candidates c
        WHERE c.race_id = v_race.race_id
          AND c.is_active = true
          AND (v_race.eligible_candidate_ids IS NULL OR c.id = ANY(v_race.eligible_candidate_ids))
      ),
      tallied AS (
        SELECT
          ec.id AS candidate_id,
          ec.full_name,
          ec.display_order,
          count(b.id)::integer AS votes
        FROM eligible_cands ec
        LEFT JOIN app_private.election_ballots b
          ON b.election_id = p_election_id
         AND b.round_number = v_election.current_round
         AND b.race_id = v_race.race_id
         AND b.candidate_id = ec.id
         AND b.ballot_choice = 'candidate'
        GROUP BY ec.id, ec.full_name, ec.display_order
      ),
      ordered AS (
        SELECT
          candidate_id,
          full_name,
          votes,
          COALESCE(ROUND((votes::numeric * 100.0) / NULLIF(v_turnout_count, 0), 2), 0) AS percentage,
          row_number() OVER (ORDER BY votes DESC, display_order ASC, full_name ASC) AS rn
        FROM tallied
      )
      SELECT
        COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'candidate_id', o.candidate_id,
              'full_name', o.full_name,
              'votes', o.votes,
              'percentage', o.percentage
            )
            ORDER BY o.rn ASC
          ),
          '[]'::jsonb
        ),
        COALESCE(sum(o.votes), 0)::integer,
        count(*) FILTER (WHERE o.votes > 0)::integer,
        MAX(o.votes) FILTER (WHERE o.rn = v_race.seats_to_fill)::integer,
        MAX(o.votes) FILTER (WHERE o.rn = v_race.seats_to_fill + 1)::integer
      INTO
        v_tallies,
        v_total_cand_votes,
        v_positive_cand_count,
        v_cutoff_votes,
        v_next_votes
      FROM ordered o;

      IF NOT v_quorum_met THEN
        v_outcome := 'no_quorum';
      ELSIF v_total_cand_votes = 0 OR v_positive_cand_count = 0 THEN
        v_outcome := 'not_carried';
      ELSIF v_positive_cand_count <= v_race.seats_to_fill THEN
        -- All positive-vote candidates fit cleanly within available seats
        SELECT COALESCE(array_agg((elem ->> 'candidate_id')::uuid), '{}'::uuid[])
        INTO v_winner_ids
        FROM jsonb_array_elements(v_tallies) AS elem
        WHERE (elem ->> 'votes')::integer > 0;

        v_outcome := 'elected';
        IF v_race.seats_to_fill = 1 AND cardinality(v_winner_ids) = 1 THEN
          v_winner_id := v_winner_ids[1];
        END IF;
      ELSIF v_next_votes IS NULL OR v_cutoff_votes > v_next_votes THEN
        -- Strict cutoff separates top seats_to_fill winners
        SELECT COALESCE(array_agg((elem ->> 'candidate_id')::uuid), '{}'::uuid[])
        INTO v_winner_ids
        FROM jsonb_array_elements(v_tallies) AS elem
        WHERE (elem ->> 'votes')::integer >= v_cutoff_votes;

        v_outcome := 'elected';
        IF v_race.seats_to_fill = 1 AND cardinality(v_winner_ids) = 1 THEN
          v_winner_id := v_winner_ids[1];
        END IF;
      ELSE
        -- Tie at the cutoff boundary (includes 1-seat ties and multi-seat last-seat ties)
        SELECT COALESCE(array_agg((elem ->> 'candidate_id')::uuid), '{}'::uuid[])
        INTO v_winner_ids
        FROM jsonb_array_elements(v_tallies) AS elem
        WHERE (elem ->> 'votes')::integer > v_cutoff_votes;

        SELECT COALESCE(array_agg((elem ->> 'candidate_id')::uuid), '{}'::uuid[])
        INTO v_tied_ids
        FROM jsonb_array_elements(v_tallies) AS elem
        WHERE (elem ->> 'votes')::integer = v_cutoff_votes;

        v_outcome := 'tied';
        v_winner_id := NULL;
      END IF;
    END IF;

    INSERT INTO public.election_results (
      election_id,
      round_number,
      race_id,
      ballot_mode,
      seats_to_fill,
      total_ballots,
      abstain_count,
      candidate_tallies,
      winner_candidate_id,
      winner_candidate_ids,
      tied_candidate_ids,
      outcome,
      certified_at
    ) VALUES (
      p_election_id,
      v_election.current_round,
      v_race.race_id,
      v_race.ballot_mode,
      v_race.seats_to_fill,
      v_turnout_count,
      v_abstain_count,
      v_tallies,
      v_winner_id,
      v_winner_ids,
      v_tied_ids,
      v_outcome,
      v_certified_at
    );
  END LOOP;

  -- Record certified round summary
  INSERT INTO public.election_round_summaries (
    election_id,
    round_number,
    total_eligible_count,
    accredited_count,
    quorum_required,
    ballots_cast_count,
    quorum_met,
    integrity_verified,
    certified_at,
    certified_by_1,
    certified_by_2
  ) VALUES (
    p_election_id,
    v_election.current_round,
    v_total_eligible,
    v_accredited,
    v_quorum_required,
    v_turnout_count,
    v_quorum_met,
    true,
    v_certified_at,
    p_officer_1,
    p_officer_2
  );

  -- Publish alphabetically sorted receipt codes (zero insertion-order or voter leakage)
  INSERT INTO public.election_published_receipts (election_id, round_number, receipt_code)
  SELECT r.election_id, r.round_number, r.receipt_code
  FROM app_private.election_ballot_receipts r
  WHERE r.election_id = p_election_id
    AND r.round_number = v_election.current_round
  ORDER BY r.receipt_code ASC;

  UPDATE public.elections
  SET status = 'certified',
      updated_at = now()
  WHERE id = p_election_id;

  RETURN jsonb_build_object(
    'election_id', p_election_id,
    'round_number', v_election.current_round,
    'total_eligible_count', v_total_eligible,
    'accredited_count', v_accredited,
    'quorum_required', v_quorum_required,
    'ballots_cast_count', v_turnout_count,
    'quorum_met', v_quorum_met,
    'integrity_verified', true,
    'certified_at', v_certified_at
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.unseal_and_certify_round(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.unseal_and_certify_round(uuid, uuid, uuid) TO service_role;

-- 5.6 Delegate Session & Auth Rate-Limit Helpers (keeps app_private unexposed to PostgREST)
CREATE OR REPLACE FUNCTION app_private.create_delegate_session(
  p_election_id uuid,
  p_delegate_id uuid,
  p_token_hash text,
  p_session_scope text,
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_id uuid;
BEGIN
  INSERT INTO app_private.election_delegate_sessions (
    election_id, delegate_id, token_hash, session_scope, expires_at
  ) VALUES (
    p_election_id, p_delegate_id, p_token_hash, p_session_scope, p_expires_at
  )
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION app_private.create_delegate_session(uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.create_delegate_session(uuid, uuid, text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION app_private.validate_delegate_session(p_token_hash text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sess app_private.election_delegate_sessions%ROWTYPE;
BEGIN
  SELECT *
  INTO v_sess
  FROM app_private.election_delegate_sessions
  WHERE token_hash = p_token_hash
    AND revoked_at IS NULL
    AND expires_at > now()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('valid', false);
  END IF;

  RETURN jsonb_build_object(
    'valid', true,
    'session_id', v_sess.id,
    'election_id', v_sess.election_id,
    'delegate_id', v_sess.delegate_id,
    'session_scope', v_sess.session_scope,
    'expires_at', v_sess.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.validate_delegate_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.validate_delegate_session(text) TO service_role;

CREATE OR REPLACE FUNCTION app_private.promote_delegate_session(
  p_token_hash text,
  p_new_scope text,
  p_new_expires_at timestamptz
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated integer;
BEGIN
  UPDATE app_private.election_delegate_sessions
  SET session_scope = p_new_scope,
      expires_at = p_new_expires_at
  WHERE token_hash = p_token_hash
    AND revoked_at IS NULL
    AND expires_at > now();

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION app_private.promote_delegate_session(text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.promote_delegate_session(text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION app_private.revoke_delegate_session(p_token_hash text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated integer;
BEGIN
  UPDATE app_private.election_delegate_sessions
  SET revoked_at = now()
  WHERE token_hash = p_token_hash
    AND revoked_at IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated > 0;
END;
$$;

REVOKE ALL ON FUNCTION app_private.revoke_delegate_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.revoke_delegate_session(text) TO service_role;

CREATE OR REPLACE FUNCTION app_private.revoke_all_delegate_sessions(p_delegate_id uuid)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_updated integer;
BEGIN
  UPDATE app_private.election_delegate_sessions
  SET revoked_at = now()
  WHERE delegate_id = p_delegate_id
    AND revoked_at IS NULL;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$$;

REVOKE ALL ON FUNCTION app_private.revoke_all_delegate_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.revoke_all_delegate_sessions(uuid) TO service_role;

CREATE OR REPLACE FUNCTION app_private.check_and_bump_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window_seconds integer,
  p_block_seconds integer,
  p_increment boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_row app_private.election_auth_rate_limits%ROWTYPE;
  v_attempts integer;
  v_window_start timestamptz;
  v_blocked_until timestamptz;
BEGIN
  INSERT INTO app_private.election_auth_rate_limits (bucket_key, attempts, window_started_at, blocked_until)
  VALUES (p_bucket_key, 0, v_now, NULL)
  ON CONFLICT (bucket_key) DO NOTHING;

  SELECT *
  INTO v_row
  FROM app_private.election_auth_rate_limits
  WHERE bucket_key = p_bucket_key
  FOR UPDATE;

  IF v_row.blocked_until IS NOT NULL AND v_row.blocked_until > v_now THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'attempts', v_row.attempts,
      'blocked_until', v_row.blocked_until,
      'retry_after_seconds', GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_row.blocked_until - v_now)))::integer)
    );
  END IF;

  IF (v_row.window_started_at + make_interval(secs => p_window_seconds) <= v_now)
     OR (v_row.blocked_until IS NOT NULL AND v_row.blocked_until <= v_now) THEN
    v_attempts := 0;
    v_window_start := v_now;
    v_blocked_until := NULL;
  ELSE
    v_attempts := v_row.attempts;
    v_window_start := v_row.window_started_at;
    v_blocked_until := NULL;
  END IF;

  IF NOT p_increment THEN
    IF v_attempts <> v_row.attempts OR v_window_start <> v_row.window_started_at OR v_row.blocked_until IS NOT NULL THEN
      UPDATE app_private.election_auth_rate_limits
      SET attempts = v_attempts,
          window_started_at = v_window_start,
          blocked_until = NULL
      WHERE bucket_key = p_bucket_key;
    END IF;

    RETURN jsonb_build_object(
      'allowed', true,
      'attempts', v_attempts,
      'blocked_until', NULL,
      'retry_after_seconds', 0
    );
  END IF;

  v_attempts := v_attempts + 1;
  IF v_attempts >= p_max_attempts THEN
    v_blocked_until := v_now + make_interval(secs => p_block_seconds);
    UPDATE app_private.election_auth_rate_limits
    SET attempts = v_attempts,
        window_started_at = v_window_start,
        blocked_until = v_blocked_until
    WHERE bucket_key = p_bucket_key;

    RETURN jsonb_build_object(
      'allowed', false,
      'attempts', v_attempts,
      'blocked_until', v_blocked_until,
      'retry_after_seconds', GREATEST(1, p_block_seconds)
    );
  END IF;

  UPDATE app_private.election_auth_rate_limits
  SET attempts = v_attempts,
      window_started_at = v_window_start,
      blocked_until = NULL
  WHERE bucket_key = p_bucket_key;

  RETURN jsonb_build_object(
    'allowed', true,
    'attempts', v_attempts,
    'blocked_until', NULL,
    'retry_after_seconds', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.check_and_bump_rate_limit(text, integer, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.check_and_bump_rate_limit(text, integer, integer, integer, boolean) TO service_role;

CREATE OR REPLACE FUNCTION app_private.reset_rate_limit(p_bucket_key text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  DELETE FROM app_private.election_auth_rate_limits
  WHERE bucket_key = p_bucket_key;
$$;

REVOKE ALL ON FUNCTION app_private.reset_rate_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.reset_rate_limit(text) TO service_role;

-- Atomic per-delegate authentication failure counter & lockout transition (prevents race under-counting)
CREATE OR REPLACE FUNCTION app_private.record_delegate_auth_failure(
  p_delegate_id uuid,
  p_cooldown_threshold integer DEFAULT 5,
  p_cooldown_seconds integer DEFAULT 900,
  p_lock_threshold integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := now();
  v_attempts integer;
  v_locked_until timestamptz;
  v_perm_locked boolean;
  v_cooldown_triggered boolean := false;
BEGIN
  SELECT
    d.failed_login_attempts,
    d.locked_until,
    d.is_permanently_locked
  INTO v_attempts, v_locked_until, v_perm_locked
  FROM public.election_delegates d
  WHERE d.id = p_delegate_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'found', false,
      'failed_login_attempts', 0,
      'cooldown_triggered', false,
      'is_permanently_locked', false,
      'locked_until', NULL,
      'retry_after_seconds', 0
    );
  END IF;

  IF v_perm_locked THEN
    RETURN jsonb_build_object(
      'found', true,
      'failed_login_attempts', v_attempts,
      'cooldown_triggered', false,
      'is_permanently_locked', true,
      'locked_until', NULL,
      'retry_after_seconds', 0
    );
  END IF;

  v_attempts := v_attempts + 1;

  IF v_attempts >= p_lock_threshold THEN
    v_perm_locked := true;
    v_locked_until := NULL;
  ELSIF p_cooldown_threshold > 0
        AND v_attempts >= p_cooldown_threshold
        AND (v_attempts % p_cooldown_threshold) = 0 THEN
    v_cooldown_triggered := true;
    v_locked_until := v_now + make_interval(secs => GREATEST(1, p_cooldown_seconds));
  ELSE
    v_locked_until := CASE
      WHEN v_locked_until IS NOT NULL AND v_locked_until > v_now THEN v_locked_until
      ELSE NULL
    END;
  END IF;

  UPDATE public.election_delegates
  SET failed_login_attempts = v_attempts,
      locked_until = v_locked_until,
      is_permanently_locked = v_perm_locked,
      updated_at = v_now
  WHERE id = p_delegate_id;

  RETURN jsonb_build_object(
    'found', true,
    'failed_login_attempts', v_attempts,
    'cooldown_triggered', v_cooldown_triggered,
    'is_permanently_locked', v_perm_locked,
    'locked_until', v_locked_until,
    'retry_after_seconds', CASE
      WHEN v_locked_until IS NOT NULL AND v_locked_until > v_now
        THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_locked_until - v_now)))::integer)
      ELSE 0
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION app_private.record_delegate_auth_failure(uuid, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.record_delegate_auth_failure(uuid, integer, integer, integer) TO service_role;

-- 5.7 Thin `service_role`-only `public.rpc_*` dispatchers for PostgREST / Edge Function invocation
-- (app_private stays completely unexposed to PostgREST; anon & authenticated have zero EXECUTE privilege)
CREATE OR REPLACE FUNCTION public.rpc_compute_approved_roll_hash(p_election_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.compute_approved_roll_hash(p_election_id);
$$;
REVOKE ALL ON FUNCTION public.rpc_compute_approved_roll_hash(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_compute_approved_roll_hash(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_review_delegate_kyc(
  p_delegate_id uuid,
  p_officer_id uuid,
  p_decision text,
  p_rejection_reason text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.review_delegate_kyc(p_delegate_id, p_officer_id, p_decision, p_rejection_reason);
$$;
REVOKE ALL ON FUNCTION public.rpc_review_delegate_kyc(uuid, uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_review_delegate_kyc(uuid, uuid, text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_cast_delegate_ballot(
  p_election_id uuid,
  p_delegate_id uuid,
  p_selections jsonb
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.cast_delegate_ballot(p_election_id, p_delegate_id, p_selections);
$$;
REVOKE ALL ON FUNCTION public.rpc_cast_delegate_ballot(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_cast_delegate_ballot(uuid, uuid, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_close_election_voting(p_election_id uuid)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.close_election_voting(p_election_id);
$$;
REVOKE ALL ON FUNCTION public.rpc_close_election_voting(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_close_election_voting(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_unseal_and_certify_round(
  p_election_id uuid,
  p_officer_1 uuid,
  p_officer_2 uuid
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.unseal_and_certify_round(p_election_id, p_officer_1, p_officer_2);
$$;
REVOKE ALL ON FUNCTION public.rpc_unseal_and_certify_round(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_unseal_and_certify_round(uuid, uuid, uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_create_delegate_session(
  p_election_id uuid,
  p_delegate_id uuid,
  p_token_hash text,
  p_session_scope text,
  p_expires_at timestamptz
)
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.create_delegate_session(
    p_election_id, p_delegate_id, p_token_hash, p_session_scope, p_expires_at
  );
$$;
REVOKE ALL ON FUNCTION public.rpc_create_delegate_session(uuid, uuid, text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_create_delegate_session(uuid, uuid, text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_validate_delegate_session(p_token_hash text)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.validate_delegate_session(p_token_hash);
$$;
REVOKE ALL ON FUNCTION public.rpc_validate_delegate_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_validate_delegate_session(text) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_promote_delegate_session(
  p_token_hash text,
  p_new_scope text,
  p_new_expires_at timestamptz
)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.promote_delegate_session(p_token_hash, p_new_scope, p_new_expires_at);
$$;
REVOKE ALL ON FUNCTION public.rpc_promote_delegate_session(text, text, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_promote_delegate_session(text, text, timestamptz) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_revoke_delegate_session(p_token_hash text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.revoke_delegate_session(p_token_hash);
$$;
REVOKE ALL ON FUNCTION public.rpc_revoke_delegate_session(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_revoke_delegate_session(text) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_revoke_all_delegate_sessions(p_delegate_id uuid)
RETURNS integer
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.revoke_all_delegate_sessions(p_delegate_id);
$$;
REVOKE ALL ON FUNCTION public.rpc_revoke_all_delegate_sessions(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_revoke_all_delegate_sessions(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_check_and_bump_rate_limit(
  p_bucket_key text,
  p_max_attempts integer,
  p_window_seconds integer,
  p_block_seconds integer,
  p_increment boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.check_and_bump_rate_limit(
    p_bucket_key, p_max_attempts, p_window_seconds, p_block_seconds, p_increment
  );
$$;
REVOKE ALL ON FUNCTION public.rpc_check_and_bump_rate_limit(text, integer, integer, integer, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_check_and_bump_rate_limit(text, integer, integer, integer, boolean) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_reset_rate_limit(p_bucket_key text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.reset_rate_limit(p_bucket_key);
$$;
REVOKE ALL ON FUNCTION public.rpc_reset_rate_limit(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_reset_rate_limit(text) TO service_role;

CREATE OR REPLACE FUNCTION public.rpc_record_delegate_auth_failure(
  p_delegate_id uuid,
  p_cooldown_threshold integer DEFAULT 5,
  p_cooldown_seconds integer DEFAULT 900,
  p_lock_threshold integer DEFAULT 10
)
RETURNS jsonb
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT app_private.record_delegate_auth_failure(
    p_delegate_id, p_cooldown_threshold, p_cooldown_seconds, p_lock_threshold
  );
$$;
REVOKE ALL ON FUNCTION public.rpc_record_delegate_auth_failure(uuid, integer, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rpc_record_delegate_auth_failure(uuid, integer, integer, integer) TO service_role;

-- ============================================================================
-- 6. Idempotent 2026 Sierra Leone Aquatics Elective General Assembly Seed
-- ============================================================================

DO $$
DECLARE
  v_election_id uuid;
  v_race_id uuid;
  v_photo text;
BEGIN
  -- 6.1 Election record (created in 'draft')
  INSERT INTO public.elections (
    slug,
    title,
    description,
    status,
    current_round,
    quorum_percentage,
    other_appointments
  ) VALUES (
    '2026-elective-general-assembly',
    '2026 Sierra Leone Aquatics Elective General Assembly',
    'Quadrennial Elective General Assembly & Election of Office Bearers for the Sierra Leone Swimming, Diving and Water Polo Association (SLSDWA / Sierra Leone Aquatics).',
    'draft',
    1,
    50,
    jsonb_build_array(
      jsonb_build_object('order', 1, 'title', 'Honorary Members', 'note', 'Appointed by Congress per SLSDWA Constitution'),
      jsonb_build_object('order', 2, 'title', 'European Representative', 'note', 'Appointed by Congress'),
      jsonb_build_object('order', 3, 'title', 'Americas Representative', 'note', 'Appointed by Congress'),
      jsonb_build_object('order', 4, 'title', 'Ex-Officio Members (4)', 'note', 'Four Ex-Officio appointments confirmed by Congress')
    )
  )
  ON CONFLICT (slug) DO NOTHING;

  SELECT id INTO v_election_id
  FROM public.elections
  WHERE slug = '2026-elective-general-assembly';

  -- 6.2 Official 9 Positions & Nominees (matching board_members WebP portraits where available)

  -- Position 1: President
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'President', 1, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 1;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE lower(b.name) LIKE '%mohamed abdul turay%' AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Mr. Mohamed Abdul Turay')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Mr. Mohamed Abdul Turay', 'Northern Region Swimming Association', 'Susan''s Bay Swimming Club', v_photo, 1, true);
  END IF;

  -- Position 2: Vice President
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Vice President', 2, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 2;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE (lower(b.name) LIKE '%jadakris%' OR lower(b.name) LIKE '%jida%' OR lower(b.name) LIKE '%kiz-kamara%'
         OR ((lower(b.position) LIKE '%asst%' OR lower(b.position) LIKE '%assistant%') AND lower(b.position) LIKE '%secretary%'))
    AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Mr. Joseph Sheriee Jida Kiz-Kamara')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Mr. Joseph Sheriee Jida Kiz-Kamara', 'Fakai Swimming Club', 'Heros Swimming Club, Makeni', v_photo, 1, true);
  END IF;

  -- Position 3: Secretary General
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Secretary General', 3, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 3;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE lower(b.name) LIKE '%abdul turay%' AND lower(b.name) NOT LIKE '%mohamed%' AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Mr. Abdul Turay')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Mr. Abdul Turay', 'Brookland Aquatics Club', 'Susan''s Bay Swimming Club', v_photo, 1, true);
  END IF;

  -- Position 4: Treasurer
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Treasurer', 4, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 4;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE (lower(b.name) LIKE '%fassineh%' OR (lower(b.name) LIKE '%james%' AND lower(b.name) LIKE '%koroma%'))
    AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Mr. James Fassineh Koroma')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Mr. James Fassineh Koroma', 'Bella''s Dolphins Swimming Club', 'Brookland Aquatics Club', v_photo, 1, true);
  END IF;

  -- Position 5: Assistant Secretary General
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Assistant Secretary General', 5, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 5;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE lower(b.name) LIKE '%sawyerr%' AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Mr. Reginald Brian O. Sawyerr')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Mr. Reginald Brian O. Sawyerr', 'Banana Water Swimming Club', 'Western Region Swimming Association', v_photo, 1, true);
  END IF;

  -- Position 6: Public Relations Officer I
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Public Relations Officer I', 6, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 6;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE lower(b.name) LIKE '%tucker%' AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Ms. Lydia K. Tucker')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Ms. Lydia K. Tucker', 'FSSG Swimming Club', 'National Islamic Primary School (NIPS)', v_photo, 1, true);
  END IF;

  -- Position 7: Public Relations Officer II
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Public Relations Officer II', 7, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 7;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Kemoh Sesay')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Kemoh Sesay', 'Bella''s Dolphins Swimming Club', 'Negus Nagas Swimming Club', NULL, 1, true);
  END IF;

  -- Position 8: Public Relations III
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Public Relations III', 8, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 8;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Ms Kadija Antoinette Kamara')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Ms Kadija Antoinette Kamara', 'Brookland Aquatics Club', 'Negus Nagas Swimming Club', NULL, 1, true);
  END IF;

  -- Position 9: Women's Representative
  INSERT INTO public.election_races (election_id, position_title, display_order, seats_to_fill, allow_abstain)
  VALUES (v_election_id, 'Women''s Representative', 9, 1, true)
  ON CONFLICT (election_id, display_order) DO NOTHING;
  SELECT id INTO v_race_id FROM public.election_races WHERE election_id = v_election_id AND display_order = 9;
  SELECT b.image INTO v_photo FROM public.board_members b
  WHERE lower(b.name) LIKE '%kalilu%' AND b.image ~* '^https?://' LIMIT 1;
  IF NOT EXISTS (SELECT 1 FROM public.election_candidates WHERE race_id = v_race_id AND lower(full_name) = lower('Ms. Kadiatu Kalilu')) THEN
    INSERT INTO public.election_candidates (race_id, full_name, nominated_by, seconded_by, photo_url, display_order, is_active)
    VALUES (v_race_id, 'Ms. Kadiatu Kalilu', 'FSSG Swimming Club', 'Bella''s Dolphins Swimming Club', v_photo, 1, true);
  END IF;

  -- 6.3 All 20 Eligible Voting Delegates (17 normalized +232 phones + 3 NULL phones)
  INSERT INTO public.election_delegates (
    election_id, organization_name, organization_category, full_name, phone_e164
  ) VALUES
    -- Eligible Swimming Clubs (10)
    (v_election_id, 'Fakai Swimming Club', 'club', 'Emilia Thorpe', '+23233952988'),
    (v_election_id, 'FSSG Swimming Club', 'club', 'David Mansaray', '+23276100246'),
    (v_election_id, 'Heroes Swimming Club', 'club', 'Alhaji Kabba Aiah', '+23274934489'),
    (v_election_id, 'Baw Baw Open Water Swimming Club', 'club', 'Chernor Sesay', NULL),
    (v_election_id, 'Brookland Aquatic Club', 'club', 'Ansumana Koroma', '+23276467751'),
    (v_election_id, 'Banana Water Swimming Club', 'club', 'Samuel Koroma', '+23278557716'),
    (v_election_id, 'Susan''s Bay Swimming Club', 'club', 'Daniel Robin Rose', '+23277468670'),
    (v_election_id, 'Bella''s Dolphins Swimming Club', 'club', 'Abess Bittar', '+23277269736'),
    (v_election_id, 'Negus Nagas Swimming Club', 'club', 'Med Lyrics', '+23299624020'),
    (v_election_id, 'Gibrilla''s Swim Club', 'club', 'Mohamed Alie Kamara', NULL),
    -- Eligible School & Corporate Entities (3)
    (v_election_id, 'National Islamic Primary School', 'school_corporate', 'Mohamed Kamara', '+23276927834'),
    (v_election_id, 'Dr. June Holst-Roness Junior Secondary School', 'school_corporate', 'Husain Koroma', '+23278286511'),
    (v_election_id, 'Guma Valley Water Company', 'school_corporate', 'Harun Bangura', '+23299980201'),
    -- Regional Associations (4)
    (v_election_id, 'Northern Region Swimming Association', 'regional_association', 'Sheku Kabba', '+23277591283'),
    (v_election_id, 'Western Region Swimming Association', 'regional_association', 'Abubakarr Santos Bangura', '+23276613111'),
    (v_election_id, 'Eastern Region Swimming Association', 'regional_association', 'Christian Genedehmeh', NULL),
    (v_election_id, 'Southern Region Swimming Association', 'regional_association', 'Mohamed Bashkay Sheriff', '+23276870107'),
    -- Standing Committees (3)
    (v_election_id, 'Swimming Medical Committee', 'standing_committee', 'Ishmail Sankoh', '+23299921328'),
    (v_election_id, 'Swimming Athletes Committee', 'standing_committee', 'Ruth A. Turay', '+23279333145'),
    (v_election_id, 'Technical Committee', 'standing_committee', 'Gibriall Kanu Bamba', '+23230255040')
  ON CONFLICT (election_id, lower(organization_name)) DO NOTHING;
END $$;

-- ============================================================================
-- Migration: 20261218140000_sole_issuer_committee_powers.sql
-- Purpose:
--   Grant the Sole Code Issuer (active super_admin with trigger-immutable
--   can_manage_election_codes = true) full Electoral Committee powers alongside
--   active Electoral Officers for KYC review (2-distinct-signer) and round
--   certification (2-distinct-signer), while keeping all other super_admins
--   strictly blocked and preserving all existing Electoral Officer rights.
-- ============================================================================

CREATE OR REPLACE FUNCTION app_private.is_authorized_committee_member(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_user_id
      AND p.is_active = true
      AND p.must_change_password = false
      AND (
        p.role = 'electoral_officer'
        OR (p.role = 'super_admin' AND p.can_manage_election_codes = true)
      )
  );
$$;

REVOKE ALL ON FUNCTION app_private.is_authorized_committee_member(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION app_private.is_authorized_committee_member(uuid) TO service_role;

-- Update atomic 2-of-3 KYC review to accept active Electoral Officers AND authorized Super Admin (can_manage_election_codes = true)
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
  v_is_authorized boolean;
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

  v_is_authorized := app_private.is_authorized_committee_member(p_officer_id);

  IF NOT v_is_authorized THEN
    RAISE EXCEPTION 'Only an active Electoral Committee member may review delegate KYC.';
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

-- Update unseal & certify RPC to accept active Electoral Officers AND authorized Super Admin (can_manage_election_codes = true)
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
    RAISE EXCEPTION 'Two distinct Electoral Committee members are required to unseal and certify results.';
  END IF;

  SELECT count(*)::integer
  INTO v_valid_officers
  FROM public.profiles p
  WHERE p.id IN (p_officer_1, p_officer_2)
    AND p.is_active = true
    AND p.must_change_password = false
    AND (
      p.role = 'electoral_officer'
      OR (p.role = 'super_admin' AND p.can_manage_election_codes = true)
    );

  IF v_valid_officers <> 2 THEN
    RAISE EXCEPTION 'Both certifying signers must be active authorized Electoral Committee accounts.';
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

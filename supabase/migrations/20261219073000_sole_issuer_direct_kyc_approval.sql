-- ============================================================================
-- Migration: 20261219073000_sole_issuer_direct_kyc_approval.sql
-- Purpose:
--   Allow the designated Sole Code Issuer Super Admin
--   (role = 'super_admin' AND can_manage_election_codes = true, active,
--   password rotated) to directly complete delegate KYC approval in one step
--   (from 'submitted' OR 'partially_approved' straight to 'approved', even if
--   they already recorded a 1/2 approval earlier), while keeping regular
--   Electoral Officers on the 2-distinct-officer approval workflow.
-- ============================================================================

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
  v_is_sole_issuer_admin boolean;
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

  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = p_officer_id
      AND p.is_active = true
      AND p.must_change_password = false
      AND p.role = 'super_admin'
      AND p.can_manage_election_codes = true
  ) INTO v_is_sole_issuer_admin;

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
    IF v_is_sole_issuer_admin THEN
      INSERT INTO public.election_kyc_approvals (delegate_id, submission_version, officer_id)
      VALUES (p_delegate_id, v_delegate.kyc_submission_version, p_officer_id)
      ON CONFLICT (delegate_id, submission_version, officer_id) DO NOTHING;
    ELSE
      BEGIN
        INSERT INTO public.election_kyc_approvals (delegate_id, submission_version, officer_id)
        VALUES (p_delegate_id, v_delegate.kyc_submission_version, p_officer_id);
      EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'You have already approved this delegate''s current KYC submission.';
      END;
    END IF;

    SELECT count(*)::integer
    INTO v_approval_count
    FROM public.election_kyc_approvals
    WHERE delegate_id = p_delegate_id
      AND submission_version = v_delegate.kyc_submission_version;

    v_new_status := CASE
      WHEN v_is_sole_issuer_admin OR v_approval_count >= 2 THEN 'approved'
      ELSE 'partially_approved'
    END;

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

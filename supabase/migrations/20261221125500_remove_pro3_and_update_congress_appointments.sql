-- Remove erroneously included Public Relations III position (Kadija Antoinette Kamara)
-- from the 2026 Elective General Assembly so there are strictly 8 elected positions,
-- move Kadija Antoinette Kamara to Other Congress Appointments as Media Assistant,
-- and update Hawa Dauda to European Representative across both Congress Appointments and Executive Board.

BEGIN;

-- 1. Remove sealed ballots for the erroneous PRO III race first (candidate_id FK is ON DELETE RESTRICT)
DELETE FROM app_private.election_ballots
WHERE election_id = 'cc7123b8-8531-452f-b01c-9096b44f4c97'
  AND race_id = 'b7ac7759-0b2b-43c3-b7e6-6dd6df48301c';

-- 2. Delete the erroneous PRO III race (cascades to election_candidates, election_round_races, election_results)
DELETE FROM public.election_races
WHERE election_id = 'cc7123b8-8531-452f-b01c-9096b44f4c97'
  AND id = 'b7ac7759-0b2b-43c3-b7e6-6dd6df48301c';

-- 3. Renumber Women's Representative from position 9 -> 8 so elected positions run cleanly 1..8
UPDATE public.election_races
SET display_order = 8
WHERE election_id = 'cc7123b8-8531-452f-b01c-9096b44f4c97'
  AND id = 'd140ed8c-eaf3-4380-afb0-131d2dbfea6c'
  AND display_order <> 8;

-- 4. Update Other Congress Appointments on the 2026 election record
UPDATE public.elections
SET other_appointments = jsonb_build_array(
  jsonb_build_object('order', 1, 'title', 'Honorary Members', 'note', 'Appointed by Congress per SLSDWA Constitution'),
  jsonb_build_object('order', 2, 'title', 'European Representative', 'note', 'Hawa Dauda — Appointed by Congress'),
  jsonb_build_object('order', 3, 'title', 'Americas Representative', 'note', 'Appointed by Congress'),
  jsonb_build_object('order', 4, 'title', 'Ex-Officio Members (4)', 'note', 'Four Ex-Officio appointments confirmed by Congress'),
  jsonb_build_object('order', 5, 'title', 'Media Assistant', 'note', 'Kadija Antoinette Kamara — Appointed by Congress')
)
WHERE id = 'cc7123b8-8531-452f-b01c-9096b44f4c97';

-- 5. Append transparent audit log record for the post-certification correction
INSERT INTO public.election_audit_logs (
  election_id,
  actor_role,
  action,
  target_id,
  details
)
SELECT
  'cc7123b8-8531-452f-b01c-9096b44f4c97'::uuid,
  'super_admin',
  'erroneous_race_removed_and_appointments_updated',
  'b7ac7759-0b2b-43c3-b7e6-6dd6df48301c'::uuid,
  jsonb_build_object(
    'removed_race_title', 'Public Relations III',
    'reassigned_appointee', 'Kadija Antoinette Kamara',
    'reassigned_appointment_title', 'Media Assistant',
    'european_representative', 'Hawa Dauda',
    'remaining_elected_positions', 8,
    'reason', 'Public Relations III was included in error; reassigned to Congress-appointed Media Assistant.'
  )
WHERE EXISTS (
  SELECT 1 FROM public.elections WHERE id = 'cc7123b8-8531-452f-b01c-9096b44f4c97'
);

-- 6. Update public.board_members (8 elected officers 1..8, followed by appointed representatives/staff 9..12)
UPDATE public.board_members
SET position = 'European Representative', display_order = 9
WHERE id = 'a20b3973-3b1a-4886-8e9b-2b352e2fb810';

UPDATE public.board_members
SET position = 'Media Assistant', display_order = 10
WHERE id = '19d75e13-0232-4f2e-9235-aee54aff3f9d';

UPDATE public.board_members
SET display_order = 11
WHERE id = '4e179481-ef38-43eb-a3f5-d003b7ec4f6f';

UPDATE public.board_members
SET display_order = 12
WHERE id = 'e71b61ac-e668-48cf-8250-38cd9c590d27';

COMMIT;

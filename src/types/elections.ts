// ============================================================================
// Core Enums & Union Types
// ============================================================================

export type ElectionStatus =
  | 'draft'
  | 'registration_open'
  | 'roll_frozen'
  | 'voting_open'
  | 'voting_closed'
  | 'certified';

export type BallotMode = 'unopposed' | 'contested';

export type BallotChoice = 'candidate' | 'for' | 'against' | 'abstain';

export type OrganizationCategory =
  | 'club'
  | 'school_corporate'
  | 'regional_association'
  | 'standing_committee';

export type AccessCodePurpose = 'initial_onboarding' | 'pin_reset';

export type DelegateKycStatus =
  | 'not_started'
  | 'submitted'
  | 'partially_approved'
  | 'approved'
  | 'rejected';

export type DelegateSessionScope = 'onboarding' | 'pin_reset' | 'voter';

export type CommitteeActionType =
  | 'open_registration'
  | 'freeze_roll'
  | 'open_voting'
  | 'extend_voting_window'
  | 'close_voting'
  | 'unseal_and_certify'
  | 'publish_results'
  | 'open_runoff'
  | 'purge_kyc';

export type CommitteeActionStatus = 'pending' | 'executed' | 'cancelled' | 'superseded';

export type RaceResultOutcome = 'elected' | 'not_carried' | 'tied' | 'no_quorum';

export type KycAllowedMimeType = 'image/jpeg' | 'image/png' | 'image/webp';

export const ORGANIZATION_CATEGORY_LABELS: Record<OrganizationCategory, string> = {
  club: 'Eligible Swimming Club',
  school_corporate: 'School / Corporate Entity',
  regional_association: 'Regional Association',
  standing_committee: 'Standing Committee',
};

export const ELECTION_STATUS_LABELS: Record<ElectionStatus, string> = {
  draft: 'Draft Setup',
  registration_open: 'Accreditation Open',
  roll_frozen: 'Voter Roll Frozen',
  voting_open: 'Voting Open',
  voting_closed: 'Voting Closed',
  certified: 'Certified',
};

export const KYC_STATUS_LABELS: Record<DelegateKycStatus, string> = {
  not_started: 'Not Started',
  submitted: 'Submitted (0/2)',
  partially_approved: 'Partially Approved (1/2)',
  approved: 'Accredited (2/2)',
  rejected: 'Action Required',
};

export const COMMITTEE_ACTION_LABELS: Record<CommitteeActionType, string> = {
  open_registration: 'Open Delegate Registration & KYC',
  freeze_roll: 'Freeze Accredited Voter Roll',
  open_voting: 'Open Voting Window',
  extend_voting_window: 'Extend Voting Window',
  close_voting: 'Close Voting Window',
  unseal_and_certify: 'Unseal Ballot Box & Certify Results',
  publish_results: 'Publish Official Results to Public',
  open_runoff: 'Open Tie-Breaker Runoff Round',
  purge_kyc: 'Purge Sensitive KYC Photos',
};

// ============================================================================
// Database Table Contracts (public.election_*)
// ============================================================================

export interface OtherAppointmentItem {
  order: number;
  title: string;
  note?: string | null;
}

export interface ElectionRecord {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  status: ElectionStatus;
  current_round: number;
  quorum_percentage: number;
  voting_opens_at: string | null;
  voting_ends_at: string | null;
  roll_frozen_at: string | null;
  approved_roll_hash: string | null;
  kyc_purged_at: string | null;
  other_appointments: OtherAppointmentItem[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ElectionRace {
  id: string;
  election_id: string;
  position_title: string;
  display_order: number;
  seats_to_fill: number;
  allow_abstain: boolean;
  description: string | null;
  created_at: string;
  updated_at: string;
}

export interface ElectionCandidate {
  id: string;
  race_id: string;
  full_name: string;
  nominated_by: string | null;
  seconded_by: string | null;
  photo_url: string | null;
  bio: string | null;
  display_order: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ElectionRaceWithCandidates extends ElectionRace {
  candidates: ElectionCandidate[];
}

export interface ElectionRoundRace {
  id: string;
  election_id: string;
  round_number: number;
  race_id: string;
  ballot_mode: BallotMode;
  eligible_candidate_ids: string[] | null;
  created_at: string;
}

export interface ElectionKycApproval {
  id: string;
  delegate_id: string;
  submission_version: number;
  officer_id: string;
  officer_name?: string | null;
  officer_email?: string | null;
  approved_at: string;
}

/**
 * Sanitized delegate record returned to Admin / Electoral Committee consoles.
 * Secret hashes (`access_code_hash`, `pin_hash`) are NEVER returned to clients;
 * only boolean readiness flags are exposed.
 */
export interface AdminDelegateRow {
  id: string;
  election_id: string;
  organization_name: string;
  organization_category: OrganizationCategory;
  full_name: string;
  phone_e164: string | null;
  has_active_access_code: boolean;
  access_code_purpose: AccessCodePurpose | null;
  access_code_issued_at: string | null;
  access_code_used_at: string | null;
  has_pin: boolean;
  kyc_status: DelegateKycStatus;
  kyc_submission_version: number;
  has_kyc_documents: boolean;
  rejection_reason: string | null;
  failed_login_attempts: number;
  locked_until: string | null;
  is_permanently_locked: boolean;
  approvals_count: number;
  approvals: ElectionKycApproval[];
  has_voted_current_round: boolean;
  created_at: string;
  updated_at: string;
}

export interface CommitteeDelegateRow extends AdminDelegateRow {
  approved_by_current_officer: boolean;
  needs_current_officer_review: boolean;
}

export interface CommitteeActionPayload {
  voting_ends_at?: string | null;
  approved_delegate_ids_hash?: string;
  approved_count?: number;
  round_number?: number;
  runoff_race_ids?: string[];
  reason?: string;
  [key: string]: unknown;
}

export interface ElectionCommitteeAction {
  id: string;
  election_id: string;
  action_type: CommitteeActionType;
  proposal_payload: CommitteeActionPayload;
  status: CommitteeActionStatus;
  proposed_by: string;
  proposed_at: string;
  confirmed_by: string | null;
  confirmed_at: string | null;
  cancelled_by: string | null;
  cancelled_at: string | null;
  notes: string | null;
}

export interface CommitteeActionWithActors extends ElectionCommitteeAction {
  proposed_by_name: string | null;
  proposed_by_email: string | null;
  confirmed_by_name: string | null;
  confirmed_by_email: string | null;
  cancelled_by_name: string | null;
  cancelled_by_email: string | null;
}

export interface ElectionTurnoutRow {
  election_id: string;
  round_number: number;
  delegate_id: string;
  voted_at: string;
}

export interface ElectionRoundSummary {
  id: string;
  election_id: string;
  round_number: number;
  total_eligible_count: number;
  accredited_count: number;
  quorum_required: number;
  ballots_cast_count: number;
  quorum_met: boolean;
  integrity_verified: boolean;
  certified_at: string;
  certified_by_1: string;
  certified_by_2: string;
  published_at: string | null;
  published_by_1: string | null;
  published_by_2: string | null;
}

export interface ElectoralOfficerSummary {
  id: string;
  email: string;
  full_name: string | null;
  is_active: boolean;
  must_change_password: boolean;
}

export interface RoundSummaryWithOfficers extends ElectionRoundSummary {
  certified_by_1_name: string | null;
  certified_by_2_name: string | null;
  published_by_1_name: string | null;
  published_by_2_name: string | null;
}

export interface CandidateTallyItem {
  candidate_id: string;
  full_name: string;
  votes: number;
  percentage: number;
  votes_for?: number;
  votes_against?: number;
  percentage_for?: number;
  percentage_against?: number;
  nominated_by?: string | null;
  seconded_by?: string | null;
  photo_url?: string | null;
}

export interface ElectionResultRecord {
  id: string;
  election_id: string;
  round_number: number;
  race_id: string;
  ballot_mode: BallotMode;
  seats_to_fill: number;
  total_ballots: number;
  abstain_count: number;
  candidate_tallies: CandidateTallyItem[];
  winner_candidate_id: string | null;
  winner_candidate_ids: string[];
  tied_candidate_ids: string[];
  outcome: RaceResultOutcome;
  certified_at: string;
}

export interface ElectionResultWithDetails extends ElectionResultRecord {
  position_title: string;
  display_order: number;
}

export interface ElectionPublishedReceipt {
  id: string;
  election_id: string;
  round_number: number;
  receipt_code: string;
}

export interface ElectionAuditLogEntry {
  id: string;
  election_id: string | null;
  actor_id: string | null;
  actor_email: string | null;
  actor_role: string;
  action: string;
  target_id: string | null;
  details: Record<string, unknown>;
  ip_address: string | null;
  user_agent: string | null;
  created_at: string;
}

// ============================================================================
// Common Edge Function Response Envelope
// ============================================================================

export interface ElectionEdgeEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: string;
  code?: string;
  retryAfterSeconds?: number;
}

// ============================================================================
// 1. `election-voter` Edge Function Contracts (`verify_jwt: false`, `x-voter-token`)
// ============================================================================

export type ElectionVoterAction =
  | 'public_summary'
  | 'public_results'
  | 'observer_snapshot'
  | 'verify_access_code'
  | 'request_kyc_upload_urls'
  | 'submit_kyc'
  | 'set_voting_pin'
  | 'complete_activation'
  | 'complete_pin_reset'
  | 'login_pin'
  | 'get_status'
  | 'resubmit_kyc'
  | 'get_ballot'
  | 'cast_ballot'
  | 'logout';

export interface PublicElectionInfo {
  id: string;
  slug: string;
  title: string;
  description: string | null;
  status: ElectionStatus;
  current_round: number;
  quorum_percentage: number;
  voting_opens_at: string | null;
  voting_ends_at: string | null;
  roll_frozen_at: string | null;
  other_appointments: OtherAppointmentItem[];
}

export interface PublicElectionStats {
  total_eligible_count: number;
  accredited_count: number;
  quorum_required: number;
  ballots_cast_count: number;
  quorum_met: boolean;
}

export interface PublicElectionSummaryResponse {
  election: PublicElectionInfo | null;
  races: ElectionRaceWithCandidates[];
  stats: PublicElectionStats;
  publishedRounds: number[];
  latestPublishedSummary: RoundSummaryWithOfficers | null;
  serverTime: string;
}

export interface PublicElectionResultsResponse {
  election: PublicElectionInfo;
  roundSummary: RoundSummaryWithOfficers;
  results: ElectionResultWithDetails[];
  publishedReceipts: string[];
  allPublishedRounds: number[];
  serverTime: string;
}

export interface ObserverSnapshotResponse {
  election: PublicElectionInfo | null;
  stats: PublicElectionStats & {
    pending_kyc_count: number;
    turnout_percentage: number;
  };
  activeRaceCount: number;
  publishedRounds: number[];
  milestones: Array<{ label: string; timestamp: string }>;
  serverTime: string;
}

export interface VoterDelegateProfile {
  id: string;
  election_id: string;
  organization_name: string;
  organization_category: OrganizationCategory;
  full_name: string;
  phone_e164: string;
  kyc_status: DelegateKycStatus;
  kyc_submission_version: number;
  rejection_reason: string | null;
  has_pin: boolean;
}

export interface VerifyAccessCodePayload {
  slug?: string;
  phone: string;
  accessCode: string;
}

export interface VerifyAccessCodeResponse {
  voterToken: string;
  sessionScope: 'onboarding' | 'pin_reset';
  expiresAt: string;
  delegate: VoterDelegateProfile;
  election: PublicElectionInfo;
}

export interface RequestKycUploadUrlsPayload {
  idMimeType: KycAllowedMimeType;
  selfieMimeType: KycAllowedMimeType;
}

export interface SignedUploadTarget {
  path: string;
  signedUrl: string;
  token: string;
}

export interface KycUploadUrlsResponse {
  submissionVersion: number;
  idUpload: SignedUploadTarget;
  selfieUpload: SignedUploadTarget;
}

export interface SubmitKycPayload {
  idDocumentPath: string;
  selfiePath: string;
}

export interface SubmitKycResponse {
  delegate: VoterDelegateProfile;
  sessionScope: 'onboarding';
}

export interface SetVotingPinPayload {
  pin: string;
}

export interface SetVotingPinResponse {
  delegate: VoterDelegateProfile;
  sessionScope: 'voter';
  expiresAt: string;
}

export interface CompleteActivationPayload {
  pin: string;
  idDocumentPath: string;
  selfiePath: string;
}

export interface CompleteActivationResponse {
  delegate: VoterDelegateProfile;
  sessionScope: 'voter';
  expiresAt: string;
}

export interface CompletePinResetPayload {
  pin: string;
}

export interface CompletePinResetResponse {
  delegate: VoterDelegateProfile;
  sessionScope: 'voter';
  expiresAt: string;
}

export interface LoginPinPayload {
  slug?: string;
  phone: string;
  pin: string;
}

export interface LoginPinResponse {
  voterToken: string;
  sessionScope: 'voter';
  expiresAt: string;
  delegate: VoterDelegateProfile;
  election: PublicElectionInfo;
  hasVotedCurrentRound: boolean;
}

export interface VoterStatusResponse {
  election: PublicElectionInfo;
  delegate: VoterDelegateProfile;
  sessionScope: DelegateSessionScope;
  approvalsCount: number;
  approvalsRequired: number;
  hasVotedCurrentRound: boolean;
  votedAt: string | null;
  publishedResultsAvailable: boolean;
  serverTime: string;
}

export interface ResubmitKycPayload {
  idDocumentPath: string;
  selfiePath: string;
}

export interface ResubmitKycResponse {
  delegate: VoterDelegateProfile;
}

export interface BallotRaceItem {
  race_id: string;
  position_title: string;
  display_order: number;
  seats_to_fill: number;
  allow_abstain: boolean;
  description: string | null;
  ballot_mode: BallotMode;
  candidates: ElectionCandidate[];
}

export interface VoterBallotResponse {
  election: PublicElectionInfo;
  roundNumber: number;
  hasVotedCurrentRound: boolean;
  races: BallotRaceItem[];
  serverTime: string;
}

export interface BallotSelectionInput {
  race_id: string;
  ballot_choice: BallotChoice;
  candidate_id?: string | null;
  candidate_ids?: string[];
}

export interface CastBallotPayload {
  selections: BallotSelectionInput[];
}

export interface CastBallotResponse {
  alreadyVoted: boolean;
  roundNumber: number;
  receiptCode: string | null;
}

export interface VoterLogoutResponse {
  loggedOut: boolean;
}

// ============================================================================
// 2. `election-admin` Edge Function Contracts (`verify_jwt: true`, Super Admin + Tim Code Desk)
// ============================================================================

export type ElectionAdminAction =
  | 'get_workspace'
  | 'create_election'
  | 'update_election'
  | 'upsert_race'
  | 'delete_race'
  | 'reorder_races'
  | 'upsert_candidate'
  | 'delete_candidate'
  | 'upsert_delegate'
  | 'bulk_import_delegates'
  | 'delete_delegate'
  | 'generate_access_codes'
  | 'regenerate_access_code'
  | 'add_accredited_delegate';

export interface AdminElectionWorkspaceResponse {
  elections: ElectionRecord[];
  activeElection: ElectionRecord | null;
  races: ElectionRaceWithCandidates[];
  roundRaces: ElectionRoundRace[];
  delegates: AdminDelegateRow[];
  committeeOfficers: ElectoralOfficerSummary[];
  committeeActions: CommitteeActionWithActors[];
  roundSummaries: RoundSummaryWithOfficers[];
  results: ElectionResultWithDetails[];
  turnout: {
    roundNumber: number;
    ballotsCast: number;
    totalEligible: number;
    accreditedCount: number;
    quorumRequired: number;
    quorumMet: boolean;
    votedDelegateIds: string[];
  };
  canManageElectionCodes: boolean;
  serverTime: string;
}

export interface CreateElectionPayload {
  slug: string;
  title: string;
  description?: string | null;
  quorumPercentage?: number;
  otherAppointments?: OtherAppointmentItem[];
}

export interface UpdateElectionPayload {
  electionId: string;
  title?: string;
  description?: string | null;
  quorumPercentage?: number;
  otherAppointments?: OtherAppointmentItem[];
}

export interface UpsertRacePayload {
  electionId: string;
  raceId?: string;
  positionTitle: string;
  displayOrder: number;
  seatsToFill?: number;
  allowAbstain?: boolean;
  description?: string | null;
}

export interface DeleteRacePayload {
  electionId: string;
  raceId: string;
}

export interface ReorderRacesPayload {
  electionId: string;
  orderedRaceIds: string[];
}

export interface UpsertCandidatePayload {
  electionId: string;
  raceId: string;
  candidateId?: string;
  fullName: string;
  nominatedBy?: string | null;
  secondedBy?: string | null;
  photoUrl?: string | null;
  bio?: string | null;
  displayOrder?: number;
  isActive?: boolean;
}

export interface DeleteCandidatePayload {
  electionId: string;
  candidateId: string;
}

export interface UpsertDelegatePayload {
  electionId: string;
  delegateId?: string;
  organizationName: string;
  organizationCategory: OrganizationCategory;
  fullName: string;
  phone?: string | null;
}

export interface BulkImportDelegateInput {
  organizationName: string;
  organizationCategory: OrganizationCategory;
  fullName: string;
  phone?: string | null;
}

export interface BulkImportDelegatesPayload {
  electionId: string;
  delegates: BulkImportDelegateInput[];
}

export interface BulkImportDelegatesResponse {
  imported: AdminDelegateRow[];
  skippedCount: number;
  errors: Array<{
    row: number;
    organizationName: string;
    message: string;
  }>;
}

export interface DeleteDelegatePayload {
  electionId: string;
  delegateId: string;
}

export interface GenerateAccessCodesPayload {
  electionId: string;
  delegateIds?: string[];
}

export interface IssuedAccessCodeItem {
  delegateId: string;
  fullName: string;
  organizationName: string;
  organizationCategory: OrganizationCategory;
  phoneE164: string;
  accessCode: string;
  purpose: AccessCodePurpose;
  issuedAt: string;
}

export interface GenerateAccessCodesResponse {
  issued: IssuedAccessCodeItem[];
  skipped: Array<{
    delegateId: string;
    fullName: string;
    organizationName: string;
    reason: string;
  }>;
}

export interface RegenerateAccessCodePayload {
  electionId: string;
  delegateId: string;
  reason: string;
}

export interface RegenerateAccessCodeResponse {
  issued: IssuedAccessCodeItem;
  purpose: AccessCodePurpose;
  revokedSessions: number;
}

export interface AddAccreditedDelegatePayload {
  electionId: string;
  organizationName: string;
  organizationCategory: OrganizationCategory;
  fullName: string;
  phone: string;
}

export interface AddAccreditedDelegateResponse {
  delegate: AdminDelegateRow;
  issued: IssuedAccessCodeItem;
}

// ============================================================================
// 3. `election-committee` Edge Function Contracts (`verify_jwt: true`, Electoral Officers + Read-Only Audit)
// ============================================================================

export type ElectionCommitteeActionName =
  | 'get_committee_workspace'
  | 'open_registration_direct'
  | 'freeze_roll_direct'
  | 'open_voting_direct'
  | 'reopen_voting_direct'
  | 'extend_voting_window_direct'
  | 'close_voting_direct'
  | 'publish_results_direct'
  | 'get_kyc_signed_urls'
  | 'review_kyc'
  | 'propose_action'
  | 'confirm_action'
  | 'cancel_action'
  | 'get_audit_logs';

export interface OpenRegistrationDirectPayload {
  electionId: string;
}

export interface FreezeRollDirectPayload {
  electionId: string;
}

export interface OpenVotingDirectPayload {
  electionId: string;
  votingEndsAt?: string | null;
}

export interface ReopenVotingDirectPayload {
  electionId: string;
  votingEndsAt?: string | null;
}

export interface ExtendVotingWindowDirectPayload {
  electionId: string;
  votingEndsAt: string;
}

export interface CloseVotingDirectPayload {
  electionId: string;
}

export interface PublishResultsDirectPayload {
  electionId: string;
  roundNumber?: number;
}

export interface OpenRegistrationDirectResponse {
  election: ElectionRecord;
}

export interface CommitteeWorkspaceResponse {
  elections: ElectionRecord[];
  activeElection: ElectionRecord | null;
  races: ElectionRaceWithCandidates[];
  roundRaces: ElectionRoundRace[];
  delegates: CommitteeDelegateRow[];
  officers: ElectoralOfficerSummary[];
  actions: CommitteeActionWithActors[];
  roundSummaries: RoundSummaryWithOfficers[];
  results: ElectionResultWithDetails[];
  turnout: {
    roundNumber: number;
    ballotsCast: number;
    totalEligible: number;
    accreditedCount: number;
    quorumRequired: number;
    quorumMet: boolean;
    votedDelegateIds: string[];
  };
  currentOfficerId: string | null;
  isElectoralOfficer: boolean;
  serverTime: string;
}

export interface GetKycSignedUrlsPayload {
  electionId: string;
  delegateId: string;
}

export interface KycSignedUrlsResponse {
  delegateId: string;
  submissionVersion: number;
  idDocumentUrl: string;
  selfieUrl: string;
  expiresInSeconds: number;
}

export interface ReviewKycPayload {
  electionId: string;
  delegateId: string;
  decision: 'approve' | 'reject';
  rejectionReason?: string;
}

export interface ReviewKycResponse {
  delegateId: string;
  electionId: string;
  kycStatus: DelegateKycStatus;
  kycSubmissionVersion: number;
  approvalsCount: number;
  rejectionReason: string | null;
}

export interface ProposeCommitteeActionPayload {
  electionId: string;
  actionType: CommitteeActionType;
  payload?: CommitteeActionPayload;
  notes?: string;
}

export interface ConfirmCommitteeActionPayload {
  electionId: string;
  actionId: string;
}

export interface CertificationResultSummary {
  election_id: string;
  round_number: number;
  total_eligible_count: number;
  accredited_count: number;
  quorum_required: number;
  ballots_cast_count: number;
  quorum_met: boolean;
  integrity_verified: boolean;
  certified_at: string;
}

export interface ConfirmCommitteeActionResponse {
  committeeAction: CommitteeActionWithActors;
  election: ElectionRecord;
  certification: CertificationResultSummary | null;
  purgedFilesCount?: number;
}

export interface CancelCommitteeActionPayload {
  electionId: string;
  actionId: string;
  reason?: string;
}

export interface GetElectionAuditLogsPayload {
  electionId: string;
  limit?: number;
  offset?: number;
  actionFilter?: string;
}

export interface ElectionAuditLogsResponse {
  logs: ElectionAuditLogEntry[];
  total: number;
}

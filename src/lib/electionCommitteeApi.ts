import { supabase } from './supabase';
import type {
  CancelCommitteeActionPayload,
  CloseVotingDirectPayload,
  CommitteeActionWithActors,
  CommitteeWorkspaceResponse,
  ConfirmCommitteeActionPayload,
  ConfirmCommitteeActionResponse,
  ElectionAuditLogsResponse,
  ElectionCommitteeActionName,
  ElectionEdgeEnvelope,
  ExtendVotingWindowDirectPayload,
  FreezeRollDirectPayload,
  GetElectionAuditLogsPayload,
  GetKycSignedUrlsPayload,
  KycSignedUrlsResponse,
  OpenRegistrationDirectPayload,
  OpenRegistrationDirectResponse,
  OpenVotingDirectPayload,
  ProposeCommitteeActionPayload,
  PublishResultsDirectPayload,
  ReopenVotingDirectPayload,
  ReviewKycPayload,
  ReviewKycResponse,
} from '../types/elections';

async function invokeElectionCommittee<T>(
  action: ElectionCommitteeActionName,
  payload: Record<string, unknown> = {}
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<ElectionEdgeEnvelope<T>>(
    'election-committee',
    {
      body: { action, ...payload },
      headers: { 'Cache-Control': 'no-store' },
    }
  );

  if (error) {
    const maybeContext = (error as { context?: Response }).context;
    if (maybeContext && typeof maybeContext.json === 'function') {
      try {
        const parsed = (await maybeContext.clone().json()) as { error?: string };
        if (parsed?.error) {
          throw new Error(parsed.error);
        }
      } catch (innerErr) {
        if (innerErr instanceof Error && innerErr.message && innerErr !== error) {
          if (!innerErr.message.toLowerCase().includes('json')) {
            throw innerErr;
          }
        }
      }
    }
    throw new Error(error.message || 'Unable to reach electoral committee service.');
  }

  if (!data || !data.ok) {
    throw new Error(data?.error || 'Electoral committee request failed.');
  }

  return data.data as T;
}

export async function getCommitteeWorkspace(
  electionId?: string
): Promise<CommitteeWorkspaceResponse> {
  return invokeElectionCommittee<CommitteeWorkspaceResponse>(
    'get_committee_workspace',
    electionId ? { electionId } : {}
  );
}

export async function openRegistrationDirect(
  payload: OpenRegistrationDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('open_registration_direct', {
    ...payload,
  });
}

export async function freezeRollDirect(
  payload: FreezeRollDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('freeze_roll_direct', {
    ...payload,
  });
}

export async function openVotingDirect(
  payload: OpenVotingDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('open_voting_direct', {
    ...payload,
  });
}

export async function reopenVotingDirect(
  payload: ReopenVotingDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('reopen_voting_direct', {
    ...payload,
  });
}

export async function extendVotingWindowDirect(
  payload: ExtendVotingWindowDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('extend_voting_window_direct', {
    ...payload,
  });
}

export async function closeVotingDirect(
  payload: CloseVotingDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('close_voting_direct', {
    ...payload,
  });
}

export async function publishResultsDirect(
  payload: PublishResultsDirectPayload
): Promise<OpenRegistrationDirectResponse> {
  return invokeElectionCommittee<OpenRegistrationDirectResponse>('publish_results_direct', {
    ...payload,
  });
}

export async function getKycSignedUrls(
  payload: GetKycSignedUrlsPayload
): Promise<KycSignedUrlsResponse> {
  return invokeElectionCommittee<KycSignedUrlsResponse>('get_kyc_signed_urls', { ...payload });
}

export async function reviewDelegateKyc(
  payload: ReviewKycPayload
): Promise<ReviewKycResponse> {
  return invokeElectionCommittee<ReviewKycResponse>('review_kyc', { ...payload });
}

export async function proposeCommitteeAction(
  payload: ProposeCommitteeActionPayload
): Promise<{ committeeAction: CommitteeActionWithActors }> {
  return invokeElectionCommittee<{ committeeAction: CommitteeActionWithActors }>('propose_action', {
    ...payload,
  });
}

export async function confirmCommitteeAction(
  payload: ConfirmCommitteeActionPayload
): Promise<ConfirmCommitteeActionResponse> {
  return invokeElectionCommittee<ConfirmCommitteeActionResponse>('confirm_action', { ...payload });
}

export async function cancelCommitteeAction(
  payload: CancelCommitteeActionPayload
): Promise<{ committeeAction: CommitteeActionWithActors }> {
  return invokeElectionCommittee<{ committeeAction: CommitteeActionWithActors }>('cancel_action', {
    ...payload,
  });
}

export async function getElectionAuditLogs(
  payload: GetElectionAuditLogsPayload
): Promise<ElectionAuditLogsResponse> {
  return invokeElectionCommittee<ElectionAuditLogsResponse>('get_audit_logs', { ...payload });
}

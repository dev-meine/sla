import type {
  CastBallotPayload,
  CastBallotResponse,
  CompletePinResetPayload,
  CompletePinResetResponse,
  ElectionEdgeEnvelope,
  ElectionVoterAction,
  KycUploadUrlsResponse,
  LoginPinPayload,
  LoginPinResponse,
  ObserverSnapshotResponse,
  PublicElectionResultsResponse,
  PublicElectionSummaryResponse,
  RequestKycUploadUrlsPayload,
  ResubmitKycPayload,
  ResubmitKycResponse,
  SetVotingPinPayload,
  SetVotingPinResponse,
  SubmitKycPayload,
  SubmitKycResponse,
  VerifyAccessCodePayload,
  VerifyAccessCodeResponse,
  VoterBallotResponse,
  VoterLogoutResponse,
  VoterStatusResponse,
} from '../types/elections';

const VOTER_TOKEN_STORAGE_KEY = 'sla_voter_token';
const BALLOT_DRAFT_PREFIX = 'sla_ballot_draft:';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export class ElectionApiError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    options: { status?: number; code?: string; retryAfterSeconds?: number } = {}
  ) {
    super(message);
    this.name = 'ElectionApiError';
    this.status = options.status ?? 500;
    this.code = options.code;
    this.retryAfterSeconds = options.retryAfterSeconds;
  }
}

export function getVoterToken(): string | null {
  try {
    return window.sessionStorage.getItem(VOTER_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setVoterToken(token: string): void {
  try {
    window.sessionStorage.setItem(VOTER_TOKEN_STORAGE_KEY, token);
  } catch {
    // Ignore storage quota / private-browsing exceptions
  }
}

export function clearVoterToken(): void {
  try {
    window.sessionStorage.removeItem(VOTER_TOKEN_STORAGE_KEY);
    // Also wipe any saved ballot drafts on sign-out
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.sessionStorage.length; i += 1) {
      const key = window.sessionStorage.key(i);
      if (key && key.startsWith(BALLOT_DRAFT_PREFIX)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      window.sessionStorage.removeItem(key);
    }
  } catch {
    // Ignore storage access errors
  }
}

async function invokeElectionVoter<T>(
  action: ElectionVoterAction,
  payload: Record<string, unknown> = {},
  options: { requireVoterToken?: boolean; tokenOverride?: string } = {}
): Promise<T> {
  if (!supabaseUrl || !supabaseAnonKey) {
    throw new ElectionApiError('Missing Supabase configuration.', { status: 500 });
  }

  const token = options.tokenOverride ?? getVoterToken();
  if (options.requireVoterToken && !token) {
    throw new ElectionApiError('Your delegate session has expired. Please sign in again.', {
      status: 401,
      code: 'SESSION_MISSING',
    });
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    apikey: supabaseAnonKey,
    'Cache-Control': 'no-store',
  };

  if (token) {
    headers['x-voter-token'] = token;
  }

  let response: Response;
  try {
    response = await fetch(`${supabaseUrl}/functions/v1/election-voter`, {
      method: 'POST',
      headers,
      cache: 'no-store',
      body: JSON.stringify({ action, ...payload }),
    });
  } catch {
    throw new ElectionApiError(
      'Unable to connect to the voting server. Check your internet connection and try again.',
      { status: 0, code: 'NETWORK_ERROR' }
    );
  }

  let parsed: ElectionEdgeEnvelope<T> | null = null;
  try {
    parsed = (await response.json()) as ElectionEdgeEnvelope<T>;
  } catch {
    parsed = null;
  }

  if (response.status === 401 && options.requireVoterToken) {
    clearVoterToken();
  }

  if (!response.ok || !parsed?.ok) {
    const retryAfterHeader = response.headers.get('Retry-After');
    const retryAfterSeconds =
      parsed?.retryAfterSeconds ??
      (retryAfterHeader && !Number.isNaN(Number(retryAfterHeader))
        ? Number(retryAfterHeader)
        : undefined);

    throw new ElectionApiError(
      parsed?.error || `Voting request failed (HTTP ${response.status}).`,
      {
        status: response.status,
        code: parsed?.code,
        retryAfterSeconds,
      }
    );
  }

  return parsed.data as T;
}

/**
 * Uploads a compressed KYC photo directly to Supabase Storage using the one-time
 * signed upload URL returned by `requestKycUploadUrls` (supports safe retry via upsert).
 */
export async function uploadKycFileToSignedUrl(
  signedUrl: string,
  file: File | Blob,
  contentType: string
): Promise<void> {
  const formData = new FormData();
  formData.append('cacheControl', '0');
  const typedBody =
    file instanceof File && file.type === contentType
      ? file
      : new Blob([file], { type: contentType });
  formData.append('', typedBody);

  let response: Response;
  try {
    response = await fetch(signedUrl, {
      method: 'PUT',
      headers: {
        'x-upsert': 'true',
      },
      cache: 'no-store',
      body: formData,
    });
  } catch {
    throw new ElectionApiError(
      'Network error while uploading photo. Please retry on a stable connection.',
      { status: 0, code: 'UPLOAD_NETWORK_ERROR' }
    );
  }

  if (!response.ok) {
    let message = `Photo upload failed (HTTP ${response.status}).`;
    try {
      const body = (await response.json()) as { message?: string; error?: string };
      if (body?.message || body?.error) {
        message = body.message || body.error || message;
      }
    } catch {
      // keep fallback error message
    }
    throw new ElectionApiError(message, { status: response.status, code: 'UPLOAD_FAILED' });
  }
}

export async function getPublicElectionSummary(
  slug?: string
): Promise<PublicElectionSummaryResponse> {
  return invokeElectionVoter<PublicElectionSummaryResponse>('public_summary', slug ? { slug } : {});
}

export async function getPublicElectionResults(params: {
  slug?: string;
  roundNumber?: number;
} = {}): Promise<PublicElectionResultsResponse> {
  return invokeElectionVoter<PublicElectionResultsResponse>('public_results', params);
}

export async function getObserverSnapshot(slug?: string): Promise<ObserverSnapshotResponse> {
  return invokeElectionVoter<ObserverSnapshotResponse>('observer_snapshot', slug ? { slug } : {});
}

export async function verifyDelegateAccessCode(
  payload: VerifyAccessCodePayload
): Promise<VerifyAccessCodeResponse> {
  const result = await invokeElectionVoter<VerifyAccessCodeResponse>('verify_access_code', {
    ...payload,
  });
  if (result.voterToken) {
    setVoterToken(result.voterToken);
  }
  return result;
}

export async function requestKycUploadUrls(
  payload: RequestKycUploadUrlsPayload
): Promise<KycUploadUrlsResponse> {
  return invokeElectionVoter<KycUploadUrlsResponse>(
    'request_kyc_upload_urls',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function submitDelegateKyc(
  payload: SubmitKycPayload
): Promise<SubmitKycResponse> {
  return invokeElectionVoter<SubmitKycResponse>(
    'submit_kyc',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function setDelegateVotingPin(
  payload: SetVotingPinPayload
): Promise<SetVotingPinResponse> {
  return invokeElectionVoter<SetVotingPinResponse>(
    'set_voting_pin',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function completeDelegatePinReset(
  payload: CompletePinResetPayload
): Promise<CompletePinResetResponse> {
  return invokeElectionVoter<CompletePinResetResponse>(
    'complete_pin_reset',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function loginDelegateWithPin(payload: LoginPinPayload): Promise<LoginPinResponse> {
  const result = await invokeElectionVoter<LoginPinResponse>('login_pin', { ...payload });
  if (result.voterToken) {
    setVoterToken(result.voterToken);
  }
  return result;
}

export async function getDelegateStatus(): Promise<VoterStatusResponse> {
  return invokeElectionVoter<VoterStatusResponse>('get_status', {}, { requireVoterToken: true });
}

export async function resubmitDelegateKyc(
  payload: ResubmitKycPayload
): Promise<ResubmitKycResponse> {
  return invokeElectionVoter<ResubmitKycResponse>(
    'resubmit_kyc',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function getDelegateBallot(): Promise<VoterBallotResponse> {
  return invokeElectionVoter<VoterBallotResponse>('get_ballot', {}, { requireVoterToken: true });
}

export async function castDelegateBallot(
  payload: CastBallotPayload
): Promise<CastBallotResponse> {
  return invokeElectionVoter<CastBallotResponse>(
    'cast_ballot',
    { ...payload },
    { requireVoterToken: true }
  );
}

export async function logoutDelegate(): Promise<VoterLogoutResponse> {
  const token = getVoterToken();
  try {
    if (!token) {
      return { loggedOut: true };
    }
    return await invokeElectionVoter<VoterLogoutResponse>(
      'logout',
      {},
      { tokenOverride: token }
    );
  } finally {
    clearVoterToken();
  }
}

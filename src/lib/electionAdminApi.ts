import { supabase } from './supabase';
import type {
  AddAccreditedDelegatePayload,
  AddAccreditedDelegateResponse,
  AdminDelegateRow,
  AdminElectionWorkspaceResponse,
  BulkImportDelegatesPayload,
  BulkImportDelegatesResponse,
  CreateElectionPayload,
  DeleteCandidatePayload,
  DeleteDelegatePayload,
  DeleteRacePayload,
  ElectionAdminAction,
  ElectionCandidate,
  ElectionEdgeEnvelope,
  ElectionRace,
  ElectionRecord,
  GenerateAccessCodesPayload,
  GenerateAccessCodesResponse,
  RegenerateAccessCodePayload,
  RegenerateAccessCodeResponse,
  ReorderRacesPayload,
  UpdateElectionPayload,
  UpsertCandidatePayload,
  UpsertDelegatePayload,
  UpsertRacePayload,
} from '../types/elections';

async function invokeElectionAdmin<T>(
  action: ElectionAdminAction,
  payload: Record<string, unknown> = {}
): Promise<T> {
  const { data, error } = await supabase.functions.invoke<ElectionEdgeEnvelope<T>>(
    'election-admin',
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
    throw new Error(error.message || 'Unable to reach election administration service.');
  }

  if (!data || !data.ok) {
    throw new Error(data?.error || 'Election admin request failed.');
  }

  return data.data as T;
}

export async function getElectionAdminWorkspace(
  electionId?: string
): Promise<AdminElectionWorkspaceResponse> {
  return invokeElectionAdmin<AdminElectionWorkspaceResponse>(
    'get_workspace',
    electionId ? { electionId } : {}
  );
}

export async function createElection(
  payload: CreateElectionPayload
): Promise<{ election: ElectionRecord }> {
  return invokeElectionAdmin<{ election: ElectionRecord }>('create_election', { ...payload });
}

export async function updateElection(
  payload: UpdateElectionPayload
): Promise<{ election: ElectionRecord }> {
  return invokeElectionAdmin<{ election: ElectionRecord }>('update_election', { ...payload });
}

export async function upsertElectionRace(
  payload: UpsertRacePayload
): Promise<{ race: ElectionRace }> {
  return invokeElectionAdmin<{ race: ElectionRace }>('upsert_race', { ...payload });
}

export async function deleteElectionRace(
  payload: DeleteRacePayload
): Promise<{ deleted: boolean }> {
  return invokeElectionAdmin<{ deleted: boolean }>('delete_race', { ...payload });
}

export async function reorderElectionRaces(
  payload: ReorderRacesPayload
): Promise<{ races: ElectionRace[] }> {
  return invokeElectionAdmin<{ races: ElectionRace[] }>('reorder_races', { ...payload });
}

export async function upsertElectionCandidate(
  payload: UpsertCandidatePayload
): Promise<{ candidate: ElectionCandidate }> {
  return invokeElectionAdmin<{ candidate: ElectionCandidate }>('upsert_candidate', { ...payload });
}

export async function deleteElectionCandidate(
  payload: DeleteCandidatePayload
): Promise<{ deleted: boolean }> {
  return invokeElectionAdmin<{ deleted: boolean }>('delete_candidate', { ...payload });
}

export async function upsertElectionDelegate(
  payload: UpsertDelegatePayload
): Promise<{ delegate: AdminDelegateRow }> {
  return invokeElectionAdmin<{ delegate: AdminDelegateRow }>('upsert_delegate', { ...payload });
}

export async function bulkImportElectionDelegates(
  payload: BulkImportDelegatesPayload
): Promise<BulkImportDelegatesResponse> {
  return invokeElectionAdmin<BulkImportDelegatesResponse>('bulk_import_delegates', { ...payload });
}

export async function deleteElectionDelegate(
  payload: DeleteDelegatePayload
): Promise<{ deleted: boolean }> {
  return invokeElectionAdmin<{ deleted: boolean }>('delete_delegate', { ...payload });
}

export async function generateElectionAccessCodes(
  payload: GenerateAccessCodesPayload
): Promise<GenerateAccessCodesResponse> {
  return invokeElectionAdmin<GenerateAccessCodesResponse>('generate_access_codes', { ...payload });
}

export async function regenerateElectionAccessCode(
  payload: RegenerateAccessCodePayload
): Promise<RegenerateAccessCodeResponse> {
  return invokeElectionAdmin<RegenerateAccessCodeResponse>('regenerate_access_code', {
    ...payload,
  });
}

export async function addAccreditedElectionDelegate(
  payload: AddAccreditedDelegatePayload
): Promise<AddAccreditedDelegateResponse> {
  return invokeElectionAdmin<AddAccreditedDelegateResponse>('add_accredited_delegate', {
    ...payload,
  });
}

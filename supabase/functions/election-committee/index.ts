import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const MAX_BODY_BYTES = 32_768;
const WRITE_RATE_LIMIT_MAX = 60;
const WRITE_RATE_LIMIT_WINDOW_MS = 60_000;
const KYC_SIGNED_URL_TTL_SECONDS = 60;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const VALID_COMMITTEE_ACTIONS = [
  "open_registration",
  "freeze_roll",
  "open_voting",
  "extend_voting_window",
  "close_voting",
  "unseal_and_certify",
  "publish_results",
  "open_runoff",
  "purge_kyc",
] as const;

type CommitteeActionType = (typeof VALID_COMMITTEE_ACTIONS)[number];

const ALLOWED_HEADERS =
  "authorization, x-client-info, apikey, content-type, cache-control, pragma, x-supabase-api-version";

const DELEGATE_INTERNAL_SELECT =
  "id, election_id, organization_name, organization_category, full_name, phone_e164, access_code_hash, access_code_purpose, access_code_issued_at, access_code_used_at, pin_hash, kyc_status, kyc_submission_version, id_document_path, selfie_path, rejection_reason, failed_login_attempts, locked_until, is_permanently_locked, created_at, updated_at";

// ============================================================================
// CORS, Response & Request Helpers
// ============================================================================

function resolveCors(req: Request): { allowed: boolean; headers: Record<string, string> } {
  const baseHeaders: Record<string, string> = {
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": ALLOWED_HEADERS,
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin",
  };

  const origin = req.headers.get("origin");
  if (!origin) {
    return { allowed: true, headers: baseHeaders };
  }
  if (origin === "null") {
    return { allowed: false, headers: baseHeaders };
  }

  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return { allowed: false, headers: baseHeaders };
  }

  const isLocalhost =
    parsed.protocol === "http:" &&
    (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1");
  const isHttps = parsed.protocol === "https:";

  if (!isHttps && !isLocalhost) {
    return { allowed: false, headers: baseHeaders };
  }

  const configuredOrigins = Deno.env.get("ALLOWED_ORIGINS");
  if (configuredOrigins && configuredOrigins.trim().length > 0) {
    const allowlist = configuredOrigins
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (allowlist.length > 0 && !allowlist.includes(origin)) {
      return { allowed: false, headers: baseHeaders };
    }
  }

  return {
    allowed: true,
    headers: {
      ...baseHeaders,
      "Access-Control-Allow-Origin": origin,
    },
  };
}

function jsonResponse(
  status: number,
  payload: Record<string, unknown>,
  corsHeaders: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function getRequestMetadata(req: Request): { ipAddress: string | null; userAgent: string | null } {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  const realIp = req.headers.get("x-real-ip")?.trim();
  const forwarded = req.headers.get("x-forwarded-for");
  let forwardedRightmost: string | null = null;
  if (forwarded) {
    const hops = forwarded
      .split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops.length > 0) {
      forwardedRightmost = hops[hops.length - 1];
    }
  }
  const rawIp = cfIp || realIp || forwardedRightmost || null;
  const ipAddress = rawIp ? rawIp.slice(0, 64) : null;
  const userAgent = req.headers.get("user-agent")?.slice(0, 256) ?? null;
  return { ipAddress, userAgent };
}

function parseFutureIsoDate(raw: unknown): { ok: true; iso: string } | { ok: false; error: string } {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return { ok: false, error: "A valid ISO timestamp is required." };
  }
  const parsed = new Date(raw.trim());
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, error: "Invalid voting end date/time format." };
  }
  if (parsed.getTime() <= Date.now() + 60_000) {
    return { ok: false, error: "Voting end time must be at least 1 minute in the future." };
  }
  return { ok: true, iso: parsed.toISOString() };
}

function normalizeElectionRecord(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    other_appointments: Array.isArray(row.other_appointments) ? row.other_appointments : [],
  };
}

// ============================================================================
// Internal Types & Helpers
// ============================================================================

interface RawDelegateRow {
  id: string;
  election_id: string;
  organization_name: string;
  organization_category: string;
  full_name: string;
  phone_e164: string | null;
  access_code_hash: string | null;
  access_code_purpose: "initial_onboarding" | "pin_reset" | null;
  access_code_issued_at: string | null;
  access_code_used_at: string | null;
  pin_hash: string | null;
  kyc_status: "not_started" | "submitted" | "partially_approved" | "approved" | "rejected";
  kyc_submission_version: number;
  id_document_path: string | null;
  selfie_path: string | null;
  rejection_reason: string | null;
  failed_login_attempts: number;
  locked_until: string | null;
  is_permanently_locked: boolean;
  created_at: string;
  updated_at: string;
}

interface RawApprovalRow {
  id: string;
  delegate_id: string;
  submission_version: number;
  officer_id: string;
  approved_at: string;
}

interface ProfileLookupItem {
  id: string;
  email: string;
  full_name: string | null;
}

async function writeElectionAuditLog(
  supabaseAdmin: SupabaseClient,
  entry: {
    electionId: string | null;
    actorId: string;
    actorEmail: string;
    actorRole: string;
    action: string;
    targetId?: string | null;
    details?: Record<string, unknown>;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<void> {
  const { error } = await supabaseAdmin.from("election_audit_logs").insert({
    election_id: entry.electionId,
    actor_id: entry.actorId,
    actor_email: entry.actorEmail,
    actor_role: entry.actorRole,
    action: entry.action,
    target_id: entry.targetId ?? null,
    details: entry.details ?? {},
    ip_address: entry.ipAddress,
    user_agent: entry.userAgent,
  });
  if (error) {
    console.error("Failed to write election_audit_logs:", error.message);
  }
}

async function enrichCommitteeAction(
  supabaseAdmin: SupabaseClient,
  act: Record<string, unknown>,
) {
  const ids = Array.from(
    new Set(
      [act.proposed_by, act.confirmed_by, act.cancelled_by].filter(
        (v): v is string => typeof v === "string" && UUID_REGEX.test(v),
      ),
    ),
  );

  const profileMap = new Map<string, ProfileLookupItem>();
  if (ids.length > 0) {
    const { data } = await supabaseAdmin
      .from("profiles")
      .select("id, email, full_name")
      .in("id", ids);
    for (const p of data ?? []) {
      profileMap.set(p.id as string, {
        id: p.id as string,
        email: p.email as string,
        full_name: (p.full_name as string | null) ?? null,
      });
    }
  }

  const proposer = act.proposed_by ? profileMap.get(act.proposed_by as string) : null;
  const confirmer = act.confirmed_by ? profileMap.get(act.confirmed_by as string) : null;
  const canceller = act.cancelled_by ? profileMap.get(act.cancelled_by as string) : null;

  return {
    ...act,
    proposal_payload:
      act.proposal_payload && typeof act.proposal_payload === "object" ? act.proposal_payload : {},
    proposed_by_name: proposer?.full_name ?? null,
    proposed_by_email: proposer?.email ?? null,
    confirmed_by_name: confirmer?.full_name ?? null,
    confirmed_by_email: confirmer?.email ?? null,
    cancelled_by_name: canceller?.full_name ?? null,
    cancelled_by_email: canceller?.email ?? null,
  };
}

async function listAllStorageFilePaths(
  supabaseAdmin: SupabaseClient,
  bucket: string,
  prefix: string,
): Promise<string[]> {
  const collected: string[] = [];
  const queue: string[] = [prefix.replace(/^\/+|\/+$/g, "")];

  while (queue.length > 0) {
    const currentFolder = queue.shift()!;
    let offset = 0;
    const limit = 1000;

    while (true) {
      const { data, error } = await supabaseAdmin.storage.from(bucket).list(currentFolder, {
        limit,
        offset,
        sortBy: { column: "name", order: "asc" },
      });

      if (error) {
        console.error(`Storage list failed for ${bucket}/${currentFolder}:`, error.message);
        break;
      }

      const items = data ?? [];
      for (const item of items) {
        if (!item.name || item.name === ".emptyFolderPlaceholder") {
          continue;
        }
        const fullPath = currentFolder ? `${currentFolder}/${item.name}` : item.name;
        // Supabase Storage returns id === null for virtual folder entries
        if (item.id === null) {
          queue.push(fullPath);
        } else {
          collected.push(fullPath);
        }
      }

      if (items.length < limit) {
        break;
      }
      offset += limit;
    }
  }

  return collected;
}

async function supersedeOtherPendingActions(
  supabaseAdmin: SupabaseClient,
  electionId: string,
  excludeActionId: string,
): Promise<void> {
  const { error } = await supabaseAdmin
    .from("election_committee_actions")
    .update({ status: "superseded" })
    .eq("election_id", electionId)
    .eq("status", "pending")
    .neq("id", excludeActionId);

  if (error) {
    console.error("Failed superseding pending committee actions:", error.message);
  }
}

// ============================================================================
// Main Edge Function Handler
// ============================================================================

Deno.serve(async (req: Request) => {
  const cors = resolveCors(req);

  if (!cors.allowed) {
    return jsonResponse(403, { ok: false, error: "Forbidden origin." }, cors.headers);
  }

  if (req.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: cors.headers });
  }

  if (req.method !== "POST") {
    return jsonResponse(405, { ok: false, error: "Method not allowed." }, cors.headers);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Missing required Supabase environment variables in election-committee.");
    return jsonResponse(500, { ok: false, error: "Server configuration error." }, cors.headers);
  }

  const authHeader = req.headers.get("authorization") ?? "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return jsonResponse(401, { ok: false, error: "Missing authorization token." }, cors.headers);
  }
  const jwt = authHeader.slice(7).trim();
  if (!jwt) {
    return jsonResponse(401, { ok: false, error: "Invalid authorization token." }, cors.headers);
  }

  let rawBodyText: string;
  try {
    const buffer = await req.arrayBuffer();
    if (buffer.byteLength > MAX_BODY_BYTES) {
      return jsonResponse(413, { ok: false, error: "Request payload too large." }, cors.headers);
    }
    rawBodyText = new TextDecoder().decode(buffer);
  } catch {
    return jsonResponse(400, { ok: false, error: "Unable to read request body." }, cors.headers);
  }

  let body: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawBodyText);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return jsonResponse(400, { ok: false, error: "Invalid JSON payload." }, cors.headers);
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return jsonResponse(400, { ok: false, error: "Malformed JSON payload." }, cors.headers);
  }

  const action = typeof body.action === "string" ? body.action : "";

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Authenticate staff JWT
  const {
    data: { user: callerUser },
    error: callerAuthError,
  } = await supabaseAdmin.auth.getUser(jwt);

  if (callerAuthError || !callerUser) {
    return jsonResponse(401, { ok: false, error: "Session expired or invalid. Please sign in again." }, cors.headers);
  }

  const { data: callerProfile, error: callerProfileError } = await supabaseAdmin
    .from("profiles")
    .select("id, email, full_name, role, permissions, is_active, must_change_password, can_manage_election_codes")
    .eq("id", callerUser.id)
    .maybeSingle();

  if (callerProfileError || !callerProfile) {
    return jsonResponse(403, { ok: false, error: "Unauthorized: Staff profile not found." }, cors.headers);
  }

  if (!callerProfile.is_active) {
    return jsonResponse(403, { ok: false, error: "Your account has been suspended." }, cors.headers);
  }

  if (callerProfile.must_change_password) {
    return jsonResponse(
      403,
      { ok: false, error: "You must rotate your temporary password before accessing the Electoral Committee console." },
      cors.headers,
    );
  }

  const isElectoralOfficer = callerProfile.role === "electoral_officer";
  const isSuperAdmin = callerProfile.role === "super_admin";
  const isAuthorizedSuperAdmin = isSuperAdmin && callerProfile.can_manage_election_codes === true;
  const isCommitteeAuthorized = isElectoralOfficer || isAuthorizedSuperAdmin;

  if (!isElectoralOfficer && !isSuperAdmin) {
    return jsonResponse(
      403,
      { ok: false, error: "Forbidden: Only Electoral Officers and Super Administrators may access this console." },
      cors.headers,
    );
  }

  const { ipAddress, userAgent } = getRequestMetadata(req);

  // ==========================================================================
  // 1. GET COMMITTEE WORKSPACE (electoral_officer & super_admin read-only)
  // ==========================================================================
  if (action === "get_committee_workspace") {
    const requestedElectionId =
      typeof body.electionId === "string" && body.electionId.trim().length > 0
        ? body.electionId.trim()
        : null;

    if (requestedElectionId && !UUID_REGEX.test(requestedElectionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const [electionsRes, officersRes] = await Promise.all([
      supabaseAdmin
        .from("elections")
        .select("*")
        .order("created_at", { ascending: false }),
      supabaseAdmin
        .from("profiles")
        .select("id, email, full_name, is_active, must_change_password")
        .eq("role", "electoral_officer")
        .order("created_at", { ascending: true }),
    ]);

    if (electionsRes.error) {
      console.error("Failed loading elections:", electionsRes.error.message);
      return jsonResponse(500, { ok: false, error: "Failed to load elections." }, cors.headers);
    }

    const elections = ((electionsRes.data ?? []) as Array<Record<string, unknown>>).map(
      (e: Record<string, unknown>) => normalizeElectionRecord(e),
    );
    const officers = (officersRes.data ?? []) as Array<Record<string, unknown>>;

    let activeElection = elections[0] ?? null;
    if (requestedElectionId) {
      const matched = elections.find((e: Record<string, unknown>) => e.id === requestedElectionId) ?? null;
      if (!matched) {
        return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
      }
      activeElection = matched;
    }

    if (!activeElection) {
      return jsonResponse(
        200,
        {
          ok: true,
          data: {
            elections,
            activeElection: null,
            races: [],
            roundRaces: [],
            delegates: [],
            officers,
            actions: [],
            roundSummaries: [],
            results: [],
            turnout: {
              roundNumber: 1,
              ballotsCast: 0,
              totalEligible: 0,
              accreditedCount: 0,
              quorumRequired: 0,
              quorumMet: false,
              votedDelegateIds: [],
            },
            currentOfficerId: isCommitteeAuthorized ? callerProfile.id : null,
            isElectoralOfficer: isCommitteeAuthorized,
            serverTime: new Date().toISOString(),
          },
        },
        cors.headers,
      );
    }

    const activeId = activeElection.id as string;
    const currentRound = activeElection.current_round as number;
    const quorumPercentage = activeElection.quorum_percentage as number;

    const [
      racesRes,
      roundRacesRes,
      delegatesRes,
      actionsRes,
      summariesRes,
      resultsRes,
      turnoutRes,
    ] = await Promise.all([
      supabaseAdmin
        .from("election_races")
        .select("*")
        .eq("election_id", activeId)
        .order("display_order", { ascending: true }),
      supabaseAdmin
        .from("election_round_races")
        .select("*")
        .eq("election_id", activeId)
        .order("round_number", { ascending: true })
        .order("created_at", { ascending: true }),
      supabaseAdmin
        .from("election_delegates")
        .select(DELEGATE_INTERNAL_SELECT)
        .eq("election_id", activeId)
        .order("organization_category", { ascending: true })
        .order("organization_name", { ascending: true }),
      supabaseAdmin
        .from("election_committee_actions")
        .select("*")
        .eq("election_id", activeId)
        .order("proposed_at", { ascending: false }),
      supabaseAdmin
        .from("election_round_summaries")
        .select("*")
        .eq("election_id", activeId)
        .order("round_number", { ascending: true }),
      supabaseAdmin
        .from("election_results")
        .select("*")
        .eq("election_id", activeId)
        .order("round_number", { ascending: true }),
      supabaseAdmin
        .from("election_turnout")
        .select("delegate_id")
        .eq("election_id", activeId)
        .eq("round_number", currentRound),
    ]);

    if (
      racesRes.error ||
      roundRacesRes.error ||
      delegatesRes.error ||
      actionsRes.error ||
      summariesRes.error ||
      resultsRes.error ||
      turnoutRes.error
    ) {
      console.error("Committee workspace load failure.");
      return jsonResponse(500, { ok: false, error: "Failed to load committee workspace." }, cors.headers);
    }

    const raceRows = (racesRes.data ?? []) as Array<Record<string, unknown>>;
    const raceIds = raceRows.map((r: Record<string, unknown>) => r.id as string);
    const rawDelegates = (delegatesRes.data ?? []) as RawDelegateRow[];
    const delegateIds = rawDelegates.map((d) => d.id);

    const [candidatesRes, approvalsRes] = await Promise.all([
      raceIds.length > 0
        ? supabaseAdmin
            .from("election_candidates")
            .select("*")
            .in("race_id", raceIds)
            .order("display_order", { ascending: true })
            .order("created_at", { ascending: true })
        : Promise.resolve({ data: [], error: null }),
      delegateIds.length > 0
        ? supabaseAdmin
            .from("election_kyc_approvals")
            .select("id, delegate_id, submission_version, officer_id, approved_at")
            .in("delegate_id", delegateIds)
            .order("approved_at", { ascending: true })
        : Promise.resolve({ data: [], error: null }),
    ]);

    if (candidatesRes.error || approvalsRes.error) {
      return jsonResponse(500, { ok: false, error: "Failed to load candidate or approval records." }, cors.headers);
    }

    const candidateRows = (candidatesRes.data ?? []) as Array<Record<string, unknown>>;
    const approvalRows = (approvalsRes.data ?? []) as RawApprovalRow[];
    const actionRows = (actionsRes.data ?? []) as Array<Record<string, unknown>>;
    const summaryRows = (summariesRes.data ?? []) as Array<Record<string, unknown>>;

    const actorIdSet = new Set<string>();
    for (const a of approvalRows) {
      if (a.officer_id) actorIdSet.add(a.officer_id);
    }
    for (const act of actionRows) {
      if (act.proposed_by) actorIdSet.add(act.proposed_by as string);
      if (act.confirmed_by) actorIdSet.add(act.confirmed_by as string);
      if (act.cancelled_by) actorIdSet.add(act.cancelled_by as string);
    }
    for (const s of summaryRows) {
      if (s.certified_by_1) actorIdSet.add(s.certified_by_1 as string);
      if (s.certified_by_2) actorIdSet.add(s.certified_by_2 as string);
      if (s.published_by_1) actorIdSet.add(s.published_by_1 as string);
      if (s.published_by_2) actorIdSet.add(s.published_by_2 as string);
    }

    const profileMap = new Map<string, ProfileLookupItem>();
    for (const o of officers) {
      profileMap.set(o.id as string, {
        id: o.id as string,
        email: o.email as string,
        full_name: (o.full_name as string | null) ?? null,
      });
    }
    const missingIds = Array.from(actorIdSet).filter((id) => !profileMap.has(id));
    if (missingIds.length > 0) {
      const { data: extraProfiles } = await supabaseAdmin
        .from("profiles")
        .select("id, email, full_name")
        .in("id", missingIds);
      for (const p of extraProfiles ?? []) {
        profileMap.set(p.id as string, {
          id: p.id as string,
          email: p.email as string,
          full_name: (p.full_name as string | null) ?? null,
        });
      }
    }

    const candidatesByRace = new Map<string, Record<string, unknown>[]>();
    const candidateMetaMap = new Map<
      string,
      { nominated_by: string | null; seconded_by: string | null; photo_url: string | null }
    >();
    for (const c of candidateRows) {
      const rid = c.race_id as string;
      const list = candidatesByRace.get(rid) ?? [];
      list.push(c as Record<string, unknown>);
      candidatesByRace.set(rid, list);
      candidateMetaMap.set(c.id as string, {
        nominated_by: (c.nominated_by as string | null) ?? null,
        seconded_by: (c.seconded_by as string | null) ?? null,
        photo_url: (c.photo_url as string | null) ?? null,
      });
    }

    const raceMetaMap = new Map<string, { position_title: string; display_order: number }>();
    const races = raceRows.map((r: Record<string, unknown>) => {
      raceMetaMap.set(r.id as string, {
        position_title: r.position_title as string,
        display_order: r.display_order as number,
      });
      return {
        ...r,
        candidates: candidatesByRace.get(r.id as string) ?? [],
      };
    });

    const votedDelegateIds = ((turnoutRes.data ?? []) as Array<Record<string, unknown>>).map(
      (t: Record<string, unknown>) => t.delegate_id as string,
    );
    const votedSet = new Set<string>(votedDelegateIds);

    const delegates = rawDelegates.map((row) => {
      const activeApprovals = row.kyc_submission_version > 0
        ? approvalRows
            .filter((a) => a.delegate_id === row.id && a.submission_version === row.kyc_submission_version)
            .map((a) => {
              const officer = profileMap.get(a.officer_id);
              return {
                id: a.id,
                delegate_id: a.delegate_id,
                submission_version: a.submission_version,
                officer_id: a.officer_id,
                officer_name: officer?.full_name ?? null,
                officer_email: officer?.email ?? null,
                approved_at: a.approved_at,
              };
            })
        : [];

      const approvedByCurrentOfficer = isCommitteeAuthorized
        ? activeApprovals.some((a) => a.officer_id === callerProfile.id)
        : false;
      const needsCurrentOfficerReview = isCommitteeAuthorized &&
        (row.kyc_status === "submitted" || row.kyc_status === "partially_approved") &&
        (isAuthorizedSuperAdmin || !approvedByCurrentOfficer);

      return {
        id: row.id,
        election_id: row.election_id,
        organization_name: row.organization_name,
        organization_category: row.organization_category,
        full_name: row.full_name,
        phone_e164: row.phone_e164,
        has_active_access_code: Boolean(row.access_code_hash && !row.access_code_used_at),
        access_code_purpose: row.access_code_purpose,
        access_code_issued_at: row.access_code_issued_at,
        access_code_used_at: row.access_code_used_at,
        has_pin: Boolean(row.pin_hash),
        kyc_status: row.kyc_status,
        kyc_submission_version: row.kyc_submission_version,
        has_kyc_documents: Boolean(row.id_document_path && row.selfie_path),
        rejection_reason: row.rejection_reason,
        failed_login_attempts: row.failed_login_attempts,
        locked_until: row.locked_until,
        is_permanently_locked: row.is_permanently_locked,
        approvals_count: activeApprovals.length,
        approvals: activeApprovals,
        has_voted_current_round: votedSet.has(row.id),
        approved_by_current_officer: approvedByCurrentOfficer,
        needs_current_officer_review: needsCurrentOfficerReview,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    });

    const actions = actionRows.map((act: Record<string, unknown>) => {
      const proposer = act.proposed_by ? profileMap.get(act.proposed_by as string) : null;
      const confirmer = act.confirmed_by ? profileMap.get(act.confirmed_by as string) : null;
      const canceller = act.cancelled_by ? profileMap.get(act.cancelled_by as string) : null;
      return {
        ...act,
        proposal_payload:
          act.proposal_payload && typeof act.proposal_payload === "object" ? act.proposal_payload : {},
        proposed_by_name: proposer?.full_name ?? null,
        proposed_by_email: proposer?.email ?? null,
        confirmed_by_name: confirmer?.full_name ?? null,
        confirmed_by_email: confirmer?.email ?? null,
        cancelled_by_name: canceller?.full_name ?? null,
        cancelled_by_email: canceller?.email ?? null,
      };
    });

    const roundSummaries = summaryRows.map((s: Record<string, unknown>) => ({
      ...s,
      certified_by_1_name: profileMap.get(s.certified_by_1 as string)?.full_name ?? null,
      certified_by_2_name: profileMap.get(s.certified_by_2 as string)?.full_name ?? null,
      published_by_1_name: s.published_by_1
        ? profileMap.get(s.published_by_1 as string)?.full_name ?? null
        : null,
      published_by_2_name: s.published_by_2
        ? profileMap.get(s.published_by_2 as string)?.full_name ?? null
        : null,
    }));

    const results = ((resultsRes.data ?? []) as Array<Record<string, unknown>>)
      .map((res: Record<string, unknown>) => {
        const meta = raceMetaMap.get(res.race_id as string);
        const tallies = Array.isArray(res.candidate_tallies)
          ? res.candidate_tallies.map((t: Record<string, unknown>) => {
              const candMeta = candidateMetaMap.get(String(t.candidate_id ?? ""));
              return {
                ...t,
                nominated_by: candMeta?.nominated_by ?? null,
                seconded_by: candMeta?.seconded_by ?? null,
                photo_url: candMeta?.photo_url ?? null,
              };
            })
          : [];
        return {
          ...res,
          candidate_tallies: tallies,
          position_title: meta?.position_title ?? "Unknown Position",
          display_order: meta?.display_order ?? 999,
        };
      })
      .sort((a: Record<string, unknown>, b: Record<string, unknown>) => {
        if (a.round_number !== b.round_number) {
          return (a.round_number as number) - (b.round_number as number);
        }
        return (a.display_order as number) - (b.display_order as number);
      });

    const totalEligible = delegates.length;
    const accreditedCount = delegates.filter((d) => d.kyc_status === "approved").length;
    const quorumRequired = Math.ceil((totalEligible * quorumPercentage) / 100);
    const ballotsCast = votedDelegateIds.length;
    const quorumMet = quorumRequired > 0 && ballotsCast >= quorumRequired;

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          elections,
          activeElection,
          races,
          roundRaces: roundRacesRes.data ?? [],
          delegates,
          officers,
          actions,
          roundSummaries,
          results,
          turnout: {
            roundNumber: currentRound,
            ballotsCast,
            totalEligible,
            accreditedCount,
            quorumRequired,
            quorumMet,
            votedDelegateIds,
          },
          currentOfficerId: isCommitteeAuthorized ? callerProfile.id : null,
          isElectoralOfficer: isCommitteeAuthorized,
          serverTime: new Date().toISOString(),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2. GET AUDIT LOGS (electoral_officer & super_admin read-only)
  // ==========================================================================
  if (action === "get_audit_logs") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const rawLimit = body.limit === undefined ? 50 : Number(body.limit);
    const rawOffset = body.offset === undefined ? 0 : Number(body.offset);
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 200) : 50;
    const offset = Number.isInteger(rawOffset) && rawOffset >= 0 ? rawOffset : 0;
    const actionFilter =
      typeof body.actionFilter === "string" && body.actionFilter.trim().length > 0
        ? body.actionFilter.trim().slice(0, 100)
        : null;

    let query = supabaseAdmin
      .from("election_audit_logs")
      .select("id, election_id, actor_id, actor_email, actor_role, action, target_id, details, ip_address, user_agent, created_at", {
        count: "exact",
      })
      .eq("election_id", electionId)
      .order("created_at", { ascending: false })
      .range(offset, offset + limit - 1);

    if (actionFilter) {
      query = query.eq("action", actionFilter);
    }

    const { data: logs, count, error: logsErr } = await query;
    if (logsErr) {
      console.error("Failed loading election audit logs:", logsErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to load audit logs." }, cors.headers);
    }

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          logs: logs ?? [],
          total: count ?? 0,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // ALL ACTIONS BELOW REQUIRE ELECTORAL OFFICER OR AUTHORIZED SOLE ISSUER ADMIN
  // ==========================================================================
  if (!isCommitteeAuthorized) {
    return jsonResponse(
      403,
      {
        ok: false,
        error:
          "Forbidden: KYC document inspection, accreditation reviews, and committee transitions are restricted to authorized Electoral Committee members.",
      },
      cors.headers,
    );
  }

  // Rate limit officer governance/KYC actions
  const windowStartIso = new Date(Date.now() - WRITE_RATE_LIMIT_WINDOW_MS).toISOString();
  const { count: recentActionsCount, error: rateErr } = await supabaseAdmin
    .from("election_audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("actor_id", callerUser.id)
    .gte("created_at", windowStartIso);

  if (rateErr) {
    return jsonResponse(500, { ok: false, error: "Unable to verify rate limit." }, cors.headers);
  }
  if ((recentActionsCount ?? 0) >= WRITE_RATE_LIMIT_MAX) {
    return jsonResponse(
      429,
      { ok: false, error: "Too many committee actions in a short period. Please wait a minute." },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2B. DIRECT OPEN REGISTRATION (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "open_registration_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct registration opening is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Registration can only be opened from draft status." },
        cors.headers,
      );
    }

    const [racesRes, delegatesCountRes] = await Promise.all([
      supabaseAdmin
        .from("election_races")
        .select("id, position_title")
        .eq("election_id", electionId),
      supabaseAdmin
        .from("election_delegates")
        .select("id", { count: "exact", head: true })
        .eq("election_id", electionId),
    ]);

    const typedRaceList = (racesRes.data ?? []) as Array<Record<string, unknown>>;
    if (typedRaceList.length < 1) {
      return jsonResponse(
        409,
        { ok: false, error: "Add at least one position before opening registration." },
        cors.headers,
      );
    }

    const { data: activeCands } = await supabaseAdmin
      .from("election_candidates")
      .select("race_id")
      .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
      .eq("is_active", true);

    const racesWithCand = new Set(
      ((activeCands ?? []) as Array<Record<string, unknown>>).map(
        (c: Record<string, unknown>) => c.race_id as string,
      ),
    );
    const emptyRace = typedRaceList.find(
      (r: Record<string, unknown>) => !racesWithCand.has(r.id as string),
    );
    if (emptyRace) {
      return jsonResponse(
        409,
        { ok: false, error: `Position "${emptyRace.position_title}" has no active candidates.` },
        cors.headers,
      );
    }

    if ((delegatesCountRes.count ?? 0) < 1) {
      return jsonResponse(
        409,
        { ok: false, error: "Add at least one eligible delegate before opening registration." },
        cors.headers,
      );
    }

    const { data: updatedElection, error: updErr } = await supabaseAdmin
      .from("elections")
      .update({ status: "registration_open" })
      .eq("id", electionId)
      .eq("status", "draft")
      .select("*")
      .maybeSingle();

    if (updErr || !updatedElection) {
      return jsonResponse(
        409,
        { ok: false, error: "Could not open registration due to concurrent state change." },
        cors.headers,
      );
    }

    // Supersede any stale pending open_registration proposals
    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .eq("action_type", "open_registration")
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "registration_opened_by_admin",
      targetId: electionId,
      details: {
        race_count: typedRaceList.length,
        delegate_count: delegatesCountRes.count ?? 0,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(updatedElection as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2C. DIRECT FREEZE VOTER ROLL (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "freeze_roll_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct voter roll freeze is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    if (election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "Voter roll can only be frozen while registration is open." },
        cors.headers,
      );
    }

    const [{ count: liveApprovedCount }, hashRes] = await Promise.all([
      supabaseAdmin
        .from("election_delegates")
        .select("id", { count: "exact", head: true })
        .eq("election_id", electionId)
        .eq("kyc_status", "approved"),
      supabaseAdmin.rpc("rpc_compute_approved_roll_hash", { p_election_id: electionId }),
    ]);

    if ((liveApprovedCount ?? 0) < 1) {
      return jsonResponse(
        409,
        { ok: false, error: "Cannot freeze a voter roll with zero approved delegates." },
        cors.headers,
      );
    }

    if (hashRes.error || typeof hashRes.data !== "string") {
      return jsonResponse(500, { ok: false, error: "Failed to compute accredited voter roll hash." }, cors.headers);
    }

    const nowIso = new Date().toISOString();
    const { data: updatedElection, error: updErr } = await supabaseAdmin
      .from("elections")
      .update({
        status: "roll_frozen",
        roll_frozen_at: nowIso,
        approved_roll_hash: hashRes.data,
      })
      .eq("id", electionId)
      .eq("status", "registration_open")
      .select("*")
      .maybeSingle();

    if (updErr || !updatedElection) {
      return jsonResponse(
        409,
        { ok: false, error: "Could not freeze voter roll due to concurrent state change." },
        cors.headers,
      );
    }

    // Supersede any stale pending freeze_roll proposals
    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .eq("action_type", "freeze_roll")
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "roll_frozen_by_admin",
      targetId: electionId,
      details: {
        accredited_count: liveApprovedCount ?? 0,
        approved_roll_hash: hashRes.data,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(updatedElection as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2D. DIRECT OPEN VOTING (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "open_voting_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct voting opening is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    if (election.status !== "roll_frozen") {
      return jsonResponse(
        409,
        { ok: false, error: "Voting can only be opened after the voter roll is frozen." },
        cors.headers,
      );
    }

    let votingEndsAt: string | null = null;
    if (typeof body.votingEndsAt === "string" && body.votingEndsAt.trim().length > 0) {
      const parsedEnd = parseFutureIsoDate(body.votingEndsAt);
      if (!parsedEnd.ok) {
        return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
      }
      votingEndsAt = parsedEnd.iso;
    }

    const currentRound = election.current_round as number;

    const { data: raceList, error: racesErr } = await supabaseAdmin
      .from("election_races")
      .select("id, position_title, display_order")
      .eq("election_id", electionId)
      .order("display_order", { ascending: true });

    const typedRaceList = (raceList ?? []) as Array<Record<string, unknown>>;
    if (racesErr || typedRaceList.length < 1) {
      return jsonResponse(409, { ok: false, error: "No election positions are configured." }, cors.headers);
    }

    const { data: activeCands, error: candsErr } = await supabaseAdmin
      .from("election_candidates")
      .select("id, race_id")
      .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
      .eq("is_active", true);

    if (candsErr) {
      return jsonResponse(500, { ok: false, error: "Failed loading active candidates." }, cors.headers);
    }

    const countByRace = new Map<string, number>();
    for (const c of (activeCands ?? []) as Array<Record<string, unknown>>) {
      const rid = c.race_id as string;
      countByRace.set(rid, (countByRace.get(rid) ?? 0) + 1);
    }

    const roundRaceRows: Array<{
      election_id: string;
      round_number: number;
      race_id: string;
      ballot_mode: "unopposed" | "contested";
      eligible_candidate_ids: null;
      seats_to_fill: null;
    }> = [];

    for (const r of typedRaceList) {
      const activeCount = countByRace.get(r.id as string) ?? 0;
      if (activeCount < 1) {
        return jsonResponse(
          409,
          { ok: false, error: `Position "${r.position_title}" has no active candidates.` },
          cors.headers,
        );
      }
      roundRaceRows.push({
        election_id: electionId,
        round_number: currentRound,
        race_id: r.id as string,
        ballot_mode: activeCount === 1 ? "unopposed" : "contested",
        eligible_candidate_ids: null,
        seats_to_fill: null,
      });
    }

    const { error: rrErr } = await supabaseAdmin
      .from("election_round_races")
      .upsert(roundRaceRows, { onConflict: "election_id,round_number,race_id" });

    if (rrErr) {
      console.error("Failed populating election_round_races:", rrErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to initialize round ballot positions." }, cors.headers);
    }

    const nowIso = new Date().toISOString();
    const { data: updatedElection, error: updErr } = await supabaseAdmin
      .from("elections")
      .update({
        status: "voting_open",
        voting_opens_at: nowIso,
        voting_ends_at: votingEndsAt,
      })
      .eq("id", electionId)
      .eq("status", "roll_frozen")
      .select("*")
      .maybeSingle();

    if (updErr || !updatedElection) {
      return jsonResponse(
        409,
        { ok: false, error: "Could not open voting due to concurrent state change." },
        cors.headers,
      );
    }

    // Supersede any stale pending open_voting proposals
    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .eq("action_type", "open_voting")
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "voting_opened_by_admin",
      targetId: electionId,
      details: {
        round_number: currentRound,
        race_count: roundRaceRows.length,
        voting_ends_at: votingEndsAt,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(updatedElection as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2E. DIRECT REOPEN VOTING (Authorized Sole Code Issuer Super Admin Only)
  //     Preserves all cast ballots, receipts & turnout; clears current-round
  //     certification/publication snapshot if reopening from certified.
  // ==========================================================================
  if (action === "reopen_voting_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct voting reopen is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    const previousStatus = election.status as string;
    if (previousStatus !== "voting_closed" && previousStatus !== "certified") {
      return jsonResponse(
        409,
        { ok: false, error: "Voting can only be reopened from voting_closed or certified status." },
        cors.headers,
      );
    }

    let votingEndsAt: string | null = null;
    if (typeof body.votingEndsAt === "string" && body.votingEndsAt.trim().length > 0) {
      const parsedEnd = parseFutureIsoDate(body.votingEndsAt);
      if (!parsedEnd.ok) {
        return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
      }
      votingEndsAt = parsedEnd.iso;
    }

    const currentRound = election.current_round as number;

    if (previousStatus === "certified") {
      const [delReceipts, delResults, delSummary] = await Promise.all([
        supabaseAdmin
          .from("election_published_receipts")
          .delete()
          .eq("election_id", electionId)
          .eq("round_number", currentRound),
        supabaseAdmin
          .from("election_results")
          .delete()
          .eq("election_id", electionId)
          .eq("round_number", currentRound),
        supabaseAdmin
          .from("election_round_summaries")
          .delete()
          .eq("election_id", electionId)
          .eq("round_number", currentRound),
      ]);

      if (delReceipts.error || delResults.error || delSummary.error) {
        console.error("Failed clearing certified round snapshot before reopen:", {
          receiptsErr: delReceipts.error?.message,
          resultsErr: delResults.error?.message,
          summaryErr: delSummary.error?.message,
        });
        return jsonResponse(500, { ok: false, error: "Failed to uncertify round before reopening." }, cors.headers);
      }
    }

    const { data: updatedElection, error: updErr } = await supabaseAdmin
      .from("elections")
      .update({
        status: "voting_open",
        voting_ends_at: votingEndsAt,
      })
      .eq("id", electionId)
      .in("status", ["voting_closed", "certified"])
      .select("*")
      .maybeSingle();

    if (updErr || !updatedElection) {
      return jsonResponse(
        409,
        { ok: false, error: "Could not reopen voting due to concurrent state change." },
        cors.headers,
      );
    }

    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .in("action_type", ["close_voting", "unseal_and_certify", "publish_results", "open_runoff"])
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "voting_reopened_by_admin",
      targetId: electionId,
      details: {
        previous_status: previousStatus,
        round_number: currentRound,
        voting_ends_at: votingEndsAt,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(updatedElection as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2F. DIRECT EXTEND VOTING WINDOW (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "extend_voting_window_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct deadline extension is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const parsedEnd = parseFutureIsoDate(body.votingEndsAt);
    if (!parsedEnd.ok) {
      return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
    }

    const { data: updatedElection, error: updErr } = await supabaseAdmin
      .from("elections")
      .update({ voting_ends_at: parsedEnd.iso })
      .eq("id", electionId)
      .eq("status", "voting_open")
      .select("*")
      .maybeSingle();

    if (updErr || !updatedElection) {
      return jsonResponse(
        409,
        { ok: false, error: "Voting window can only be extended while voting is open." },
        cors.headers,
      );
    }

    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .eq("action_type", "extend_voting_window")
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "voting_window_extended_by_admin",
      targetId: electionId,
      details: { voting_ends_at: parsedEnd.iso },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(updatedElection as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2G. DIRECT CLOSE VOTING (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "close_voting_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct voting closure is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: closeRes, error: closeErr } = await supabaseAdmin.rpc("rpc_close_election_voting", {
      p_election_id: electionId,
    });

    if (closeErr || !closeRes) {
      return jsonResponse(
        409,
        { ok: false, error: closeErr?.message || "Unable to close voting right now." },
        cors.headers,
      );
    }

    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .in("action_type", ["close_voting", "extend_voting_window"])
      .eq("status", "pending");

    const { data: updatedElection } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .single();

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "voting_closed_by_admin",
      targetId: electionId,
      details: { result: closeRes },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: updatedElection
            ? normalizeElectionRecord(updatedElection as Record<string, unknown>)
            : null,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2H. DIRECT PUBLISH OFFICIAL RESULTS (Authorized Sole Code Issuer Super Admin Only)
  // ==========================================================================
  if (action === "publish_results_direct") {
    if (!isAuthorizedSuperAdmin) {
      return jsonResponse(
        403,
        { ok: false, error: "Forbidden: Direct results publishing is restricted to the authorized Super Administrator." },
        cors.headers,
      );
    }

    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    const targetRound =
      typeof body.roundNumber === "number" && Number.isInteger(body.roundNumber) && body.roundNumber >= 1
        ? body.roundNumber
        : (election.current_round as number);

    const nowIso = new Date().toISOString();
    const { data: updatedSummary, error: pubErr } = await supabaseAdmin
      .from("election_round_summaries")
      .update({
        published_at: nowIso,
        published_by_1: callerProfile.id,
        published_by_2: null,
      })
      .eq("election_id", electionId)
      .eq("round_number", targetRound)
      .is("published_at", null)
      .select("id")
      .maybeSingle();

    if (pubErr || !updatedSummary) {
      return jsonResponse(
        409,
        { ok: false, error: `Round ${targetRound} is either not certified yet or already published.` },
        cors.headers,
      );
    }

    await supabaseAdmin
      .from("election_committee_actions")
      .update({ status: "superseded" })
      .eq("election_id", electionId)
      .eq("action_type", "publish_results")
      .eq("status", "pending");

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "results_published_by_admin",
      targetId: electionId,
      details: { round_number: targetRound },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: normalizeElectionRecord(election as Record<string, unknown>),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 3. GET KYC SIGNED URLS (60s expiry, audit-logged)
  // ==========================================================================
  if (action === "get_kyc_signed_urls") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    const delegateId = typeof body.delegateId === "string" ? body.delegateId.trim() : "";

    if (!UUID_REGEX.test(electionId) || !UUID_REGEX.test(delegateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election or delegate ID." }, cors.headers);
    }

    const { data: delegate, error: delErr } = await supabaseAdmin
      .from("election_delegates")
      .select("id, election_id, organization_name, full_name, kyc_status, kyc_submission_version, id_document_path, selfie_path")
      .eq("id", delegateId)
      .eq("election_id", electionId)
      .maybeSingle();

    if (delErr || !delegate) {
      return jsonResponse(404, { ok: false, error: "Delegate not found in this election." }, cors.headers);
    }

    const idPath = delegate.id_document_path as string | null;
    const selfiePath = delegate.selfie_path as string | null;
    if (!idPath || !selfiePath) {
      return jsonResponse(
        404,
        { ok: false, error: "No KYC identity documents are on file for this delegate (not uploaded or already purged)." },
        cors.headers,
      );
    }

    const expectedPrefix = `${electionId}/${delegateId}/`;
    if (!idPath.startsWith(expectedPrefix) || !selfiePath.startsWith(expectedPrefix)) {
      console.error("Unexpected KYC path prefix detected for delegate:", delegateId);
      return jsonResponse(400, { ok: false, error: "Invalid KYC document path." }, cors.headers);
    }

    const [idUrlRes, selfieUrlRes] = await Promise.all([
      supabaseAdmin.storage
        .from("election-kyc")
        .createSignedUrl(idPath, KYC_SIGNED_URL_TTL_SECONDS),
      supabaseAdmin.storage
        .from("election-kyc")
        .createSignedUrl(selfiePath, KYC_SIGNED_URL_TTL_SECONDS),
    ]);

    if (idUrlRes.error || !idUrlRes.data?.signedUrl || selfieUrlRes.error || !selfieUrlRes.data?.signedUrl) {
      console.error("Failed signing KYC view URLs:", {
        idErr: idUrlRes.error?.message,
        selfieErr: selfieUrlRes.error?.message,
      });
      return jsonResponse(
        500,
        { ok: false, error: "Unable to generate temporary secure viewing links for KYC photos." },
        cors.headers,
      );
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "kyc_viewed",
      targetId: delegateId,
      details: {
        organization_name: delegate.organization_name,
        delegate_name: delegate.full_name,
        kyc_status: delegate.kyc_status,
        submission_version: delegate.kyc_submission_version,
        expires_in_seconds: KYC_SIGNED_URL_TTL_SECONDS,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          delegateId,
          submissionVersion: delegate.kyc_submission_version as number,
          idDocumentUrl: idUrlRes.data.signedUrl,
          selfieUrl: selfieUrlRes.data.signedUrl,
          expiresInSeconds: KYC_SIGNED_URL_TTL_SECONDS,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 4. REVIEW KYC (2-of-3 atomic RPC)
  // ==========================================================================
  if (action === "review_kyc") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    const delegateId = typeof body.delegateId === "string" ? body.delegateId.trim() : "";
    const decision = typeof body.decision === "string" ? body.decision.trim() : "";
    const rejectionReason =
      typeof body.rejectionReason === "string" ? body.rejectionReason.trim() : "";

    if (!UUID_REGEX.test(electionId) || !UUID_REGEX.test(delegateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election or delegate ID." }, cors.headers);
    }
    if (decision !== "approve" && decision !== "reject") {
      return jsonResponse(400, { ok: false, error: "Decision must be 'approve' or 'reject'." }, cors.headers);
    }
    if (decision === "reject" && (rejectionReason.length < 5 || rejectionReason.length > 500)) {
      return jsonResponse(
        400,
        { ok: false, error: "A clear rejection reason (5–500 characters) is required." },
        cors.headers,
      );
    }

    const { data: delCheck, error: delCheckErr } = await supabaseAdmin
      .from("election_delegates")
      .select(
        "id, election_id, organization_name, full_name, kyc_status, kyc_submission_version, id_document_path, selfie_path",
      )
      .eq("id", delegateId)
      .eq("election_id", electionId)
      .maybeSingle();

    if (delCheckErr || !delCheck) {
      return jsonResponse(404, { ok: false, error: "Delegate not found in this election." }, cors.headers);
    }

    let resultObj: Record<string, unknown>;

    if (isAuthorizedSuperAdmin && decision === "approve") {
      // Sole Code Issuer direct full approval (works for both 'submitted' and 'partially_approved',
      // including delegates previously given a 1/2 approval by this admin)
      const { data: elecRow, error: elecErr } = await supabaseAdmin
        .from("elections")
        .select("id, status")
        .eq("id", electionId)
        .maybeSingle();

      if (elecErr || !elecRow || elecRow.status !== "registration_open") {
        return jsonResponse(
          409,
          { ok: false, error: "KYC reviews are only permitted while registration is open." },
          cors.headers,
        );
      }

      if (delCheck.kyc_status !== "submitted" && delCheck.kyc_status !== "partially_approved") {
        return jsonResponse(
          409,
          {
            ok: false,
            error: `Delegate KYC is not awaiting committee review (current status: ${delCheck.kyc_status}).`,
          },
          cors.headers,
        );
      }

      const submissionVersion = Number(delCheck.kyc_submission_version ?? 0);
      if (submissionVersion < 1 || !delCheck.id_document_path || !delCheck.selfie_path) {
        return jsonResponse(
          400,
          { ok: false, error: "Delegate has no complete KYC upload on file." },
          cors.headers,
        );
      }

      const { error: approvalInsertErr } = await supabaseAdmin
        .from("election_kyc_approvals")
        .upsert(
          {
            delegate_id: delegateId,
            submission_version: submissionVersion,
            officer_id: callerProfile.id,
          },
          { onConflict: "delegate_id,submission_version,officer_id", ignoreDuplicates: true },
        );

      if (approvalInsertErr) {
        console.error("Failed recording direct admin KYC approval:", approvalInsertErr.message);
        return jsonResponse(500, { ok: false, error: "Unable to record KYC approval." }, cors.headers);
      }

      const { data: updatedDel, error: delUpdateErr } = await supabaseAdmin
        .from("election_delegates")
        .update({
          kyc_status: "approved",
          rejection_reason: null,
        })
        .eq("id", delegateId)
        .eq("election_id", electionId)
        .in("kyc_status", ["submitted", "partially_approved"])
        .select("id, kyc_status, kyc_submission_version")
        .maybeSingle();

      if (delUpdateErr || !updatedDel) {
        return jsonResponse(
          409,
          { ok: false, error: "Delegate KYC status changed before approval could be saved. Please refresh." },
          cors.headers,
        );
      }

      const { count: approvalsCount } = await supabaseAdmin
        .from("election_kyc_approvals")
        .select("id", { count: "exact", head: true })
        .eq("delegate_id", delegateId)
        .eq("submission_version", submissionVersion);

      resultObj = {
        delegate_id: delegateId,
        election_id: electionId,
        kyc_status: "approved",
        kyc_submission_version: submissionVersion,
        approvals_count: approvalsCount ?? 1,
        rejection_reason: null,
      };
    } else {
      const { data: rpcResult, error: rpcErr } = await supabaseAdmin.rpc("rpc_review_delegate_kyc", {
        p_delegate_id: delegateId,
        p_officer_id: callerProfile.id,
        p_decision: decision,
        p_rejection_reason: decision === "reject" ? rejectionReason : null,
      });

      if (rpcErr || !rpcResult || typeof rpcResult !== "object") {
        const msg = rpcErr?.message || "Failed to submit KYC review.";
        const status = msg.toLowerCase().includes("already approved") ||
            msg.toLowerCase().includes("only permitted") ||
            msg.toLowerCase().includes("not awaiting")
          ? 409
          : 400;
        return jsonResponse(status, { ok: false, error: msg }, cors.headers);
      }

      resultObj = rpcResult as Record<string, unknown>;
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: decision === "approve" ? "kyc_approved" : "kyc_rejected",
      targetId: delegateId,
      details: {
        decision,
        organization_name: delCheck.organization_name,
        delegate_name: delCheck.full_name,
        kyc_status: resultObj.kyc_status,
        kyc_submission_version: resultObj.kyc_submission_version,
        approvals_count: resultObj.approvals_count,
        direct_admin_approval: isAuthorizedSuperAdmin && decision === "approve",
        rejection_reason: resultObj.rejection_reason ?? null,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          delegateId: resultObj.delegate_id as string,
          electionId: resultObj.election_id as string,
          kycStatus: resultObj.kyc_status as string,
          kycSubmissionVersion: resultObj.kyc_submission_version as number,
          approvalsCount: resultObj.approvals_count as number,
          rejectionReason: (resultObj.rejection_reason as string | null) ?? null,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 5. PROPOSE 2-OF-3 COMMITTEE ACTION
  // ==========================================================================
  if (action === "propose_action") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    const actionType = typeof body.actionType === "string" ? body.actionType.trim() : "";
    const notes =
      typeof body.notes === "string" && body.notes.trim().length > 0
        ? body.notes.trim().slice(0, 500)
        : null;
    const rawPayload =
      body.payload && typeof body.payload === "object" && !Array.isArray(body.payload)
        ? (body.payload as Record<string, unknown>)
        : {};

    if (!UUID_REGEX.test(electionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers);
    }
    if (!VALID_COMMITTEE_ACTIONS.includes(actionType as CommitteeActionType)) {
      return jsonResponse(400, { ok: false, error: "Unsupported committee action type." }, cors.headers);
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    const electionStatus = election.status as string;
    const currentRound = election.current_round as number;
    const typedAction = actionType as CommitteeActionType;
    let proposalPayload: Record<string, unknown> = {};

    if (typedAction === "open_registration") {
      if (electionStatus !== "draft") {
        return jsonResponse(
          409,
          { ok: false, error: "Registration can only be opened from draft status." },
          cors.headers,
        );
      }

      const [officersCountRes, racesRes, delegatesCountRes] = await Promise.all([
        supabaseAdmin
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .or("role.eq.electoral_officer,and(role.eq.super_admin,can_manage_election_codes.eq.true)")
          .eq("is_active", true)
          .eq("must_change_password", false),
        supabaseAdmin
          .from("election_races")
          .select("id, position_title")
          .eq("election_id", electionId),
        supabaseAdmin
          .from("election_delegates")
          .select("id", { count: "exact", head: true })
          .eq("election_id", electionId),
      ]);

      const activeOfficerCount = officersCountRes.count ?? 0;
      if (activeOfficerCount < 2) {
        return jsonResponse(
          409,
          {
            ok: false,
            error:
              "At least 2 active authorized Electoral Committee accounts are required before proposing registration open.",
          },
          cors.headers,
        );
      }

      const raceList = racesRes.data ?? [];
      if (raceList.length < 1) {
        return jsonResponse(
          409,
          { ok: false, error: "Configure at least one election position before opening registration." },
          cors.headers,
        );
      }

      const typedRaceList = raceList as Array<Record<string, unknown>>;
      const { data: activeCands } = await supabaseAdmin
        .from("election_candidates")
        .select("race_id")
        .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
        .eq("is_active", true);

      const racesWithCand = new Set(
        ((activeCands ?? []) as Array<Record<string, unknown>>).map(
          (c: Record<string, unknown>) => c.race_id as string,
        ),
      );
      const emptyRace = typedRaceList.find(
        (r: Record<string, unknown>) => !racesWithCand.has(r.id as string),
      );
      if (emptyRace) {
        return jsonResponse(
          409,
          {
            ok: false,
            error: `Position "${emptyRace.position_title}" has no active candidate. Add at least one active candidate per position before opening registration.`,
          },
          cors.headers,
        );
      }

      if ((delegatesCountRes.count ?? 0) < 1) {
        return jsonResponse(
          409,
          { ok: false, error: "Add at least one eligible delegate before opening registration." },
          cors.headers,
        );
      }

      proposalPayload = {
        active_officer_count: activeOfficerCount,
        race_count: raceList.length,
        delegate_count: delegatesCountRes.count ?? 0,
      };
    } else if (typedAction === "freeze_roll") {
      if (electionStatus !== "registration_open") {
        return jsonResponse(
          409,
          { ok: false, error: "The voter roll can only be frozen while registration is open." },
          cors.headers,
        );
      }

      const [hashRes, delegatesRes] = await Promise.all([
        supabaseAdmin.rpc("rpc_compute_approved_roll_hash", { p_election_id: electionId }),
        supabaseAdmin
          .from("election_delegates")
          .select("id, kyc_status")
          .eq("election_id", electionId),
      ]);

      if (hashRes.error || typeof hashRes.data !== "string" || delegatesRes.error) {
        return jsonResponse(500, { ok: false, error: "Failed to snapshot accredited voter roll." }, cors.headers);
      }

      const allDels = (delegatesRes.data ?? []) as Array<Record<string, unknown>>;
      const approvedCount = allDels.filter((d: Record<string, unknown>) => d.kyc_status === "approved").length;
      const pendingReviewCount = allDels.filter(
        (d: Record<string, unknown>) =>
          d.kyc_status === "submitted" || d.kyc_status === "partially_approved",
      ).length;
      const unverifiedCount = allDels.length - approvedCount;

      if (approvedCount < 1) {
        return jsonResponse(
          409,
          { ok: false, error: "At least one delegate must have 2/2 approved KYC before freezing the voter roll." },
          cors.headers,
        );
      }

      proposalPayload = {
        approved_delegate_ids_hash: hashRes.data,
        approved_count: approvedCount,
        unverified_count: unverifiedCount,
        pending_review_count: pendingReviewCount,
        total_eligible_count: allDels.length,
      };
    } else if (typedAction === "open_voting") {
      if (electionStatus !== "roll_frozen") {
        return jsonResponse(
          409,
          { ok: false, error: "Voting can only be opened after the accredited voter roll is frozen." },
          cors.headers,
        );
      }

      let votingEndsAt: string | null = null;
      if (rawPayload.voting_ends_at !== undefined && rawPayload.voting_ends_at !== null && String(rawPayload.voting_ends_at).trim() !== "") {
        const parsedEnd = parseFutureIsoDate(rawPayload.voting_ends_at);
        if (!parsedEnd.ok) {
          return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
        }
        votingEndsAt = parsedEnd.iso;
      }

      const { data: raceList } = await supabaseAdmin
        .from("election_races")
        .select("id, position_title")
        .eq("election_id", electionId);

      if (!raceList || raceList.length < 1) {
        return jsonResponse(409, { ok: false, error: "No election positions are configured." }, cors.headers);
      }

      const typedRaceList = raceList as Array<Record<string, unknown>>;
      const { data: activeCands } = await supabaseAdmin
        .from("election_candidates")
        .select("race_id")
        .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
        .eq("is_active", true);

      const racesWithCand = new Set(
        ((activeCands ?? []) as Array<Record<string, unknown>>).map(
          (c: Record<string, unknown>) => c.race_id as string,
        ),
      );
      const emptyRace = typedRaceList.find(
        (r: Record<string, unknown>) => !racesWithCand.has(r.id as string),
      );
      if (emptyRace) {
        return jsonResponse(
          409,
          { ok: false, error: `Position "${emptyRace.position_title}" has no active candidates.` },
          cors.headers,
        );
      }

      proposalPayload = {
        round_number: currentRound,
        voting_ends_at: votingEndsAt,
      };
    } else if (typedAction === "extend_voting_window") {
      if (electionStatus !== "voting_open") {
        return jsonResponse(
          409,
          { ok: false, error: "Voting window can only be extended while voting is open." },
          cors.headers,
        );
      }

      const parsedEnd = parseFutureIsoDate(rawPayload.voting_ends_at);
      if (!parsedEnd.ok) {
        return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
      }

      if (election.voting_ends_at) {
        const prevMs = new Date(election.voting_ends_at as string).getTime();
        const nextMs = new Date(parsedEnd.iso).getTime();
        if (!Number.isNaN(prevMs) && nextMs <= prevMs) {
          return jsonResponse(
            400,
            { ok: false, error: "New voting end time must be later than the current closing time." },
            cors.headers,
          );
        }
      }

      const reason =
        typeof rawPayload.reason === "string" && rawPayload.reason.trim().length > 0
          ? rawPayload.reason.trim().slice(0, 300)
          : undefined;

      proposalPayload = {
        voting_ends_at: parsedEnd.iso,
        previous_voting_ends_at: election.voting_ends_at ?? null,
        ...(reason ? { reason } : {}),
      };
    } else if (typedAction === "close_voting") {
      if (electionStatus !== "voting_open") {
        return jsonResponse(
          409,
          { ok: false, error: "Voting can only be closed while voting is open." },
          cors.headers,
        );
      }

      const { count: turnoutCount } = await supabaseAdmin
        .from("election_turnout")
        .select("delegate_id", { count: "exact", head: true })
        .eq("election_id", electionId)
        .eq("round_number", currentRound);

      proposalPayload = {
        round_number: currentRound,
        turnout_at_proposal: turnoutCount ?? 0,
      };
    } else if (typedAction === "unseal_and_certify") {
      if (electionStatus !== "voting_closed") {
        return jsonResponse(
          409,
          { ok: false, error: "Ballot box can only be unsealed and certified after voting is closed." },
          cors.headers,
        );
      }

      const { data: existingSummary } = await supabaseAdmin
        .from("election_round_summaries")
        .select("id")
        .eq("election_id", electionId)
        .eq("round_number", currentRound)
        .maybeSingle();

      if (existingSummary) {
        return jsonResponse(409, { ok: false, error: `Round ${currentRound} has already been certified.` }, cors.headers);
      }

      proposalPayload = {
        round_number: currentRound,
      };
    } else if (typedAction === "publish_results") {
      if (electionStatus !== "certified") {
        return jsonResponse(
          409,
          { ok: false, error: "Results can only be published after certification." },
          cors.headers,
        );
      }

      const targetRound =
        rawPayload.round_number !== undefined && Number.isInteger(Number(rawPayload.round_number))
          ? Number(rawPayload.round_number)
          : currentRound;

      const { data: summaryRow } = await supabaseAdmin
        .from("election_round_summaries")
        .select("id, round_number, published_at")
        .eq("election_id", electionId)
        .eq("round_number", targetRound)
        .maybeSingle();

      if (!summaryRow) {
        return jsonResponse(
          404,
          { ok: false, error: `Certified results for Round ${targetRound} were not found.` },
          cors.headers,
        );
      }
      if (summaryRow.published_at) {
        return jsonResponse(
          409,
          { ok: false, error: `Official results for Round ${targetRound} are already published.` },
          cors.headers,
        );
      }

      proposalPayload = {
        round_number: targetRound,
      };
    } else if (typedAction === "open_runoff") {
      if (electionStatus !== "certified") {
        return jsonResponse(
          409,
          { ok: false, error: "A tie-breaker runoff can only be opened after the current round is certified." },
          cors.headers,
        );
      }

      const rawRaceIds = Array.isArray(rawPayload.runoff_race_ids)
        ? rawPayload.runoff_race_ids
        : Array.isArray(rawPayload.race_ids)
        ? rawPayload.race_ids
        : [];

      const raceIds = Array.from(
        new Set(rawRaceIds.map((id) => (typeof id === "string" ? id.trim() : ""))),
      );

      if (raceIds.length === 0 || raceIds.some((id) => !UUID_REGEX.test(id))) {
        return jsonResponse(
          400,
          { ok: false, error: "Select at least one tied position (valid race IDs) for the runoff round." },
          cors.headers,
        );
      }

      const { data: tiedResults, error: tiedErr } = await supabaseAdmin
        .from("election_results")
        .select("race_id, outcome, tied_candidate_ids")
        .eq("election_id", electionId)
        .eq("round_number", currentRound)
        .eq("outcome", "tied");

      if (tiedErr) {
        return jsonResponse(500, { ok: false, error: "Failed to verify tied positions." }, cors.headers);
      }

      const tiedMap = new Map<string, string[]>();
      for (const r of (tiedResults ?? []) as Array<Record<string, unknown>>) {
        tiedMap.set(r.race_id as string, (r.tied_candidate_ids as string[]) ?? []);
      }
      for (const rid of raceIds) {
        const tiedCands = tiedMap.get(rid);
        if (!tiedCands || tiedCands.length < 1) {
          return jsonResponse(
            409,
            { ok: false, error: "Every runoff position must have a certified 'tied' outcome in the previous round." },
            cors.headers,
          );
        }
      }

      let votingEndsAt: string | null = null;
      if (rawPayload.voting_ends_at !== undefined && rawPayload.voting_ends_at !== null && String(rawPayload.voting_ends_at).trim() !== "") {
        const parsedEnd = parseFutureIsoDate(rawPayload.voting_ends_at);
        if (!parsedEnd.ok) {
          return jsonResponse(400, { ok: false, error: parsedEnd.error }, cors.headers);
        }
        votingEndsAt = parsedEnd.iso;
      }

      proposalPayload = {
        round_number: currentRound + 1,
        runoff_race_ids: raceIds,
        voting_ends_at: votingEndsAt,
      };
    } else if (typedAction === "purge_kyc") {
      if (electionStatus !== "certified") {
        return jsonResponse(
          409,
          { ok: false, error: "Sensitive KYC photos can only be purged after the election is certified." },
          cors.headers,
        );
      }
      if (election.kyc_purged_at) {
        return jsonResponse(
          409,
          { ok: false, error: "KYC identity documents have already been purged for this election." },
          cors.headers,
        );
      }

      const reason =
        typeof rawPayload.reason === "string" && rawPayload.reason.trim().length > 0
          ? rawPayload.reason.trim().slice(0, 300)
          : undefined;
      proposalPayload = reason ? { reason } : {};
    }

    const { data: insertedAction, error: insertErr } = await supabaseAdmin
      .from("election_committee_actions")
      .insert({
        election_id: electionId,
        action_type: typedAction,
        proposal_payload: proposalPayload,
        status: "pending",
        proposed_by: callerProfile.id,
        notes,
      })
      .select("*")
      .single();

    if (insertErr) {
      if (insertErr.code === "23505") {
        return jsonResponse(
          409,
          {
            ok: false,
            error:
              "A pending proposal for this action already exists. A second Electoral Officer may confirm it, or cancel it before creating a new one.",
          },
          cors.headers,
        );
      }
      console.error("Failed inserting committee proposal:", insertErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to create committee proposal." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "committee_action_proposed",
      targetId: insertedAction.id as string,
      details: {
        action_type: typedAction,
        proposal_payload: proposalPayload,
        notes,
      },
      ipAddress,
      userAgent,
    });

    const enriched = await enrichCommitteeAction(supabaseAdmin, insertedAction as Record<string, unknown>);
    return jsonResponse(201, { ok: true, data: { committeeAction: enriched } }, cors.headers);
  }

  // ==========================================================================
  // 6. CONFIRM 2-OF-3 COMMITTEE ACTION (2nd Distinct Electoral Officer)
  // ==========================================================================
  if (action === "confirm_action") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";

    if (!UUID_REGEX.test(electionId) || !UUID_REGEX.test(actionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election or action ID." }, cors.headers);
    }

    const { data: actionRow, error: actErr } = await supabaseAdmin
      .from("election_committee_actions")
      .select("*")
      .eq("id", actionId)
      .eq("election_id", electionId)
      .maybeSingle();

    if (actErr || !actionRow) {
      return jsonResponse(404, { ok: false, error: "Committee proposal not found." }, cors.headers);
    }

    if (actionRow.status !== "pending") {
      return jsonResponse(
        409,
        { ok: false, error: `This proposal is no longer pending (current status: ${actionRow.status}).` },
        cors.headers,
      );
    }

    if (actionRow.proposed_by === callerProfile.id) {
      return jsonResponse(
        403,
        {
          ok: false,
          error: "Dual-control enforcement: you proposed this action; a second distinct Electoral Officer must confirm it.",
        },
        cors.headers,
      );
    }

    // Re-verify the proposing member is still an active authorized Electoral Committee account
    const { data: proposerProfile, error: proposerErr } = await supabaseAdmin
      .from("profiles")
      .select("id, role, is_active, must_change_password, can_manage_election_codes")
      .eq("id", actionRow.proposed_by as string)
      .maybeSingle();

    const proposerAuthorized = Boolean(
      proposerProfile &&
        proposerProfile.is_active &&
        !proposerProfile.must_change_password &&
        (proposerProfile.role === "electoral_officer" ||
          (proposerProfile.role === "super_admin" && proposerProfile.can_manage_election_codes === true)),
    );

    if (proposerErr || !proposerAuthorized) {
      return jsonResponse(
        409,
        {
          ok: false,
          error:
            "The committee member who proposed this action is no longer active. Cancel this proposal and create a fresh proposal.",
        },
        cors.headers,
      );
    }

    const { data: election, error: electionErr } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (electionErr || !election) {
      return jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers);
    }

    const electionStatus = election.status as string;
    const currentRound = election.current_round as number;
    const actionType = actionRow.action_type as CommitteeActionType;
    const payload =
      actionRow.proposal_payload && typeof actionRow.proposal_payload === "object"
        ? (actionRow.proposal_payload as Record<string, unknown>)
        : {};
    const nowIso = new Date().toISOString();

    let certification: Record<string, unknown> | null = null;
    let purgedFilesCount: number | undefined = undefined;
    let shouldSupersedeOthers = true;
    let claimedAction: Record<string, unknown> | null = null;

    // Atomically claim the pending proposal BEFORE executing mutations so two concurrent officers
    // can never double-execute an action (e.g. extend_voting_window or purge_kyc).
    const claimPendingAction = async (): Promise<
      { ok: true; row: Record<string, unknown> } | { ok: false; response: Response }
    > => {
      const { data: claimed, error: claimErr } = await supabaseAdmin
        .from("election_committee_actions")
        .update({
          status: "executed",
          confirmed_by: callerProfile.id,
          confirmed_at: nowIso,
        })
        .eq("id", actionId)
        .eq("election_id", electionId)
        .eq("status", "pending")
        .select("*")
        .maybeSingle();

      if (claimErr) {
        console.error("Failed claiming committee proposal:", claimErr.message);
        return {
          ok: false,
          response: jsonResponse(
            500,
            { ok: false, error: "Unable to record committee confirmation. Please try again." },
            cors.headers,
          ),
        };
      }
      if (!claimed) {
        return {
          ok: false,
          response: jsonResponse(
            409,
            { ok: false, error: "This proposal was already confirmed, cancelled, or superseded by another officer." },
            cors.headers,
          ),
        };
      }
      claimedAction = claimed as Record<string, unknown>;
      return { ok: true, row: claimedAction };
    };

    const revertClaimedAction = async (): Promise<void> => {
      if (!claimedAction) return;
      const { error: revertErr } = await supabaseAdmin
        .from("election_committee_actions")
        .update({
          status: "pending",
          confirmed_by: null,
          confirmed_at: null,
        })
        .eq("id", actionId)
        .eq("status", "executed")
        .eq("confirmed_by", callerProfile.id);

      if (revertErr) {
        // Fallback if another pending proposal raced in while reverting
        await supabaseAdmin
          .from("election_committee_actions")
          .update({
            status: "superseded",
            confirmed_by: null,
            confirmed_at: null,
          })
          .eq("id", actionId)
          .eq("status", "executed")
          .eq("confirmed_by", callerProfile.id);
      }
      claimedAction = null;
    };

    if (actionType === "open_registration") {
      if (electionStatus !== "draft") {
        return jsonResponse(409, { ok: false, error: "Election is no longer in draft status." }, cors.headers);
      }

      const [officersCountRes, racesRes, delegatesCountRes] = await Promise.all([
        supabaseAdmin
          .from("profiles")
          .select("id", { count: "exact", head: true })
          .or("role.eq.electoral_officer,and(role.eq.super_admin,can_manage_election_codes.eq.true)")
          .eq("is_active", true)
          .eq("must_change_password", false),
        supabaseAdmin
          .from("election_races")
          .select("id, position_title")
          .eq("election_id", electionId),
        supabaseAdmin
          .from("election_delegates")
          .select("id", { count: "exact", head: true })
          .eq("election_id", electionId),
      ]);

      if ((officersCountRes.count ?? 0) < 2) {
        return jsonResponse(
          409,
          { ok: false, error: "At least 2 active authorized Electoral Committee members are required." },
          cors.headers,
        );
      }

      const typedRaceList = (racesRes.data ?? []) as Array<Record<string, unknown>>;
      if (typedRaceList.length < 1) {
        return jsonResponse(409, { ok: false, error: "At least one position must be configured." }, cors.headers);
      }
      const { data: activeCands } = await supabaseAdmin
        .from("election_candidates")
        .select("race_id")
        .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
        .eq("is_active", true);
      const racesWithCand = new Set(
        ((activeCands ?? []) as Array<Record<string, unknown>>).map(
          (c: Record<string, unknown>) => c.race_id as string,
        ),
      );
      const emptyRace = typedRaceList.find(
        (r: Record<string, unknown>) => !racesWithCand.has(r.id as string),
      );
      if (emptyRace) {
        return jsonResponse(
          409,
          { ok: false, error: `Position "${emptyRace.position_title}" has no active candidates.` },
          cors.headers,
        );
      }

      if ((delegatesCountRes.count ?? 0) < 1) {
        return jsonResponse(
          409,
          { ok: false, error: "Add at least one eligible delegate before opening registration." },
          cors.headers,
        );
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { data: updatedElection, error: updErr } = await supabaseAdmin
        .from("elections")
        .update({ status: "registration_open" })
        .eq("id", electionId)
        .eq("status", "draft")
        .select("id")
        .maybeSingle();

      if (updErr || !updatedElection) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: "Could not transition election to registration_open." }, cors.headers);
      }
    } else if (actionType === "freeze_roll") {
      if (electionStatus !== "registration_open") {
        return jsonResponse(409, { ok: false, error: "Election is no longer in registration_open status." }, cors.headers);
      }

      const expectedHash =
        typeof payload.approved_delegate_ids_hash === "string" ? payload.approved_delegate_ids_hash : "";
      const { data: liveHash, error: hashErr } = await supabaseAdmin.rpc(
        "rpc_compute_approved_roll_hash",
        { p_election_id: electionId },
      );

      if (hashErr || typeof liveHash !== "string") {
        return jsonResponse(500, { ok: false, error: "Failed to verify live accredited voter roll hash." }, cors.headers);
      }

      if (!expectedHash || liveHash !== expectedHash) {
        return jsonResponse(
          409,
          {
            ok: false,
            error:
              "Accredited voter roll changed since this Freeze Roll proposal was created. Cancel this proposal and create a fresh Freeze Roll proposal to verify the updated roster.",
          },
          cors.headers,
        );
      }

      const { count: liveApprovedCount } = await supabaseAdmin
        .from("election_delegates")
        .select("id", { count: "exact", head: true })
        .eq("election_id", electionId)
        .eq("kyc_status", "approved");

      if ((liveApprovedCount ?? 0) < 1) {
        return jsonResponse(
          409,
          { ok: false, error: "Cannot freeze a voter roll with zero accredited delegates." },
          cors.headers,
        );
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { data: updatedElection, error: updErr } = await supabaseAdmin
        .from("elections")
        .update({
          status: "roll_frozen",
          roll_frozen_at: nowIso,
          approved_roll_hash: liveHash,
        })
        .eq("id", electionId)
        .eq("status", "registration_open")
        .select("id")
        .maybeSingle();

      if (updErr || !updatedElection) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: "Could not freeze voter roll due to concurrent state change." }, cors.headers);
      }
    } else if (actionType === "open_voting") {
      if (electionStatus !== "roll_frozen") {
        return jsonResponse(409, { ok: false, error: "Election is no longer in roll_frozen status." }, cors.headers);
      }

      let votingEndsAt: string | null = null;
      if (typeof payload.voting_ends_at === "string" && payload.voting_ends_at.trim().length > 0) {
        const parsedEnd = parseFutureIsoDate(payload.voting_ends_at);
        if (!parsedEnd.ok) {
          return jsonResponse(
            409,
            { ok: false, error: "The proposed voting end deadline has passed. Cancel and propose a new deadline." },
            cors.headers,
          );
        }
        votingEndsAt = parsedEnd.iso;
      }

      const { data: raceList, error: racesErr } = await supabaseAdmin
        .from("election_races")
        .select("id, position_title, display_order")
        .eq("election_id", electionId)
        .order("display_order", { ascending: true });

      const typedRaceList = (raceList ?? []) as Array<Record<string, unknown>>;
      if (racesErr || typedRaceList.length < 1) {
        return jsonResponse(409, { ok: false, error: "No election positions are configured." }, cors.headers);
      }

      const { data: activeCands, error: candsErr } = await supabaseAdmin
        .from("election_candidates")
        .select("id, race_id")
        .in("race_id", typedRaceList.map((r: Record<string, unknown>) => r.id as string))
        .eq("is_active", true);

      if (candsErr) {
        return jsonResponse(500, { ok: false, error: "Failed loading active candidates." }, cors.headers);
      }

      const countByRace = new Map<string, number>();
      for (const c of (activeCands ?? []) as Array<Record<string, unknown>>) {
        const rid = c.race_id as string;
        countByRace.set(rid, (countByRace.get(rid) ?? 0) + 1);
      }

      const roundRaceRows: Array<{
        election_id: string;
        round_number: number;
        race_id: string;
        ballot_mode: "unopposed" | "contested";
        eligible_candidate_ids: null;
        seats_to_fill: null;
      }> = [];

      for (const r of typedRaceList) {
        const activeCount = countByRace.get(r.id as string) ?? 0;
        if (activeCount < 1) {
          return jsonResponse(
            409,
            { ok: false, error: `Position "${r.position_title}" has no active candidates.` },
            cors.headers,
          );
        }
        roundRaceRows.push({
          election_id: electionId,
          round_number: currentRound,
          race_id: r.id as string,
          ballot_mode: activeCount === 1 ? "unopposed" : "contested",
          eligible_candidate_ids: null,
          seats_to_fill: null,
        });
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { error: rrErr } = await supabaseAdmin
        .from("election_round_races")
        .upsert(roundRaceRows, { onConflict: "election_id,round_number,race_id" });

      if (rrErr) {
        await revertClaimedAction();
        console.error("Failed populating election_round_races:", rrErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to initialize round ballot positions." }, cors.headers);
      }

      const { data: updatedElection, error: updErr } = await supabaseAdmin
        .from("elections")
        .update({
          status: "voting_open",
          voting_opens_at: nowIso,
          voting_ends_at: votingEndsAt,
        })
        .eq("id", electionId)
        .eq("status", "roll_frozen")
        .select("id")
        .maybeSingle();

      if (updErr || !updatedElection) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: "Could not open voting due to concurrent state change." }, cors.headers);
      }
    } else if (actionType === "extend_voting_window") {
      if (electionStatus !== "voting_open") {
        return jsonResponse(409, { ok: false, error: "Voting is no longer open." }, cors.headers);
      }

      const parsedEnd = parseFutureIsoDate(payload.voting_ends_at);
      if (!parsedEnd.ok) {
        return jsonResponse(
          409,
          { ok: false, error: "The proposed extended voting deadline is no longer in the future." },
          cors.headers,
        );
      }

      if (election.voting_ends_at) {
        const prevMs = new Date(election.voting_ends_at as string).getTime();
        const nextMs = new Date(parsedEnd.iso).getTime();
        if (!Number.isNaN(prevMs) && nextMs <= prevMs) {
          return jsonResponse(
            409,
            {
              ok: false,
              error:
                "The proposed voting end time is no longer later than the current closing deadline. Cancel and propose a later time.",
            },
            cors.headers,
          );
        }
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { data: updatedElection, error: updErr } = await supabaseAdmin
        .from("elections")
        .update({ voting_ends_at: parsedEnd.iso })
        .eq("id", electionId)
        .eq("status", "voting_open")
        .select("id")
        .maybeSingle();

      if (updErr || !updatedElection) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: "Could not extend voting window." }, cors.headers);
      }
    } else if (actionType === "close_voting") {
      if (electionStatus !== "voting_open") {
        return jsonResponse(409, { ok: false, error: "Voting is not currently open." }, cors.headers);
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { error: closeErr } = await supabaseAdmin.rpc("rpc_close_election_voting", {
        p_election_id: electionId,
      });

      if (closeErr) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: closeErr.message || "Failed to close voting." }, cors.headers);
      }
    } else if (actionType === "unseal_and_certify") {
      if (electionStatus !== "voting_closed") {
        return jsonResponse(409, { ok: false, error: "Voting must be closed before unsealing and certifying." }, cors.headers);
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { data: certData, error: certErr } = await supabaseAdmin.rpc(
        "rpc_unseal_and_certify_round",
        {
          p_election_id: electionId,
          p_officer_1: actionRow.proposed_by,
          p_officer_2: callerProfile.id,
        },
      );

      if (certErr || !certData || typeof certData !== "object") {
        await revertClaimedAction();
        console.error("Unseal & certify RPC error:", certErr?.message);
        return jsonResponse(
          409,
          { ok: false, error: certErr?.message || "Failed to unseal ballot box and certify results." },
          cors.headers,
        );
      }

      certification = certData as Record<string, unknown>;
    } else if (actionType === "publish_results") {
      if (electionStatus !== "certified") {
        return jsonResponse(409, { ok: false, error: "Election must be certified before publishing results." }, cors.headers);
      }

      const targetRound =
        payload.round_number !== undefined && Number.isInteger(Number(payload.round_number))
          ? Number(payload.round_number)
          : currentRound;

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { data: pubRow, error: pubErr } = await supabaseAdmin
        .from("election_round_summaries")
        .update({
          published_at: nowIso,
          published_by_1: actionRow.proposed_by,
          published_by_2: callerProfile.id,
        })
        .eq("election_id", electionId)
        .eq("round_number", targetRound)
        .is("published_at", null)
        .select("id")
        .maybeSingle();

      if (pubErr || !pubRow) {
        await revertClaimedAction();
        return jsonResponse(
          409,
          { ok: false, error: `Official results for Round ${targetRound} are already published or not certified.` },
          cors.headers,
        );
      }
      shouldSupersedeOthers = false;
    } else if (actionType === "open_runoff") {
      if (electionStatus !== "certified") {
        return jsonResponse(409, { ok: false, error: "A runoff can only be opened from certified status." }, cors.headers);
      }

      const rawRaceIds = Array.isArray(payload.runoff_race_ids)
        ? payload.runoff_race_ids
        : Array.isArray(payload.race_ids)
        ? payload.race_ids
        : [];
      const raceIds = Array.from(
        new Set(rawRaceIds.map((id) => (typeof id === "string" ? id.trim() : ""))),
      );

      if (raceIds.length === 0 || raceIds.some((id) => !UUID_REGEX.test(id))) {
        return jsonResponse(400, { ok: false, error: "Invalid runoff race IDs in proposal." }, cors.headers);
      }

      let votingEndsAt: string | null = null;
      if (typeof payload.voting_ends_at === "string" && payload.voting_ends_at.trim().length > 0) {
        const parsedEnd = parseFutureIsoDate(payload.voting_ends_at);
        if (!parsedEnd.ok) {
          return jsonResponse(
            409,
            { ok: false, error: "The proposed runoff voting deadline has passed. Cancel and propose again." },
            cors.headers,
          );
        }
        votingEndsAt = parsedEnd.iso;
      }

      const { data: tiedResults, error: tiedErr } = await supabaseAdmin
        .from("election_results")
        .select("race_id, seats_to_fill, winner_candidate_ids, tied_candidate_ids")
        .eq("election_id", electionId)
        .eq("round_number", currentRound)
        .eq("outcome", "tied");

      if (tiedErr) {
        return jsonResponse(500, { ok: false, error: "Failed verifying tied positions for runoff." }, cors.headers);
      }

      const tiedMap = new Map<
        string,
        { tiedCandidateIds: string[]; remainingSeats: number }
      >();
      for (const r of (tiedResults ?? []) as Array<Record<string, unknown>>) {
        const tiedIds = Array.isArray(r.tied_candidate_ids) ? (r.tied_candidate_ids as string[]) : [];
        const prevWinnersCount = Array.isArray(r.winner_candidate_ids)
          ? (r.winner_candidate_ids as string[]).length
          : 0;
        const prevSeats = Number(r.seats_to_fill ?? 1);
        const remainingSeats = Math.max(1, Math.min(10, prevSeats - prevWinnersCount));
        tiedMap.set(r.race_id as string, {
          tiedCandidateIds: tiedIds,
          remainingSeats,
        });
      }

      const nextRound = currentRound + 1;
      const runoffRows: Array<{
        election_id: string;
        round_number: number;
        race_id: string;
        ballot_mode: "unopposed" | "contested";
        eligible_candidate_ids: string[];
        seats_to_fill: number;
      }> = [];

      for (const rid of raceIds) {
        const tiedInfo = tiedMap.get(rid);
        if (!tiedInfo || tiedInfo.tiedCandidateIds.length < 1) {
          return jsonResponse(
            409,
            { ok: false, error: "One or more positions in this runoff proposal are not certified ties." },
            cors.headers,
          );
        }
        runoffRows.push({
          election_id: electionId,
          round_number: nextRound,
          race_id: rid,
          ballot_mode: tiedInfo.tiedCandidateIds.length === 1 ? "unopposed" : "contested",
          eligible_candidate_ids: tiedInfo.tiedCandidateIds,
          seats_to_fill: tiedInfo.remainingSeats,
        });
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const { error: rrErr } = await supabaseAdmin
        .from("election_round_races")
        .upsert(runoffRows, { onConflict: "election_id,round_number,race_id" });

      if (rrErr) {
        await revertClaimedAction();
        console.error("Failed populating runoff round races:", rrErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to configure runoff positions." }, cors.headers);
      }

      const { data: updatedElection, error: updErr } = await supabaseAdmin
        .from("elections")
        .update({
          current_round: nextRound,
          status: "voting_open",
          voting_opens_at: nowIso,
          voting_ends_at: votingEndsAt,
        })
        .eq("id", electionId)
        .eq("status", "certified")
        .eq("current_round", currentRound)
        .select("id")
        .maybeSingle();

      if (updErr || !updatedElection) {
        await revertClaimedAction();
        return jsonResponse(409, { ok: false, error: "Could not open runoff due to concurrent state change." }, cors.headers);
      }
    } else if (actionType === "purge_kyc") {
      if (electionStatus !== "certified") {
        return jsonResponse(409, { ok: false, error: "KYC photos can only be purged after certification." }, cors.headers);
      }
      if (election.kyc_purged_at) {
        return jsonResponse(409, { ok: false, error: "KYC photos have already been purged." }, cors.headers);
      }

      const claim = await claimPendingAction();
      if (!claim.ok) return claim.response;

      const [listedPaths, delegatePathsRes] = await Promise.all([
        listAllStorageFilePaths(supabaseAdmin, "election-kyc", electionId),
        supabaseAdmin
          .from("election_delegates")
          .select("id_document_path, selfie_path")
          .eq("election_id", electionId),
      ]);

      const pathSet = new Set<string>(listedPaths);
      for (const d of (delegatePathsRes.data ?? []) as Array<Record<string, unknown>>) {
        if (typeof d.id_document_path === "string" && d.id_document_path.startsWith(`${electionId}/`)) {
          pathSet.add(d.id_document_path);
        }
        if (typeof d.selfie_path === "string" && d.selfie_path.startsWith(`${electionId}/`)) {
          pathSet.add(d.selfie_path);
        }
      }

      const allPaths = Array.from(pathSet);
      let removedCount = 0;
      for (let i = 0; i < allPaths.length; i += 100) {
        const chunk = allPaths.slice(i, i + 100);
        const { data: removed, error: remErr } = await supabaseAdmin.storage
          .from("election-kyc")
          .remove(chunk);
        if (remErr) {
          await revertClaimedAction();
          console.error("Storage KYC purge chunk error:", remErr.message);
          return jsonResponse(
            500,
            { ok: false, error: "Failed removing one or more KYC files from private storage. Please retry." },
            cors.headers,
          );
        }
        removedCount += removed?.length ?? chunk.length;
      }

      const { error: clearDelErr } = await supabaseAdmin
        .from("election_delegates")
        .update({ id_document_path: null, selfie_path: null })
        .eq("election_id", electionId);

      if (clearDelErr) {
        await revertClaimedAction();
        console.error("Failed clearing delegate KYC paths:", clearDelErr.message);
        return jsonResponse(500, { ok: false, error: "KYC files removed, but delegate path cleanup failed." }, cors.headers);
      }

      const { data: markedElection, error: purgeMarkErr } = await supabaseAdmin
        .from("elections")
        .update({ kyc_purged_at: nowIso })
        .eq("id", electionId)
        .eq("status", "certified")
        .is("kyc_purged_at", null)
        .select("id")
        .maybeSingle();

      if (purgeMarkErr || !markedElection) {
        await revertClaimedAction();
        console.error("Failed marking kyc_purged_at:", purgeMarkErr?.message);
        return jsonResponse(
          409,
          { ok: false, error: "KYC purge was already recorded or election state changed concurrently." },
          cors.headers,
        );
      }

      purgedFilesCount = removedCount;
      shouldSupersedeOthers = false;
    }

    if (!claimedAction) {
      return jsonResponse(500, { ok: false, error: "Committee action could not be finalized." }, cors.headers);
    }

    if (shouldSupersedeOthers) {
      await supersedeOtherPendingActions(supabaseAdmin, electionId, actionId);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "committee_action_confirmed",
      targetId: actionId,
      details: {
        action_type: actionType,
        proposed_by: actionRow.proposed_by,
        confirmed_by: callerProfile.id,
        proposal_payload: payload,
        ...(certification ? { certification } : {}),
        ...(purgedFilesCount !== undefined ? { purged_files_count: purgedFilesCount } : {}),
      },
      ipAddress,
      userAgent,
    });

    const { data: freshElection } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .single();

    const enrichedAction = await enrichCommitteeAction(supabaseAdmin, claimedAction);

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          committeeAction: enrichedAction,
          election: normalizeElectionRecord((freshElection ?? election) as Record<string, unknown>),
          certification,
          ...(purgedFilesCount !== undefined ? { purgedFilesCount } : {}),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 7. CANCEL PENDING 2-OF-3 COMMITTEE ACTION
  // ==========================================================================
  if (action === "cancel_action") {
    const electionId = typeof body.electionId === "string" ? body.electionId.trim() : "";
    const actionId = typeof body.actionId === "string" ? body.actionId.trim() : "";
    const reason =
      typeof body.reason === "string" && body.reason.trim().length > 0
        ? body.reason.trim().slice(0, 500)
        : null;

    if (!UUID_REGEX.test(electionId) || !UUID_REGEX.test(actionId)) {
      return jsonResponse(400, { ok: false, error: "Invalid election or action ID." }, cors.headers);
    }

    const { data: actionRow, error: actErr } = await supabaseAdmin
      .from("election_committee_actions")
      .select("*")
      .eq("id", actionId)
      .eq("election_id", electionId)
      .maybeSingle();

    if (actErr || !actionRow) {
      return jsonResponse(404, { ok: false, error: "Committee proposal not found." }, cors.headers);
    }

    if (actionRow.status !== "pending") {
      return jsonResponse(
        409,
        { ok: false, error: `Only pending proposals can be cancelled (current status: ${actionRow.status}).` },
        cors.headers,
      );
    }

    const nowIso = new Date().toISOString();
    const updatedNotes = reason
      ? actionRow.notes
        ? `${actionRow.notes}\nCancelled: ${reason}`
        : `Cancelled: ${reason}`
      : actionRow.notes;

    const { data: cancelledRow, error: cancelErr } = await supabaseAdmin
      .from("election_committee_actions")
      .update({
        status: "cancelled",
        cancelled_by: callerProfile.id,
        cancelled_at: nowIso,
        notes: updatedNotes,
      })
      .eq("id", actionId)
      .eq("status", "pending")
      .select("*")
      .single();

    if (cancelErr || !cancelledRow) {
      return jsonResponse(409, { ok: false, error: "Unable to cancel proposal (it may have already been resolved)." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "committee_action_cancelled",
      targetId: actionId,
      details: {
        action_type: actionRow.action_type,
        proposed_by: actionRow.proposed_by,
        cancelled_by: callerProfile.id,
        reason,
      },
      ipAddress,
      userAgent,
    });

    const enriched = await enrichCommitteeAction(supabaseAdmin, cancelledRow as Record<string, unknown>);
    return jsonResponse(200, { ok: true, data: { committeeAction: enriched } }, cors.headers);
  }

  return jsonResponse(400, { ok: false, error: "Unsupported action." }, cors.headers);
});

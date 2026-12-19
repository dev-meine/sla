import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const MAX_BODY_BYTES = 262_144; // 256 KB (supports bulk delegate CSV import)
const WRITE_RATE_LIMIT_MAX = 60;
const WRITE_RATE_LIMIT_WINDOW_MS = 60_000;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const HTTP_URL_REGEX = /^https?:\/\//i;
const E164_REGEX = /^\+[1-9][0-9]{7,14}$/;
const SIERRA_LEONE_LOCAL_9_REGEX = /^0([1-9][0-9]{7})$/;
const SIERRA_LEONE_LOCAL_8_REGEX = /^([1-9][0-9]{7})$/;
const SIERRA_LEONE_INTL_REGEX = /^2320?([1-9][0-9]{7})$/;

const CROCKFORD_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const PBKDF2_ITERATIONS = 100_000;

const VALID_ORG_CATEGORIES = [
  "club",
  "school_corporate",
  "regional_association",
  "standing_committee",
] as const;

type OrganizationCategory = (typeof VALID_ORG_CATEGORIES)[number];

const ALLOWED_HEADERS =
  "authorization, x-client-info, apikey, content-type, cache-control, pragma, x-supabase-api-version";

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

// ============================================================================
// Phone Normalization (100% identical to src/lib/phone.ts)
// ============================================================================

function normalizePhoneE164(rawInput: unknown): string | null {
  if (typeof rawInput !== "string") {
    return null;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  let cleaned = trimmed.replace(/[\s\-().\u00A0]/g, "");

  if (!/^\+?[0-9]+$/.test(cleaned)) {
    return null;
  }

  if (cleaned.startsWith("00")) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  if (cleaned.startsWith("+")) {
    const digitsAfterPlus = cleaned.slice(1);
    const slMatch = SIERRA_LEONE_INTL_REGEX.exec(digitsAfterPlus);
    if (slMatch) {
      return `+232${slMatch[1]}`;
    }
    const candidate = `+${digitsAfterPlus}`;
    return E164_REGEX.test(candidate) ? candidate : null;
  }

  const slIntlMatch = SIERRA_LEONE_INTL_REGEX.exec(cleaned);
  if (slIntlMatch) {
    return `+232${slIntlMatch[1]}`;
  }

  const slLocal9Match = SIERRA_LEONE_LOCAL_9_REGEX.exec(cleaned);
  if (slLocal9Match) {
    return `+232${slLocal9Match[1]}`;
  }

  const slLocal8Match = SIERRA_LEONE_LOCAL_8_REGEX.exec(cleaned);
  if (slLocal8Match) {
    return `+232${slLocal8Match[1]}`;
  }

  if (/^[1-9][0-9]{9,14}$/.test(cleaned)) {
    const candidate = `+${cleaned}`;
    return E164_REGEX.test(candidate) ? candidate : null;
  }

  return null;
}

// ============================================================================
// Crypto Helpers (Access Code Generation + PBKDF2-SHA256 100,000 Iterations)
// ============================================================================

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function generateAccessCode(): { displayCode: string; normalizedCode: string } {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  let chars = "";
  for (let i = 0; i < 8; i += 1) {
    // 256 is an exact multiple of 32 (alphabet length), so modulo 32 is strictly unbiased
    chars += CROCKFORD_ALPHABET[bytes[i] & 31];
  }
  return {
    displayCode: `${chars.slice(0, 4)}-${chars.slice(4, 8)}`,
    normalizedCode: chars,
  };
}

async function hashSecretPbkdf2(secret: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "PBKDF2" },
    false,
    ["deriveBits"],
  );

  const derivedBuffer = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt,
      iterations: PBKDF2_ITERATIONS,
    },
    keyMaterial,
    256,
  );

  const hashBytes = new Uint8Array(derivedBuffer);
  return `pbkdf2$${PBKDF2_ITERATIONS}$${bytesToBase64(salt)}$${bytesToBase64(hashBytes)}`;
}

// ============================================================================
// Sanitization & Mapping Helpers
// ============================================================================

interface RawDelegateRow {
  id: string;
  election_id: string;
  organization_name: string;
  organization_category: OrganizationCategory;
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

const DELEGATE_INTERNAL_SELECT =
  "id, election_id, organization_name, organization_category, full_name, phone_e164, access_code_hash, access_code_purpose, access_code_issued_at, access_code_used_at, pin_hash, kyc_status, kyc_submission_version, id_document_path, selfie_path, rejection_reason, failed_login_attempts, locked_until, is_permanently_locked, created_at, updated_at";

function mapSanitizedDelegate(
  row: RawDelegateRow,
  approvals: RawApprovalRow[],
  profileMap: Map<string, ProfileLookupItem>,
  votedSet: Set<string>,
) {
  const activeApprovals = row.kyc_submission_version > 0
    ? approvals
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
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function sanitizeOtherAppointments(raw: unknown): Array<{ order: number; title: string; note?: string | null }> | null {
  if (raw === undefined) {
    return null;
  }
  if (!Array.isArray(raw)) {
    return null;
  }
  const cleaned: Array<{ order: number; title: string; note?: string | null }> = [];
  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return null;
    }
    const obj = item as Record<string, unknown>;
    const title = typeof obj.title === "string" ? obj.title.trim() : "";
    if (title.length < 2 || title.length > 200) {
      return null;
    }
    const order =
      typeof obj.order === "number" && Number.isInteger(obj.order) && obj.order >= 1
        ? obj.order
        : i + 1;
    const note =
      typeof obj.note === "string" && obj.note.trim().length > 0
        ? obj.note.trim().slice(0, 500)
        : null;
    cleaned.push({ order, title, note });
  }
  return cleaned;
}

function normalizeElectionRecord(row: Record<string, unknown>): Record<string, unknown> {
  return {
    ...row,
    other_appointments: Array.isArray(row.other_appointments) ? row.other_appointments : [],
  };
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
    console.error("Missing required Supabase environment variables in election-admin.");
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
    return jsonResponse(403, { ok: false, error: "Your staff account has been suspended." }, cors.headers);
  }

  if (callerProfile.must_change_password) {
    return jsonResponse(
      403,
      { ok: false, error: "You must rotate your temporary password before accessing Elections." },
      cors.headers,
    );
  }

  if (callerProfile.role !== "super_admin" && callerProfile.role !== "electoral_officer") {
    return jsonResponse(
      403,
      { ok: false, error: "Forbidden: Only Super Administrators and Electoral Officers may access Elections." },
      cors.headers,
    );
  }

  const { ipAddress, userAgent } = getRequestMetadata(req);
  const canManageCodes = Boolean(
    callerProfile.role === "super_admin" && callerProfile.can_manage_election_codes === true,
  );

  // ==========================================================================
  // 1. GET WORKSPACE (super_admin & electoral_officer)
  // ==========================================================================
  if (action === "get_workspace") {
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
      console.error("Failed to list elections:", electionsRes.error.message);
      return jsonResponse(500, { ok: false, error: "Failed to load elections." }, cors.headers);
    }

    const elections = ((electionsRes.data ?? []) as Array<Record<string, unknown>>).map(
      (e: Record<string, unknown>) => normalizeElectionRecord(e),
    );
    const committeeOfficers = officersRes.data ?? [];

    let activeElection = elections[0] ?? null;
    if (requestedElectionId) {
      const matched = elections.find((e: Record<string, unknown>) => e.id === requestedElectionId) ?? null;
      if (!matched) {
        return jsonResponse(404, { ok: false, error: "Requested election not found." }, cors.headers);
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
            committeeOfficers,
            committeeActions: [],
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
            canManageElectionCodes: canManageCodes,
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
      console.error("Workspace load query failure:", {
        races: racesRes.error?.message,
        roundRaces: roundRacesRes.error?.message,
        delegates: delegatesRes.error?.message,
        actions: actionsRes.error?.message,
        summaries: summariesRes.error?.message,
        results: resultsRes.error?.message,
        turnout: turnoutRes.error?.message,
      });
      return jsonResponse(500, { ok: false, error: "Failed to load election workspace data." }, cors.headers);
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
      console.error("Failed loading candidates or approvals:", {
        candidates: candidatesRes.error?.message,
        approvals: approvalsRes.error?.message,
      });
      return jsonResponse(500, { ok: false, error: "Failed to load election details." }, cors.headers);
    }

    const candidateRows = (candidatesRes.data ?? []) as Array<Record<string, unknown>>;
    const approvalRows = (approvalsRes.data ?? []) as RawApprovalRow[];
    const actionRows = (actionsRes.data ?? []) as Array<Record<string, unknown>>;
    const summaryRows = (summariesRes.data ?? []) as Array<Record<string, unknown>>;

    // Collect all referenced officer/staff IDs to resolve names/emails in one batch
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
    for (const o of committeeOfficers) {
      profileMap.set(o.id as string, {
        id: o.id as string,
        email: o.email as string,
        full_name: (o.full_name as string | null) ?? null,
      });
    }
    const missingActorIds = Array.from(actorIdSet).filter((id) => !profileMap.has(id));
    if (missingActorIds.length > 0) {
      const { data: extraProfiles } = await supabaseAdmin
        .from("profiles")
        .select("id, email, full_name")
        .in("id", missingActorIds);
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

    const delegates = rawDelegates.map((d) => mapSanitizedDelegate(d, approvalRows, profileMap, votedSet));

    const committeeActions = actionRows.map((act: Record<string, unknown>) => {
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
          committeeOfficers,
          committeeActions,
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
          canManageElectionCodes: canManageCodes,
          serverTime: new Date().toISOString(),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // ALL MUTATING ACTIONS BELOW STRICTLY REQUIRE super_admin
  // ==========================================================================
  if (callerProfile.role !== "super_admin") {
    return jsonResponse(
      403,
      { ok: false, error: "Forbidden: Only Super Administrators may perform election setup actions." },
      cors.headers,
    );
  }

  // Sliding-window write rate limit for administrative mutations
  const windowStartIso = new Date(Date.now() - WRITE_RATE_LIMIT_WINDOW_MS).toISOString();
  const { count: recentWritesCount, error: rateErr } = await supabaseAdmin
    .from("election_audit_logs")
    .select("id", { count: "exact", head: true })
    .eq("actor_id", callerUser.id)
    .gte("created_at", windowStartIso);

  if (rateErr) {
    console.error("Admin write rate limit check failed:", rateErr.message);
    return jsonResponse(500, { ok: false, error: "Unable to verify request rate limit." }, cors.headers);
  }
  if ((recentWritesCount ?? 0) >= WRITE_RATE_LIMIT_MAX) {
    return jsonResponse(
      429,
      { ok: false, error: "Too many administrative requests. Please wait a minute and try again." },
      cors.headers,
    );
  }

  const fetchElectionOrFail = async (electionIdRaw: unknown) => {
    const electionId = typeof electionIdRaw === "string" ? electionIdRaw.trim() : "";
    if (!UUID_REGEX.test(electionId)) {
      return { errorResponse: jsonResponse(400, { ok: false, error: "Invalid election ID." }, cors.headers) };
    }
    const { data, error } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("id", electionId)
      .maybeSingle();

    if (error) {
      console.error("Election lookup error:", error.message);
      return { errorResponse: jsonResponse(500, { ok: false, error: "Failed to load election." }, cors.headers) };
    }
    if (!data) {
      return { errorResponse: jsonResponse(404, { ok: false, error: "Election not found." }, cors.headers) };
    }
    return { election: data as Record<string, unknown> };
  };

  // ==========================================================================
  // 2. CREATE ELECTION
  // ==========================================================================
  if (action === "create_election") {
    const slug = typeof body.slug === "string" ? body.slug.trim().toLowerCase() : "";
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const description =
      typeof body.description === "string" && body.description.trim().length > 0
        ? body.description.trim().slice(0, 2000)
        : null;
    const quorumPercentage =
      body.quorumPercentage === undefined ? 50 : Number(body.quorumPercentage);

    if (slug.length < 3 || slug.length > 100 || !SLUG_REGEX.test(slug)) {
      return jsonResponse(
        400,
        { ok: false, error: "Slug must be 3–100 lowercase letters, numbers, and hyphens only." },
        cors.headers,
      );
    }
    if (title.length < 3 || title.length > 200) {
      return jsonResponse(400, { ok: false, error: "Title must be between 3 and 200 characters." }, cors.headers);
    }
    if (!Number.isInteger(quorumPercentage) || quorumPercentage < 1 || quorumPercentage > 100) {
      return jsonResponse(
        400,
        { ok: false, error: "Quorum percentage must be a whole number between 1 and 100." },
        cors.headers,
      );
    }

    let otherAppointments: Array<{ order: number; title: string; note?: string | null }> = [];
    if (body.otherAppointments !== undefined) {
      const sanitized = sanitizeOtherAppointments(body.otherAppointments);
      if (!sanitized) {
        return jsonResponse(400, { ok: false, error: "Invalid otherAppointments format." }, cors.headers);
      }
      otherAppointments = sanitized;
    }

    const { data: created, error: createError } = await supabaseAdmin
      .from("elections")
      .insert({
        slug,
        title,
        description,
        status: "draft",
        current_round: 1,
        quorum_percentage: quorumPercentage,
        other_appointments: otherAppointments,
        created_by: callerUser.id,
      })
      .select("*")
      .single();

    if (createError) {
      if (createError.code === "23505") {
        return jsonResponse(409, { ok: false, error: "An election with this slug already exists." }, cors.headers);
      }
      console.error("Failed to create election:", createError.message);
      return jsonResponse(500, { ok: false, error: "Failed to create election." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: created.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "election_created",
      targetId: created.id as string,
      details: { slug, title, quorum_percentage: quorumPercentage },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      201,
      { ok: true, data: { election: normalizeElectionRecord(created as Record<string, unknown>) } },
      cors.headers,
    );
  }

  // ==========================================================================
  // 3. UPDATE ELECTION (draft only)
  // ==========================================================================
  if (action === "update_election") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Election configuration can only be edited while in draft status." },
        cors.headers,
      );
    }

    const updates: Record<string, unknown> = {};

    if (body.title !== undefined) {
      const title = typeof body.title === "string" ? body.title.trim() : "";
      if (title.length < 3 || title.length > 200) {
        return jsonResponse(400, { ok: false, error: "Title must be between 3 and 200 characters." }, cors.headers);
      }
      updates.title = title;
    }

    if (body.description !== undefined) {
      updates.description =
        typeof body.description === "string" && body.description.trim().length > 0
          ? body.description.trim().slice(0, 2000)
          : null;
    }

    if (body.quorumPercentage !== undefined) {
      const q = Number(body.quorumPercentage);
      if (!Number.isInteger(q) || q < 1 || q > 100) {
        return jsonResponse(
          400,
          { ok: false, error: "Quorum percentage must be a whole number between 1 and 100." },
          cors.headers,
        );
      }
      updates.quorum_percentage = q;
    }

    if (body.otherAppointments !== undefined) {
      const sanitized = sanitizeOtherAppointments(body.otherAppointments);
      if (!sanitized) {
        return jsonResponse(400, { ok: false, error: "Invalid otherAppointments format." }, cors.headers);
      }
      updates.other_appointments = sanitized;
    }

    if (Object.keys(updates).length === 0) {
      return jsonResponse(400, { ok: false, error: "No editable fields provided." }, cors.headers);
    }

    const { data: updated, error: updateError } = await supabaseAdmin
      .from("elections")
      .update(updates)
      .eq("id", election.id as string)
      .select("*")
      .single();

    if (updateError) {
      console.error("Failed to update election:", updateError.message);
      return jsonResponse(500, { ok: false, error: "Failed to update election." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "election_updated",
      targetId: election.id as string,
      details: { updated_fields: Object.keys(updates) },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      { ok: true, data: { election: normalizeElectionRecord(updated as Record<string, unknown>) } },
      cors.headers,
    );
  }

  // ==========================================================================
  // 4. UPSERT RACE (draft only)
  // ==========================================================================
  if (action === "upsert_race") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Positions can only be added or modified while the election is in draft status." },
        cors.headers,
      );
    }

    const raceId = typeof body.raceId === "string" && body.raceId.trim().length > 0 ? body.raceId.trim() : null;
    if (raceId && !UUID_REGEX.test(raceId)) {
      return jsonResponse(400, { ok: false, error: "Invalid race ID." }, cors.headers);
    }

    const positionTitle = typeof body.positionTitle === "string" ? body.positionTitle.trim() : "";
    if (positionTitle.length < 2 || positionTitle.length > 160) {
      return jsonResponse(
        400,
        { ok: false, error: "Position title must be between 2 and 160 characters." },
        cors.headers,
      );
    }

    const displayOrder = Number(body.displayOrder);
    if (!Number.isInteger(displayOrder) || displayOrder < 1 || displayOrder > 999) {
      return jsonResponse(400, { ok: false, error: "Display order must be a positive integer." }, cors.headers);
    }

    const seatsToFill = body.seatsToFill === undefined ? 1 : Number(body.seatsToFill);
    if (!Number.isInteger(seatsToFill) || seatsToFill < 1 || seatsToFill > 10) {
      return jsonResponse(
        400,
        { ok: false, error: "Seats to fill must be a whole number between 1 and 10." },
        cors.headers,
      );
    }

    const allowAbstain = typeof body.allowAbstain === "boolean" ? body.allowAbstain : true;
    const description =
      typeof body.description === "string" && body.description.trim().length > 0
        ? body.description.trim().slice(0, 1000)
        : null;

    if (raceId) {
      const { data: existingRace, error: existErr } = await supabaseAdmin
        .from("election_races")
        .select("id")
        .eq("id", raceId)
        .eq("election_id", election.id as string)
        .maybeSingle();

      if (existErr || !existingRace) {
        return jsonResponse(404, { ok: false, error: "Position not found in this election." }, cors.headers);
      }

      const { data: updatedRace, error: updateErr } = await supabaseAdmin
        .from("election_races")
        .update({
          position_title: positionTitle,
          display_order: displayOrder,
          seats_to_fill: seatsToFill,
          allow_abstain: allowAbstain,
          description,
        })
        .eq("id", raceId)
        .select("*")
        .single();

      if (updateErr) {
        if (updateErr.code === "23505") {
          return jsonResponse(
            409,
            { ok: false, error: "Another position already uses this display order." },
            cors.headers,
          );
        }
        console.error("Failed to update race:", updateErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to update position." }, cors.headers);
      }

      await writeElectionAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        actorId: callerUser.id,
        actorEmail: callerProfile.email,
        actorRole: callerProfile.role,
        action: "race_updated",
        targetId: raceId,
        details: { position_title: positionTitle, display_order: displayOrder, seats_to_fill: seatsToFill },
        ipAddress,
        userAgent,
      });

      return jsonResponse(200, { ok: true, data: { race: updatedRace } }, cors.headers);
    }

    const { data: insertedRace, error: insertErr } = await supabaseAdmin
      .from("election_races")
      .insert({
        election_id: election.id as string,
        position_title: positionTitle,
        display_order: displayOrder,
        seats_to_fill: seatsToFill,
        allow_abstain: allowAbstain,
        description,
      })
      .select("*")
      .single();

    if (insertErr) {
      if (insertErr.code === "23505") {
        return jsonResponse(
          409,
          { ok: false, error: "Another position already uses this display order." },
          cors.headers,
        );
      }
      console.error("Failed to insert race:", insertErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to create position." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "race_created",
      targetId: insertedRace.id as string,
      details: { position_title: positionTitle, display_order: displayOrder, seats_to_fill: seatsToFill },
      ipAddress,
      userAgent,
    });

    return jsonResponse(201, { ok: true, data: { race: insertedRace } }, cors.headers);
  }

  // ==========================================================================
  // 5. DELETE RACE (draft only)
  // ==========================================================================
  if (action === "delete_race") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Positions can only be deleted while the election is in draft status." },
        cors.headers,
      );
    }

    const raceId = typeof body.raceId === "string" ? body.raceId.trim() : "";
    if (!UUID_REGEX.test(raceId)) {
      return jsonResponse(400, { ok: false, error: "Invalid race ID." }, cors.headers);
    }

    const { data: existingRace, error: findErr } = await supabaseAdmin
      .from("election_races")
      .select("id, position_title")
      .eq("id", raceId)
      .eq("election_id", election.id as string)
      .maybeSingle();

    if (findErr || !existingRace) {
      return jsonResponse(404, { ok: false, error: "Position not found in this election." }, cors.headers);
    }

    const { error: deleteErr } = await supabaseAdmin
      .from("election_races")
      .delete()
      .eq("id", raceId);

    if (deleteErr) {
      console.error("Failed to delete race:", deleteErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to delete position." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "race_deleted",
      targetId: raceId,
      details: { position_title: existingRace.position_title },
      ipAddress,
      userAgent,
    });

    return jsonResponse(200, { ok: true, data: { deleted: true } }, cors.headers);
  }

  // ==========================================================================
  // 6. REORDER RACES (draft only, two-phase unique-safe update)
  // ==========================================================================
  if (action === "reorder_races") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Positions can only be reordered while the election is in draft status." },
        cors.headers,
      );
    }

    if (!Array.isArray(body.orderedRaceIds) || body.orderedRaceIds.length === 0) {
      return jsonResponse(400, { ok: false, error: "orderedRaceIds must be a non-empty array." }, cors.headers);
    }

    const orderedIds = body.orderedRaceIds.map((id) => (typeof id === "string" ? id.trim() : ""));
    if (orderedIds.some((id) => !UUID_REGEX.test(id))) {
      return jsonResponse(400, { ok: false, error: "orderedRaceIds contains an invalid UUID." }, cors.headers);
    }

    const uniqueIds = new Set(orderedIds);
    if (uniqueIds.size !== orderedIds.length) {
      return jsonResponse(400, { ok: false, error: "orderedRaceIds contains duplicate IDs." }, cors.headers);
    }

    const { data: currentRaces, error: fetchRacesErr } = await supabaseAdmin
      .from("election_races")
      .select("id")
      .eq("election_id", election.id as string);

    if (fetchRacesErr) {
      console.error("Failed loading races for reorder:", fetchRacesErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to load election positions." }, cors.headers);
    }

    const existingIds = new Set(
      ((currentRaces ?? []) as Array<Record<string, unknown>>).map(
        (r: Record<string, unknown>) => r.id as string,
      ),
    );
    if (existingIds.size !== orderedIds.length || orderedIds.some((id) => !existingIds.has(id))) {
      return jsonResponse(
        400,
        { ok: false, error: "orderedRaceIds must include every position in this election exactly once." },
        cors.headers,
      );
    }

    // Phase 1: shift to temporary disjoint display orders (>= 10001) to satisfy UNIQUE(election_id, display_order)
    for (let i = 0; i < orderedIds.length; i += 1) {
      const { error: shiftErr } = await supabaseAdmin
        .from("election_races")
        .update({ display_order: 10_001 + i })
        .eq("id", orderedIds[i])
        .eq("election_id", election.id as string);

      if (shiftErr) {
        console.error("Reorder phase 1 failed:", shiftErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to reorder positions." }, cors.headers);
      }
    }

    // Phase 2: assign final 1..N display orders
    for (let i = 0; i < orderedIds.length; i += 1) {
      const { error: finalErr } = await supabaseAdmin
        .from("election_races")
        .update({ display_order: i + 1 })
        .eq("id", orderedIds[i])
        .eq("election_id", election.id as string);

      if (finalErr) {
        console.error("Reorder phase 2 failed:", finalErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to finalize position order." }, cors.headers);
      }
    }

    const { data: reorderedRaces, error: reloadErr } = await supabaseAdmin
      .from("election_races")
      .select("*")
      .eq("election_id", election.id as string)
      .order("display_order", { ascending: true });

    if (reloadErr) {
      console.error("Failed reloading reordered races:", reloadErr.message);
      return jsonResponse(500, { ok: false, error: "Positions reordered, but reload failed." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "races_reordered",
      details: { ordered_race_ids: orderedIds },
      ipAddress,
      userAgent,
    });

    return jsonResponse(200, { ok: true, data: { races: reorderedRaces ?? [] } }, cors.headers);
  }

  // ==========================================================================
  // 7. UPSERT CANDIDATE (draft only)
  // ==========================================================================
  if (action === "upsert_candidate") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Candidates can only be edited while the election is in draft status." },
        cors.headers,
      );
    }

    const raceId = typeof body.raceId === "string" ? body.raceId.trim() : "";
    if (!UUID_REGEX.test(raceId)) {
      return jsonResponse(400, { ok: false, error: "Invalid race ID." }, cors.headers);
    }

    const { data: raceRow, error: raceErr } = await supabaseAdmin
      .from("election_races")
      .select("id, position_title")
      .eq("id", raceId)
      .eq("election_id", election.id as string)
      .maybeSingle();

    if (raceErr || !raceRow) {
      return jsonResponse(404, { ok: false, error: "Target position not found in this election." }, cors.headers);
    }

    const candidateId =
      typeof body.candidateId === "string" && body.candidateId.trim().length > 0
        ? body.candidateId.trim()
        : null;
    if (candidateId && !UUID_REGEX.test(candidateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid candidate ID." }, cors.headers);
    }

    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
    if (fullName.length < 2 || fullName.length > 160) {
      return jsonResponse(
        400,
        { ok: false, error: "Candidate full name must be between 2 and 160 characters." },
        cors.headers,
      );
    }

    const nominatedBy =
      typeof body.nominatedBy === "string" && body.nominatedBy.trim().length > 0
        ? body.nominatedBy.trim().slice(0, 200)
        : null;
    const secondedBy =
      typeof body.secondedBy === "string" && body.secondedBy.trim().length > 0
        ? body.secondedBy.trim().slice(0, 200)
        : null;
    const bio =
      typeof body.bio === "string" && body.bio.trim().length > 0
        ? body.bio.trim().slice(0, 2000)
        : null;

    let photoUrl: string | null = null;
    if (typeof body.photoUrl === "string" && body.photoUrl.trim().length > 0) {
      const cleanedUrl = body.photoUrl.trim();
      if (!HTTP_URL_REGEX.test(cleanedUrl) || cleanedUrl.length > 1000) {
        return jsonResponse(
          400,
          { ok: false, error: "Candidate photo URL must be a valid http(s) URL." },
          cors.headers,
        );
      }
      photoUrl = cleanedUrl;
    }

    const isActive = typeof body.isActive === "boolean" ? body.isActive : true;

    let displayOrder: number;
    if (body.displayOrder !== undefined && body.displayOrder !== null) {
      displayOrder = Number(body.displayOrder);
      if (!Number.isInteger(displayOrder) || displayOrder < 1 || displayOrder > 999) {
        return jsonResponse(400, { ok: false, error: "Candidate display order must be a positive integer." }, cors.headers);
      }
    } else if (candidateId) {
      const { data: existingCand } = await supabaseAdmin
        .from("election_candidates")
        .select("display_order")
        .eq("id", candidateId)
        .eq("race_id", raceId)
        .maybeSingle();
      displayOrder = (existingCand?.display_order as number | undefined) ?? 1;
    } else {
      const { data: maxOrderRow } = await supabaseAdmin
        .from("election_candidates")
        .select("display_order")
        .eq("race_id", raceId)
        .order("display_order", { ascending: false })
        .limit(1)
        .maybeSingle();
      displayOrder = ((maxOrderRow?.display_order as number | undefined) ?? 0) + 1;
    }

    if (candidateId) {
      const { data: existingCand, error: existErr } = await supabaseAdmin
        .from("election_candidates")
        .select("id")
        .eq("id", candidateId)
        .eq("race_id", raceId)
        .maybeSingle();

      if (existErr || !existingCand) {
        return jsonResponse(404, { ok: false, error: "Candidate not found for this position." }, cors.headers);
      }

      const { data: updatedCand, error: updateErr } = await supabaseAdmin
        .from("election_candidates")
        .update({
          full_name: fullName,
          nominated_by: nominatedBy,
          seconded_by: secondedBy,
          photo_url: photoUrl,
          bio,
          display_order: displayOrder,
          is_active: isActive,
        })
        .eq("id", candidateId)
        .select("*")
        .single();

      if (updateErr) {
        console.error("Failed to update candidate:", updateErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to update candidate." }, cors.headers);
      }

      await writeElectionAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        actorId: callerUser.id,
        actorEmail: callerProfile.email,
        actorRole: callerProfile.role,
        action: "candidate_updated",
        targetId: candidateId,
        details: { race_id: raceId, position_title: raceRow.position_title, full_name: fullName, is_active: isActive },
        ipAddress,
        userAgent,
      });

      return jsonResponse(200, { ok: true, data: { candidate: updatedCand } }, cors.headers);
    }

    const { data: insertedCand, error: insertErr } = await supabaseAdmin
      .from("election_candidates")
      .insert({
        race_id: raceId,
        full_name: fullName,
        nominated_by: nominatedBy,
        seconded_by: secondedBy,
        photo_url: photoUrl,
        bio,
        display_order: displayOrder,
        is_active: isActive,
      })
      .select("*")
      .single();

    if (insertErr) {
      console.error("Failed to create candidate:", insertErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to add candidate." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "candidate_created",
      targetId: insertedCand.id as string,
      details: { race_id: raceId, position_title: raceRow.position_title, full_name: fullName },
      ipAddress,
      userAgent,
    });

    return jsonResponse(201, { ok: true, data: { candidate: insertedCand } }, cors.headers);
  }

  // ==========================================================================
  // 8. DELETE CANDIDATE (draft only)
  // ==========================================================================
  if (action === "delete_candidate") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft") {
      return jsonResponse(
        409,
        { ok: false, error: "Candidates can only be removed while the election is in draft status." },
        cors.headers,
      );
    }

    const candidateId = typeof body.candidateId === "string" ? body.candidateId.trim() : "";
    if (!UUID_REGEX.test(candidateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid candidate ID." }, cors.headers);
    }

    const { data: candRow, error: candErr } = await supabaseAdmin
      .from("election_candidates")
      .select("id, full_name, race_id")
      .eq("id", candidateId)
      .maybeSingle();

    if (candErr || !candRow) {
      return jsonResponse(404, { ok: false, error: "Candidate not found." }, cors.headers);
    }

    const { data: raceRow } = await supabaseAdmin
      .from("election_races")
      .select("id")
      .eq("id", candRow.race_id as string)
      .eq("election_id", election.id as string)
      .maybeSingle();

    if (!raceRow) {
      return jsonResponse(404, { ok: false, error: "Candidate does not belong to this election." }, cors.headers);
    }

    const { error: deleteErr } = await supabaseAdmin
      .from("election_candidates")
      .delete()
      .eq("id", candidateId);

    if (deleteErr) {
      console.error("Failed to delete candidate:", deleteErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to delete candidate." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "candidate_deleted",
      targetId: candidateId,
      details: { race_id: candRow.race_id, full_name: candRow.full_name },
      ipAddress,
      userAgent,
    });

    return jsonResponse(200, { ok: true, data: { deleted: true } }, cors.headers);
  }

  // ==========================================================================
  // 9. UPSERT DELEGATE (draft or registration_open; existing only if not_started & code unused)
  // ==========================================================================
  if (action === "upsert_delegate") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft" && election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "The delegate voter roll is permanently locked once frozen." },
        cors.headers,
      );
    }

    const delegateId =
      typeof body.delegateId === "string" && body.delegateId.trim().length > 0
        ? body.delegateId.trim()
        : null;
    if (delegateId && !UUID_REGEX.test(delegateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid delegate ID." }, cors.headers);
    }

    const organizationName = typeof body.organizationName === "string" ? body.organizationName.trim() : "";
    const organizationCategory = typeof body.organizationCategory === "string" ? body.organizationCategory.trim() : "";
    const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";

    if (organizationName.length < 2 || organizationName.length > 180) {
      return jsonResponse(
        400,
        { ok: false, error: "Organization name must be between 2 and 180 characters." },
        cors.headers,
      );
    }
    if (!VALID_ORG_CATEGORIES.includes(organizationCategory as OrganizationCategory)) {
      return jsonResponse(400, { ok: false, error: "Invalid organization category." }, cors.headers);
    }
    if (fullName.length < 2 || fullName.length > 160) {
      return jsonResponse(
        400,
        { ok: false, error: "Delegate full name must be between 2 and 160 characters." },
        cors.headers,
      );
    }

    let phoneE164: string | null = null;
    if (body.phone !== undefined && body.phone !== null && String(body.phone).trim().length > 0) {
      phoneE164 = normalizePhoneE164(String(body.phone));
      if (!phoneE164) {
        return jsonResponse(
          400,
          {
            ok: false,
            error: "Invalid phone number. Enter a Sierra Leone number (e.g. 076 100 246) or full international E.164 format.",
          },
          cors.headers,
        );
      }
    }

    if (delegateId) {
      const { data: existingDel, error: existErr } = await supabaseAdmin
        .from("election_delegates")
        .select(DELEGATE_INTERNAL_SELECT)
        .eq("id", delegateId)
        .eq("election_id", election.id as string)
        .maybeSingle();

      if (existErr || !existingDel) {
        return jsonResponse(404, { ok: false, error: "Delegate not found in this election." }, cors.headers);
      }

      if (existingDel.kyc_status !== "not_started" || existingDel.access_code_used_at !== null) {
        return jsonResponse(
          409,
          {
            ok: false,
            error:
              "This delegate has already started onboarding or submitted KYC and can no longer be edited on the roster.",
          },
          cors.headers,
        );
      }

      if (existingDel.access_code_hash && !phoneE164) {
        return jsonResponse(
          400,
          { ok: false, error: "Cannot clear the phone number of a delegate who already has an active access code." },
          cors.headers,
        );
      }

      const { data: updatedDel, error: updateErr } = await supabaseAdmin
        .from("election_delegates")
        .update({
          organization_name: organizationName,
          organization_category: organizationCategory,
          full_name: fullName,
          phone_e164: phoneE164,
        })
        .eq("id", delegateId)
        .select(DELEGATE_INTERNAL_SELECT)
        .single();

      if (updateErr) {
        if (updateErr.code === "23505") {
          const msg = updateErr.message.toLowerCase();
          return jsonResponse(
            409,
            {
              ok: false,
              error: msg.includes("phone")
                ? "Another delegate in this election is already registered with that phone number."
                : "An organization with this name is already on the delegate roster.",
            },
            cors.headers,
          );
        }
        console.error("Failed to update delegate:", updateErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to update delegate." }, cors.headers);
      }

      await writeElectionAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        actorId: callerUser.id,
        actorEmail: callerProfile.email,
        actorRole: callerProfile.role,
        action: "delegate_updated",
        targetId: delegateId,
        details: {
          organization_name: organizationName,
          organization_category: organizationCategory,
          full_name: fullName,
          has_phone: Boolean(phoneE164),
        },
        ipAddress,
        userAgent,
      });

      const sanitized = mapSanitizedDelegate(
        updatedDel as RawDelegateRow,
        [],
        new Map(),
        new Set(),
      );
      return jsonResponse(200, { ok: true, data: { delegate: sanitized } }, cors.headers);
    }

    const { data: insertedDel, error: insertErr } = await supabaseAdmin
      .from("election_delegates")
      .insert({
        election_id: election.id as string,
        organization_name: organizationName,
        organization_category: organizationCategory,
        full_name: fullName,
        phone_e164: phoneE164,
      })
      .select(DELEGATE_INTERNAL_SELECT)
      .single();

    if (insertErr) {
      if (insertErr.code === "23505") {
        const msg = insertErr.message.toLowerCase();
        return jsonResponse(
          409,
          {
            ok: false,
            error: msg.includes("phone")
              ? "Another delegate in this election is already registered with that phone number."
              : "An organization with this name is already on the delegate roster.",
          },
          cors.headers,
        );
      }
      console.error("Failed to create delegate:", insertErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to add delegate." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "delegate_created",
      targetId: insertedDel.id as string,
      details: {
        organization_name: organizationName,
        organization_category: organizationCategory,
        full_name: fullName,
        has_phone: Boolean(phoneE164),
      },
      ipAddress,
      userAgent,
    });

    const sanitized = mapSanitizedDelegate(
      insertedDel as RawDelegateRow,
      [],
      new Map(),
      new Set(),
    );
    return jsonResponse(201, { ok: true, data: { delegate: sanitized } }, cors.headers);
  }

  // ==========================================================================
  // 10. BULK IMPORT DELEGATES (draft or registration_open)
  // ==========================================================================
  if (action === "bulk_import_delegates") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft" && election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "Delegates cannot be imported after the voter roll is frozen." },
        cors.headers,
      );
    }

    if (!Array.isArray(body.delegates) || body.delegates.length === 0) {
      return jsonResponse(400, { ok: false, error: "Provide at least one delegate row to import." }, cors.headers);
    }
    if (body.delegates.length > 200) {
      return jsonResponse(400, { ok: false, error: "Bulk import supports at most 200 rows at once." }, cors.headers);
    }

    const { data: existingRows, error: existingErr } = await supabaseAdmin
      .from("election_delegates")
      .select("organization_name, phone_e164")
      .eq("election_id", election.id as string);

    if (existingErr) {
      console.error("Failed loading existing delegates for bulk import:", existingErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to prepare delegate import." }, cors.headers);
    }

    const typedExistingRows = (existingRows ?? []) as Array<Record<string, unknown>>;
    const seenOrgs = new Set<string>(
      typedExistingRows.map((r: Record<string, unknown>) => String(r.organization_name).toLowerCase()),
    );
    const seenPhones = new Set<string>(
      typedExistingRows
        .map((r: Record<string, unknown>) => r.phone_e164 as string | null)
        .filter((p: string | null): p is string => Boolean(p)),
    );

    const imported: ReturnType<typeof mapSanitizedDelegate>[] = [];
    const errors: Array<{ row: number; organizationName: string; message: string }> = [];
    let skippedCount = 0;

    for (let i = 0; i < body.delegates.length; i += 1) {
      const rowNum = i + 1;
      const raw = body.delegates[i];
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        skippedCount += 1;
        errors.push({ row: rowNum, organizationName: "", message: "Invalid row object." });
        continue;
      }

      const item = raw as Record<string, unknown>;
      const organizationName = typeof item.organizationName === "string" ? item.organizationName.trim() : "";
      const organizationCategory =
        typeof item.organizationCategory === "string" ? item.organizationCategory.trim() : "";
      const fullName = typeof item.fullName === "string" ? item.fullName.trim() : "";

      if (organizationName.length < 2 || organizationName.length > 180) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: "Organization name must be between 2 and 180 characters.",
        });
        continue;
      }
      if (!VALID_ORG_CATEGORIES.includes(organizationCategory as OrganizationCategory)) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: `Invalid category "${organizationCategory}".`,
        });
        continue;
      }
      if (fullName.length < 2 || fullName.length > 160) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: "Delegate full name must be between 2 and 160 characters.",
        });
        continue;
      }

      let phoneE164: string | null = null;
      if (item.phone !== undefined && item.phone !== null && String(item.phone).trim().length > 0) {
        phoneE164 = normalizePhoneE164(String(item.phone));
        if (!phoneE164) {
          skippedCount += 1;
          errors.push({
            row: rowNum,
            organizationName,
            message: "Invalid phone number format.",
          });
          continue;
        }
      }

      const orgKey = organizationName.toLowerCase();
      if (seenOrgs.has(orgKey)) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: "Organization already exists in this election.",
        });
        continue;
      }

      if (phoneE164 && seenPhones.has(phoneE164)) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: `Phone number ${phoneE164} is already assigned to another delegate.`,
        });
        continue;
      }

      const { data: inserted, error: insertErr } = await supabaseAdmin
        .from("election_delegates")
        .insert({
          election_id: election.id as string,
          organization_name: organizationName,
          organization_category: organizationCategory,
          full_name: fullName,
          phone_e164: phoneE164,
        })
        .select(DELEGATE_INTERNAL_SELECT)
        .single();

      if (insertErr || !inserted) {
        skippedCount += 1;
        errors.push({
          row: rowNum,
          organizationName,
          message: insertErr?.code === "23505"
            ? "Duplicate organization or phone number."
            : "Database insert failed for this row.",
        });
        continue;
      }

      seenOrgs.add(orgKey);
      if (phoneE164) seenPhones.add(phoneE164);
      imported.push(mapSanitizedDelegate(inserted as RawDelegateRow, [], new Map(), new Set()));
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "delegates_bulk_imported",
      details: {
        submitted_rows: body.delegates.length,
        imported_count: imported.length,
        skipped_count: skippedCount,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          imported,
          skippedCount,
          errors,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 11. DELETE DELEGATE (draft or registration_open; only if not_started & code unused)
  // ==========================================================================
  if (action === "delete_delegate") {
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    if (election.status !== "draft" && election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "Delegates cannot be removed once the voter roll is frozen." },
        cors.headers,
      );
    }

    const delegateId = typeof body.delegateId === "string" ? body.delegateId.trim() : "";
    if (!UUID_REGEX.test(delegateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid delegate ID." }, cors.headers);
    }

    const { data: existingDel, error: existErr } = await supabaseAdmin
      .from("election_delegates")
      .select("id, organization_name, full_name, kyc_status, access_code_used_at, pin_hash")
      .eq("id", delegateId)
      .eq("election_id", election.id as string)
      .maybeSingle();

    if (existErr || !existingDel) {
      return jsonResponse(404, { ok: false, error: "Delegate not found in this election." }, cors.headers);
    }

    if (
      existingDel.kyc_status !== "not_started" ||
      existingDel.access_code_used_at !== null ||
      existingDel.pin_hash !== null
    ) {
      return jsonResponse(
        409,
        {
          ok: false,
          error:
            "Delegates who have already activated their access code, set a PIN, or submitted KYC cannot be deleted.",
        },
        cors.headers,
      );
    }

    await supabaseAdmin.rpc("rpc_revoke_all_delegate_sessions", { p_delegate_id: delegateId });

    const { error: deleteErr } = await supabaseAdmin
      .from("election_delegates")
      .delete()
      .eq("id", delegateId);

    if (deleteErr) {
      console.error("Failed to delete delegate:", deleteErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to delete delegate." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: "delegate_deleted",
      targetId: delegateId,
      details: {
        organization_name: existingDel.organization_name,
        full_name: existingDel.full_name,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(200, { ok: true, data: { deleted: true } }, cors.headers);
  }

  // ==========================================================================
  // SOLE CODE ISSUER ACTIONS — STRICTLY can_manage_election_codes === true
  // ==========================================================================
  if (
    action === "generate_access_codes" ||
    action === "regenerate_access_code" ||
    action === "add_accredited_delegate"
  ) {
    if (!canManageCodes) {
      return jsonResponse(
        403,
        {
          ok: false,
          error:
            "Forbidden: Access code generation and PIN recovery are restricted exclusively to the designated Sole Code Issuer.",
        },
        cors.headers,
      );
    }

    // ------------------------------------------------------------------------
    // 11B. ADD & ACCREDIT LATE DELEGATE (roll_frozen or voting_open — Sole Code Issuer only)
    // ------------------------------------------------------------------------
    if (action === "add_accredited_delegate") {
      const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
      if (errorResponse || !election) return errorResponse!;

      const electionStatus = election.status as string;
      if (electionStatus !== "roll_frozen" && electionStatus !== "voting_open") {
        return jsonResponse(
          409,
          {
            ok: false,
            error: "Late voter accreditation is only permitted while the voter roll is frozen or voting is open.",
          },
          cors.headers,
        );
      }

      const organizationName =
        typeof body.organizationName === "string" ? body.organizationName.trim() : "";
      const organizationCategory =
        typeof body.organizationCategory === "string" ? body.organizationCategory.trim() : "";
      const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
      const rawPhone = typeof body.phone === "string" ? body.phone.trim() : "";

      if (organizationName.length < 2 || organizationName.length > 200) {
        return jsonResponse(
          400,
          { ok: false, error: "Organization name must be between 2 and 200 characters." },
          cors.headers,
        );
      }
      if (!VALID_ORG_CATEGORIES.includes(organizationCategory as OrganizationCategory)) {
        return jsonResponse(400, { ok: false, error: "Invalid organization category." }, cors.headers);
      }
      if (fullName.length < 2 || fullName.length > 120) {
        return jsonResponse(
          400,
          { ok: false, error: "Representative full name must be between 2 and 120 characters." },
          cors.headers,
        );
      }
      const phoneE164 = normalizePhoneE164(rawPhone);
      if (!phoneE164) {
        return jsonResponse(
          400,
          { ok: false, error: "Enter a valid international E.164 phone number (e.g. +61 423 244 728 or +232 76 100 246)." },
          cors.headers,
        );
      }

      const { displayCode, normalizedCode } = generateAccessCode();
      const codeHash = await hashSecretPbkdf2(normalizedCode);
      const issuedAt = new Date().toISOString();

      const { data: insertedDel, error: insertErr } = await supabaseAdmin
        .from("election_delegates")
        .insert({
          election_id: election.id as string,
          organization_name: organizationName,
          organization_category: organizationCategory,
          full_name: fullName,
          phone_e164: phoneE164,
          kyc_status: "approved",
          kyc_submission_version: 0,
          access_code_hash: codeHash,
          access_code_purpose: "pin_reset",
          access_code_issued_at: issuedAt,
          access_code_used_at: null,
        })
        .select(DELEGATE_INTERNAL_SELECT)
        .single();

      if (insertErr) {
        if (insertErr.code === "23505") {
          const msg = insertErr.message.toLowerCase();
          return jsonResponse(
            409,
            {
              ok: false,
              error: msg.includes("phone")
                ? "Another delegate in this election is already registered with that phone number."
                : "An organization with this name is already on the delegate roster.",
            },
            cors.headers,
          );
        }
        console.error("Failed adding late accredited delegate:", insertErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to add accredited delegate." }, cors.headers);
      }

      // Refresh approved_roll_hash so roll integrity metadata stays current
      const { data: updatedHash } = await supabaseAdmin.rpc("rpc_compute_approved_roll_hash", {
        p_election_id: election.id as string,
      });
      if (typeof updatedHash === "string") {
        await supabaseAdmin
          .from("elections")
          .update({ approved_roll_hash: updatedHash })
          .eq("id", election.id as string);
      }

      await writeElectionAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        actorId: callerUser.id,
        actorEmail: callerProfile.email,
        actorRole: callerProfile.role,
        action: "late_delegate_added_and_accredited",
        targetId: insertedDel.id as string,
        details: {
          organization_name: organizationName,
          organization_category: organizationCategory,
          full_name: fullName,
          election_status: electionStatus,
        },
        ipAddress,
        userAgent,
      });

      const sanitized = mapSanitizedDelegate(
        insertedDel as RawDelegateRow,
        [],
        new Map(),
        false,
      );

      return jsonResponse(
        201,
        {
          ok: true,
          data: {
            delegate: sanitized,
            issued: {
              delegateId: insertedDel.id as string,
              fullName,
              organizationName,
              organizationCategory: organizationCategory as OrganizationCategory,
              phoneE164,
              accessCode: displayCode,
              purpose: "pin_reset",
              issuedAt,
            },
          },
        },
        cors.headers,
      );
    }

    // ------------------------------------------------------------------------
    // 12. GENERATE ACCESS CODES (Batch — draft or registration_open only)
    // ------------------------------------------------------------------------
    if (action === "generate_access_codes") {
      const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
      if (errorResponse || !election) return errorResponse!;

      if (election.status !== "draft" && election.status !== "registration_open") {
        return jsonResponse(
          409,
          {
            ok: false,
            error: "Batch access code generation is only permitted while the election is in draft or registration.",
          },
          cors.headers,
        );
      }

      let filterIds: string[] | null = null;
      if (body.delegateIds !== undefined) {
        if (!Array.isArray(body.delegateIds)) {
          return jsonResponse(400, { ok: false, error: "delegateIds must be an array of UUIDs." }, cors.headers);
        }
        const trimmed = body.delegateIds.map((id) => (typeof id === "string" ? id.trim() : ""));
        if (trimmed.some((id) => !UUID_REGEX.test(id))) {
          return jsonResponse(400, { ok: false, error: "delegateIds contains an invalid UUID." }, cors.headers);
        }
        if (trimmed.length > 0) {
          filterIds = Array.from(new Set(trimmed));
        }
      }

      let query = supabaseAdmin
        .from("election_delegates")
        .select(DELEGATE_INTERNAL_SELECT)
        .eq("election_id", election.id as string)
        .order("organization_category", { ascending: true })
        .order("organization_name", { ascending: true });

      if (filterIds) {
        query = query.in("id", filterIds);
      }

      const { data: candidates, error: fetchErr } = await query;
      if (fetchErr) {
        console.error("Failed loading delegates for batch code generation:", fetchErr.message);
        return jsonResponse(500, { ok: false, error: "Failed to load delegates." }, cors.headers);
      }

      const issued: Array<{
        delegateId: string;
        fullName: string;
        organizationName: string;
        organizationCategory: OrganizationCategory;
        phoneE164: string;
        accessCode: string;
        purpose: "initial_onboarding" | "pin_reset";
        issuedAt: string;
      }> = [];

      const skipped: Array<{
        delegateId: string;
        fullName: string;
        organizationName: string;
        reason: string;
      }> = [];

      for (const d of (candidates ?? []) as RawDelegateRow[]) {
        if (!d.phone_e164) {
          skipped.push({
            delegateId: d.id,
            fullName: d.full_name,
            organizationName: d.organization_name,
            reason: "Missing phone number — enter phone before generating an access code.",
          });
          continue;
        }
        if (d.pin_hash) {
          skipped.push({
            delegateId: d.id,
            fullName: d.full_name,
            organizationName: d.organization_name,
            reason: "Delegate already has a Voting PIN (use individual PIN Reset if needed).",
          });
          continue;
        }
        if (d.access_code_hash) {
          skipped.push({
            delegateId: d.id,
            fullName: d.full_name,
            organizationName: d.organization_name,
            reason: "Delegate already has an active access code.",
          });
          continue;
        }
        if (d.access_code_used_at) {
          skipped.push({
            delegateId: d.id,
            fullName: d.full_name,
            organizationName: d.organization_name,
            reason: "Initial access code was already redeemed.",
          });
          continue;
        }

        const { displayCode, normalizedCode } = generateAccessCode();
        const codeHash = await hashSecretPbkdf2(normalizedCode);
        const issuedAt = new Date().toISOString();

        // Atomic conditional update ensures concurrent calls never overwrite an existing code/PIN
        const { data: updatedRow, error: updErr } = await supabaseAdmin
          .from("election_delegates")
          .update({
            access_code_hash: codeHash,
            access_code_purpose: "initial_onboarding",
            access_code_issued_at: issuedAt,
            access_code_used_at: null,
            failed_login_attempts: 0,
            locked_until: null,
            is_permanently_locked: false,
          })
          .eq("id", d.id)
          .is("access_code_hash", null)
          .is("pin_hash", null)
          .select("id")
          .maybeSingle();

        if (updErr || !updatedRow) {
          skipped.push({
            delegateId: d.id,
            fullName: d.full_name,
            organizationName: d.organization_name,
            reason: "Skipped due to concurrent update or eligibility change.",
          });
          continue;
        }

        issued.push({
          delegateId: d.id,
          fullName: d.full_name,
          organizationName: d.organization_name,
          organizationCategory: d.organization_category,
          phoneE164: d.phone_e164,
          accessCode: displayCode,
          purpose: "initial_onboarding",
          issuedAt,
        });
      }

      await writeElectionAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        actorId: callerUser.id,
        actorEmail: callerProfile.email,
        actorRole: callerProfile.role,
        action: "access_codes_batch_generated",
        details: {
          issued_count: issued.length,
          skipped_count: skipped.length,
          delegate_ids: issued.map((i) => i.delegateId),
        },
        ipAddress,
        userAgent,
      });

      return jsonResponse(200, { ok: true, data: { issued, skipped } }, cors.headers);
    }

    // ------------------------------------------------------------------------
    // 13. REGENERATE ACCESS CODE / FORGOTTEN PIN RESET (Individual)
    // ------------------------------------------------------------------------
    const { election, errorResponse } = await fetchElectionOrFail(body.electionId);
    if (errorResponse || !election) return errorResponse!;

    const electionStatus = election.status as string;
    if (electionStatus === "voting_closed" || electionStatus === "certified") {
      return jsonResponse(
        409,
        {
          ok: false,
          error: "Access codes and PIN resets cannot be issued once voting has closed or results are certified.",
        },
        cors.headers,
      );
    }

    const delegateId = typeof body.delegateId === "string" ? body.delegateId.trim() : "";
    if (!UUID_REGEX.test(delegateId)) {
      return jsonResponse(400, { ok: false, error: "Invalid delegate ID." }, cors.headers);
    }

    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    if (reason.length < 3 || reason.length > 500) {
      return jsonResponse(
        400,
        {
          ok: false,
          error: "A clear audit reason (3–500 characters) is required to regenerate a code or reset a PIN.",
        },
        cors.headers,
      );
    }

    const { data: delegate, error: delErr } = await supabaseAdmin
      .from("election_delegates")
      .select(DELEGATE_INTERNAL_SELECT)
      .eq("id", delegateId)
      .eq("election_id", election.id as string)
      .maybeSingle();

    if (delErr || !delegate) {
      return jsonResponse(404, { ok: false, error: "Delegate not found in this election." }, cors.headers);
    }

    const typedDelegate = delegate as RawDelegateRow;

    if (!typedDelegate.phone_e164) {
      return jsonResponse(
        400,
        { ok: false, error: "Delegate has no phone number on file. Add a phone number first." },
        cors.headers,
      );
    }

    if (
      (electionStatus === "roll_frozen" || electionStatus === "voting_open") &&
      typedDelegate.kyc_status !== "approved"
    ) {
      return jsonResponse(
        409,
        {
          ok: false,
          error:
            "Once the voter roll is frozen, PIN reset codes may only be issued to accredited (2/2 approved) delegates.",
        },
        cors.headers,
      );
    }

    // Hard block if delegate has already cast a ballot in the current round
    const { data: turnoutRow, error: turnoutErr } = await supabaseAdmin
      .from("election_turnout")
      .select("delegate_id")
      .eq("election_id", election.id as string)
      .eq("round_number", election.current_round as number)
      .eq("delegate_id", delegateId)
      .maybeSingle();

    if (turnoutErr) {
      console.error("Failed checking delegate turnout before code regen:", turnoutErr.message);
      return jsonResponse(500, { ok: false, error: "Unable to verify delegate voting status." }, cors.headers);
    }

    if (turnoutRow) {
      return jsonResponse(
        409,
        {
          ok: false,
          error:
            "Access code regeneration is permanently blocked because this delegate has already voted in the current round.",
        },
        cors.headers,
      );
    }

    const purpose: "initial_onboarding" | "pin_reset" =
      typedDelegate.kyc_status === "approved" ? "pin_reset" : "initial_onboarding";

    const { displayCode, normalizedCode } = generateAccessCode();
    const codeHash = await hashSecretPbkdf2(normalizedCode);
    const issuedAt = new Date().toISOString();

    // Revoke all active delegate sessions immediately
    const { data: revokedCountRaw, error: revokeErr } = await supabaseAdmin.rpc(
      "rpc_revoke_all_delegate_sessions",
      { p_delegate_id: delegateId },
    );

    if (revokeErr) {
      console.error("Failed revoking delegate sessions:", revokeErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to revoke existing delegate sessions." }, cors.headers);
    }

    const revokedSessions = typeof revokedCountRaw === "number" ? revokedCountRaw : 0;

    // Update credentials while strictly PRESERVING existing kyc_status, kyc_submission_version, and KYC files
    const { error: updateErr } = await supabaseAdmin
      .from("election_delegates")
      .update({
        access_code_hash: codeHash,
        access_code_purpose: purpose,
        access_code_issued_at: issuedAt,
        access_code_used_at: null,
        pin_hash: null,
        failed_login_attempts: 0,
        locked_until: null,
        is_permanently_locked: false,
      })
      .eq("id", delegateId);

    if (updateErr) {
      console.error("Failed updating regenerated delegate code:", updateErr.message);
      return jsonResponse(500, { ok: false, error: "Failed to issue replacement access code." }, cors.headers);
    }

    await writeElectionAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      actorId: callerUser.id,
      actorEmail: callerProfile.email,
      actorRole: callerProfile.role,
      action: purpose === "pin_reset" ? "delegate_pin_reset_code_issued" : "delegate_access_code_regenerated",
      targetId: delegateId,
      details: {
        purpose,
        reason,
        organization_name: typedDelegate.organization_name,
        delegate_name: typedDelegate.full_name,
        preserved_kyc_status: typedDelegate.kyc_status,
        revoked_sessions: revokedSessions,
        election_status: electionStatus,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          issued: {
            delegateId: typedDelegate.id,
            fullName: typedDelegate.full_name,
            organizationName: typedDelegate.organization_name,
            organizationCategory: typedDelegate.organization_category,
            phoneE164: typedDelegate.phone_e164,
            accessCode: displayCode,
            purpose,
            issuedAt,
          },
          purpose,
          revokedSessions,
        },
      },
      cors.headers,
    );
  }

  return jsonResponse(400, { ok: false, error: "Unsupported action." }, cors.headers);
});

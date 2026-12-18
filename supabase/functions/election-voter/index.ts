import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2.49.1";

const MAX_BODY_BYTES = 32_768;
const MAX_KYC_FILE_BYTES = 3_145_728; // 3 MB

const IP_AUTH_MAX_FAILS = 20;
const IP_AUTH_WINDOW_SECONDS = 900; // 15 minutes
const IP_AUTH_BLOCK_SECONDS = 900; // 15 minutes

const DELEGATE_COOLDOWN_ATTEMPTS = 5;
const DELEGATE_COOLDOWN_SECONDS = 900; // 15 minutes
const DELEGATE_PERMANENT_LOCK_ATTEMPTS = 10;

// check_and_bump_rate_limit blocks when attempts >= p_max_attempts, so 6 allows strictly 5/hour
const KYC_UPLOAD_RATE_LIMIT_THRESHOLD = 6;
const KYC_UPLOAD_WINDOW_SECONDS = 3600;

const ONBOARDING_SESSION_TTL_MS = 30 * 60_000; // 30 minutes
const VOTER_SESSION_TTL_MS = 2 * 60 * 60_000; // 2 hours

const PBKDF2_ITERATIONS = 100_000;
// Pre-formatted valid PBKDF2-SHA256 hash used to equalize timing when a phone is unknown
const DUMMY_PBKDF2_HASH =
  "pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=";

const GENERIC_AUTH_ERROR = "Invalid phone number or credentials.";

const E164_REGEX = /^\+[1-9][0-9]{7,14}$/;
const SIERRA_LEONE_LOCAL_9_REGEX = /^0([1-9][0-9]{7})$/;
const SIERRA_LEONE_LOCAL_8_REGEX = /^([1-9][0-9]{7})$/;
const SIERRA_LEONE_INTL_REGEX = /^2320?([1-9][0-9]{7})$/;
const CROCKFORD_CODE_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{8}$/;
const PIN_REGEX = /^[0-9]{6}$/;

const ALLOWED_KYC_MIMES: Record<string, "jpg" | "png" | "webp"> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

const ALLOWED_HEADERS =
  "authorization, x-client-info, apikey, content-type, cache-control, pragma, x-supabase-api-version, x-voter-token";

// ============================================================================
// CORS, Response & Metadata Helpers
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
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders,
      ...(extraHeaders ?? {}),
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
// Crypto & Validation Helpers (Web Crypto PBKDF2-SHA256 + SHA-256)
// ============================================================================

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function base64ToBytes(b64: string): Uint8Array | null {
  try {
    const binary = atob(b64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  const bytes = new Uint8Array(digest);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function generateOpaqueVoterToken(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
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

async function verifySecretPbkdf2(secret: string, storedHash: string): Promise<boolean> {
  const parts = storedHash.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") {
    return false;
  }
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 1_000_000) {
    return false;
  }
  const salt = base64ToBytes(parts[2]);
  const expected = base64ToBytes(parts[3]);
  if (!salt || !expected || salt.length < 8 || expected.length !== 32) {
    return false;
  }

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
      iterations,
    },
    keyMaterial,
    256,
  );

  return constantTimeEqual(new Uint8Array(derivedBuffer), expected);
}

function validateVotingPin(rawPin: unknown): { ok: true; pin: string } | { ok: false; error: string } {
  if (typeof rawPin !== "string") {
    return { ok: false, error: "A 6-digit Voting PIN is required." };
  }
  const pin = rawPin.trim();
  if (!PIN_REGEX.test(pin)) {
    return { ok: false, error: "Your Voting PIN must be exactly 6 numeric digits." };
  }
  // Reject all identical digits (e.g. 000000, 111111)
  if (/^(\d)\1{5}$/.test(pin)) {
    return { ok: false, error: "Choose a stronger PIN — repeated identical digits (like 000000) are not allowed." };
  }
  // Reject sequential ascending or descending digits (e.g. 123456, 654321, 234567)
  if ("0123456789".includes(pin) || "9876543210".includes(pin)) {
    return { ok: false, error: "Choose a stronger PIN — sequential digits (like 123456 or 654321) are not allowed." };
  }
  // Reject repeating pairs or triplets (e.g. 121212, 123123)
  if (/^(\d{2})\1\1$/.test(pin) || /^(\d{3})\1$/.test(pin)) {
    return { ok: false, error: "Choose a stronger PIN — simple repeating patterns (like 121212) are not allowed." };
  }
  return { ok: true, pin };
}

// ============================================================================
// Domain Mappers & Database Helpers
// ============================================================================

function toPublicElectionInfo(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    slug: row.slug as string,
    title: row.title as string,
    description: (row.description as string | null) ?? null,
    status: row.status as string,
    current_round: row.current_round as number,
    quorum_percentage: row.quorum_percentage as number,
    voting_opens_at: (row.voting_opens_at as string | null) ?? null,
    voting_ends_at: (row.voting_ends_at as string | null) ?? null,
    roll_frozen_at: (row.roll_frozen_at as string | null) ?? null,
    other_appointments: Array.isArray(row.other_appointments) ? row.other_appointments : [],
  };
}

function toVoterDelegateProfile(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    election_id: row.election_id as string,
    organization_name: row.organization_name as string,
    organization_category: row.organization_category as string,
    full_name: row.full_name as string,
    phone_e164: (row.phone_e164 as string) ?? "",
    kyc_status: row.kyc_status as string,
    kyc_submission_version: row.kyc_submission_version as number,
    rejection_reason: (row.rejection_reason as string | null) ?? null,
    has_pin: Boolean(row.pin_hash),
  };
}

async function resolveElection(
  supabaseAdmin: SupabaseClient,
  slugRaw: unknown,
  preferPublished = false,
): Promise<Record<string, unknown> | null> {
  const slug = typeof slugRaw === "string" && slugRaw.trim().length > 0 ? slugRaw.trim().toLowerCase() : null;

  if (slug) {
    const { data, error } = await supabaseAdmin
      .from("elections")
      .select("*")
      .eq("slug", slug)
      .maybeSingle();
    if (error || !data) {
      return null;
    }
    return data as Record<string, unknown>;
  }

  const { data: allElections, error } = await supabaseAdmin
    .from("elections")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(20);

  if (error || !allElections || allElections.length === 0) {
    return null;
  }

  const typedElections = allElections as Array<Record<string, unknown>>;

  if (preferPublished) {
    const { data: pubRows } = await supabaseAdmin
      .from("election_round_summaries")
      .select("election_id")
      .not("published_at", "is", null);
    const pubSet = new Set(
      ((pubRows ?? []) as Array<Record<string, unknown>>).map(
        (r: Record<string, unknown>) => r.election_id as string,
      ),
    );
    const publishedMatch = typedElections.find((e: Record<string, unknown>) => pubSet.has(e.id as string));
    if (publishedMatch) {
      return publishedMatch;
    }
  }

  // Prefer an actively running election phase before falling back to newest record
  const phasePriority = ["voting_open", "roll_frozen", "registration_open", "voting_closed", "certified", "draft"];
  for (const status of phasePriority) {
    const match = typedElections.find((e: Record<string, unknown>) => e.status === status);
    if (match) {
      return match;
    }
  }

  return typedElections[0];
}

async function loadProfileNamesMap(
  supabaseAdmin: SupabaseClient,
  userIds: string[],
): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  const uniqueIds = Array.from(new Set(userIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return map;
  }
  const { data } = await supabaseAdmin
    .from("profiles")
    .select("id, full_name")
    .in("id", uniqueIds);
  for (const row of data ?? []) {
    map.set(row.id as string, (row.full_name as string | null) ?? null);
  }
  return map;
}

function enrichRoundSummary(
  row: Record<string, unknown>,
  nameMap: Map<string, string | null>,
) {
  return {
    ...row,
    certified_by_1_name: nameMap.get(row.certified_by_1 as string) ?? null,
    certified_by_2_name: nameMap.get(row.certified_by_2 as string) ?? null,
    published_by_1_name: row.published_by_1 ? nameMap.get(row.published_by_1 as string) ?? null : null,
    published_by_2_name: row.published_by_2 ? nameMap.get(row.published_by_2 as string) ?? null : null,
  };
}

async function computePublicStats(
  supabaseAdmin: SupabaseClient,
  election: Record<string, unknown>,
) {
  const electionId = election.id as string;
  const currentRound = election.current_round as number;
  const quorumPercentage = election.quorum_percentage as number;

  const [delegatesRes, turnoutCountRes] = await Promise.all([
    supabaseAdmin
      .from("election_delegates")
      .select("kyc_status")
      .eq("election_id", electionId),
    supabaseAdmin
      .from("election_turnout")
      .select("delegate_id", { count: "exact", head: true })
      .eq("election_id", electionId)
      .eq("round_number", currentRound),
  ]);

  const delRows = (delegatesRes.data ?? []) as Array<Record<string, unknown>>;
  const totalEligible = delRows.length;
  const accreditedCount = delRows.filter((d: Record<string, unknown>) => d.kyc_status === "approved").length;
  const pendingKycCount = delRows.filter(
    (d: Record<string, unknown>) =>
      d.kyc_status === "submitted" || d.kyc_status === "partially_approved",
  ).length;
  const quorumRequired = Math.ceil((totalEligible * quorumPercentage) / 100);
  const ballotsCast = turnoutCountRes.count ?? 0;
  const quorumMet = quorumRequired > 0 && ballotsCast >= quorumRequired;
  const turnoutPercentage =
    accreditedCount > 0
      ? Math.round((ballotsCast * 10_000) / accreditedCount) / 100
      : 0;

  return {
    total_eligible_count: totalEligible,
    accredited_count: accreditedCount,
    quorum_required: quorumRequired,
    ballots_cast_count: ballotsCast,
    quorum_met: quorumMet,
    pending_kyc_count: pendingKycCount,
    turnout_percentage: turnoutPercentage,
  };
}

async function verifyUploadedKycFiles(
  supabaseAdmin: SupabaseClient,
  electionId: string,
  delegateId: string,
  expectedVersion: number,
  idDocumentPath: string,
  selfiePath: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const folder = `${electionId}/${delegateId}/v${expectedVersion}`;
  const idMatch = /^id\.(jpg|png|webp)$/;
  const selfieMatch = /^selfie\.(jpg|png|webp)$/;

  if (!idDocumentPath.startsWith(`${folder}/`) || !selfiePath.startsWith(`${folder}/`)) {
    return { ok: false, error: "Uploaded KYC file paths do not match your current verification session." };
  }

  const idFilename = idDocumentPath.slice(folder.length + 1);
  const selfieFilename = selfiePath.slice(folder.length + 1);
  if (!idMatch.test(idFilename) || !selfieMatch.test(selfieFilename)) {
    return { ok: false, error: "Invalid KYC document filename or format." };
  }

  const { data: listed, error: listErr } = await supabaseAdmin.storage
    .from("election-kyc")
    .list(folder, { limit: 20 });

  if (listErr) {
    console.error("Failed verifying uploaded KYC objects:", listErr.message);
    return { ok: false, error: "Unable to verify uploaded KYC photos right now. Please retry." };
  }

  const fileMap = new Map<string, { name: string; metadata?: Record<string, unknown> | null }>();
  for (const f of listed ?? []) {
    fileMap.set(f.name, { name: f.name, metadata: (f.metadata as Record<string, unknown> | null) ?? null });
  }
  const idObj = fileMap.get(idFilename);
  const selfieObj = fileMap.get(selfieFilename);

  if (!idObj || !selfieObj) {
    return {
      ok: false,
      error: "Both Government ID and Live Selfie photos must finish uploading before continuing.",
    };
  }

  for (const [label, obj] of [
    ["Government ID photo", idObj],
    ["Live Selfie photo", selfieObj],
  ] as const) {
    const meta = (obj.metadata ?? {}) as Record<string, unknown>;
    const size = Number(meta.size ?? 0);
    const mime = typeof meta.mimetype === "string" ? meta.mimetype.toLowerCase() : "";

    if (!Number.isFinite(size) || size <= 0 || size > MAX_KYC_FILE_BYTES) {
      return { ok: false, error: `${label} exceeds the 3 MB limit or is empty. Please re-upload.` };
    }
    if (mime && !ALLOWED_KYC_MIMES[mime]) {
      return { ok: false, error: `${label} must be a valid JPEG, PNG, or WebP image.` };
    }
  }

  return { ok: true };
}

async function writeDelegateAuditLog(
  supabaseAdmin: SupabaseClient,
  entry: {
    electionId: string;
    delegateId: string;
    action: string;
    details?: Record<string, unknown>;
    ipAddress: string | null;
    userAgent: string | null;
  },
): Promise<void> {
  const { error } = await supabaseAdmin.from("election_audit_logs").insert({
    election_id: entry.electionId,
    actor_id: null,
    actor_email: null,
    actor_role: "delegate",
    action: entry.action,
    target_id: entry.delegateId,
    details: entry.details ?? {},
    ip_address: entry.ipAddress,
    user_agent: entry.userAgent,
  });
  if (error) {
    console.error("Failed writing delegate audit log:", error.message);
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
    console.error("Missing required Supabase environment variables in election-voter.");
    return jsonResponse(500, { ok: false, error: "Server configuration error." }, cors.headers);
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
  const { ipAddress, userAgent } = getRequestMetadata(req);

  const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // ==========================================================================
  // 1. PUBLIC SUMMARY (Unauthenticated)
  // ==========================================================================
  if (action === "public_summary") {
    const election = await resolveElection(supabaseAdmin, body.slug);
    const serverTime = new Date().toISOString();

    if (!election) {
      return jsonResponse(
        200,
        {
          ok: true,
          data: {
            election: null,
            races: [],
            stats: {
              total_eligible_count: 0,
              accredited_count: 0,
              quorum_required: 0,
              ballots_cast_count: 0,
              quorum_met: false,
            },
            publishedRounds: [],
            latestPublishedSummary: null,
            serverTime,
          },
        },
        cors.headers,
      );
    }

    const electionId = election.id as string;

    const [racesRes, publishedRes, statsFull] = await Promise.all([
      supabaseAdmin
        .from("election_races")
        .select("*")
        .eq("election_id", electionId)
        .order("display_order", { ascending: true }),
      supabaseAdmin
        .from("election_round_summaries")
        .select("*")
        .eq("election_id", electionId)
        .not("published_at", "is", null)
        .order("round_number", { ascending: true }),
      computePublicStats(supabaseAdmin, election),
    ]);

    if (racesRes.error || publishedRes.error) {
      return jsonResponse(500, { ok: false, error: "Failed loading election overview." }, cors.headers);
    }

    const raceRows = (racesRes.data ?? []) as Array<Record<string, unknown>>;
    const raceIds = raceRows.map((r: Record<string, unknown>) => r.id as string);
    const { data: candRows } = raceIds.length > 0
      ? await supabaseAdmin
          .from("election_candidates")
          .select("*")
          .in("race_id", raceIds)
          .eq("is_active", true)
          .order("display_order", { ascending: true })
          .order("created_at", { ascending: true })
      : { data: [] };

    const candsByRace = new Map<string, Record<string, unknown>[]>();
    for (const c of (candRows ?? []) as Array<Record<string, unknown>>) {
      const rid = c.race_id as string;
      const list = candsByRace.get(rid) ?? [];
      list.push(c);
      candsByRace.set(rid, list);
    }

    const races = raceRows.map((r: Record<string, unknown>) => ({
      ...r,
      candidates: candsByRace.get(r.id as string) ?? [],
    }));

    const publishedList = (publishedRes.data ?? []) as Array<Record<string, unknown>>;
    const publishedRounds = publishedList.map((s: Record<string, unknown>) => s.round_number as number);
    let latestPublishedSummary: Record<string, unknown> | null = null;
    if (publishedList.length > 0) {
      const latest = publishedList[publishedList.length - 1] as Record<string, unknown>;
      const nameMap = await loadProfileNamesMap(
        supabaseAdmin,
        [
          latest.certified_by_1 as string,
          latest.certified_by_2 as string,
          latest.published_by_1 as string,
          latest.published_by_2 as string,
        ].filter(Boolean),
      );
      latestPublishedSummary = enrichRoundSummary(latest, nameMap);
    }

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: toPublicElectionInfo(election),
          races,
          stats: {
            total_eligible_count: statsFull.total_eligible_count,
            accredited_count: statsFull.accredited_count,
            quorum_required: statsFull.quorum_required,
            ballots_cast_count: statsFull.ballots_cast_count,
            quorum_met: statsFull.quorum_met,
          },
          publishedRounds,
          latestPublishedSummary,
          serverTime,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 2. PUBLIC CERTIFIED RESULTS (Unauthenticated — strictly published rounds ONLY)
  // ==========================================================================
  if (action === "public_results") {
    const election = await resolveElection(supabaseAdmin, body.slug, true);
    if (!election) {
      return jsonResponse(
        404,
        { ok: false, code: "ELECTION_NOT_FOUND", error: "Election not found." },
        cors.headers,
      );
    }

    const electionId = election.id as string;
    const { data: publishedSummaries, error: sumErr } = await supabaseAdmin
      .from("election_round_summaries")
      .select("*")
      .eq("election_id", electionId)
      .not("published_at", "is", null)
      .order("round_number", { ascending: true });

    if (sumErr) {
      return jsonResponse(500, { ok: false, error: "Failed loading published election results." }, cors.headers);
    }

    if (!publishedSummaries || publishedSummaries.length === 0) {
      return jsonResponse(
        404,
        {
          ok: false,
          code: "RESULTS_NOT_PUBLISHED",
          error: "Official certified results have not yet been published by the Electoral Committee.",
        },
        cors.headers,
      );
    }

    const typedPublishedSummaries = publishedSummaries as Array<Record<string, unknown>>;
    const allPublishedRounds = typedPublishedSummaries.map(
      (s: Record<string, unknown>) => s.round_number as number,
    );
    let targetSummary: Record<string, unknown> | undefined;

    if (body.roundNumber !== undefined && body.roundNumber !== null) {
      const requestedRound = Number(body.roundNumber);
      if (!Number.isInteger(requestedRound) || requestedRound < 1) {
        return jsonResponse(400, { ok: false, error: "Invalid roundNumber parameter." }, cors.headers);
      }
      targetSummary = typedPublishedSummaries.find(
        (s: Record<string, unknown>) => s.round_number === requestedRound,
      );
      if (!targetSummary) {
        return jsonResponse(
          404,
          {
            ok: false,
            code: "RESULTS_NOT_PUBLISHED",
            error: `Official results for Round ${requestedRound} have not been published.`,
          },
          cors.headers,
        );
      }
    } else {
      targetSummary = publishedSummaries[publishedSummaries.length - 1] as Record<string, unknown>;
    }

    const targetRound = targetSummary.round_number as number;

    const [resultsRes, racesRes, receiptsRes, nameMap] = await Promise.all([
      supabaseAdmin
        .from("election_results")
        .select("*")
        .eq("election_id", electionId)
        .eq("round_number", targetRound),
      supabaseAdmin
        .from("election_races")
        .select("id, position_title, display_order")
        .eq("election_id", electionId),
      supabaseAdmin
        .from("election_published_receipts")
        .select("receipt_code")
        .eq("election_id", electionId)
        .eq("round_number", targetRound)
        .order("receipt_code", { ascending: true }),
      loadProfileNamesMap(
        supabaseAdmin,
        [
          targetSummary.certified_by_1 as string,
          targetSummary.certified_by_2 as string,
          targetSummary.published_by_1 as string,
          targetSummary.published_by_2 as string,
        ].filter(Boolean),
      ),
    ]);

    if (resultsRes.error || racesRes.error || receiptsRes.error) {
      return jsonResponse(500, { ok: false, error: "Failed assembling official certified results." }, cors.headers);
    }

    const raceRows = (racesRes.data ?? []) as Array<Record<string, unknown>>;
    const raceIds = raceRows.map((r: Record<string, unknown>) => r.id as string);
    const { data: candRows } = raceIds.length > 0
      ? await supabaseAdmin
          .from("election_candidates")
          .select("id, nominated_by, seconded_by, photo_url")
          .in("race_id", raceIds)
      : { data: [] };

    const raceMetaMap = new Map<string, { position_title: string; display_order: number }>();
    for (const r of raceRows as Array<Record<string, unknown>>) {
      raceMetaMap.set(r.id as string, {
        position_title: r.position_title as string,
        display_order: r.display_order as number,
      });
    }
    const candMetaMap = new Map<
      string,
      { nominated_by: string | null; seconded_by: string | null; photo_url: string | null }
    >();
    for (const c of (candRows ?? []) as Array<Record<string, unknown>>) {
      candMetaMap.set(c.id as string, {
        nominated_by: (c.nominated_by as string | null) ?? null,
        seconded_by: (c.seconded_by as string | null) ?? null,
        photo_url: (c.photo_url as string | null) ?? null,
      });
    }

    const results = ((resultsRes.data ?? []) as Array<Record<string, unknown>>)
      .map((res: Record<string, unknown>) => {
        const meta = raceMetaMap.get(res.race_id as string);
        const tallies = Array.isArray(res.candidate_tallies)
          ? res.candidate_tallies.map((t: Record<string, unknown>) => {
              const cm = candMetaMap.get(String(t.candidate_id ?? ""));
              return {
                ...t,
                nominated_by: cm?.nominated_by ?? null,
                seconded_by: cm?.seconded_by ?? null,
                photo_url: cm?.photo_url ?? null,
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
      .sort(
        (a: Record<string, unknown>, b: Record<string, unknown>) =>
          (a.display_order as number) - (b.display_order as number),
      );

    const publishedReceipts = ((receiptsRes.data ?? []) as Array<Record<string, unknown>>).map(
      (r: Record<string, unknown>) => r.receipt_code as string,
    );

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: toPublicElectionInfo(election),
          roundSummary: enrichRoundSummary(targetSummary, nameMap),
          results,
          publishedReceipts,
          allPublishedRounds,
          serverTime: new Date().toISOString(),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 3. OBSERVER SNAPSHOT (Unauthenticated — ZERO interim vote tallies!)
  // ==========================================================================
  if (action === "observer_snapshot") {
    const election = await resolveElection(supabaseAdmin, body.slug);
    const serverTime = new Date().toISOString();

    if (!election) {
      return jsonResponse(
        200,
        {
          ok: true,
          data: {
            election: null,
            stats: {
              total_eligible_count: 0,
              accredited_count: 0,
              quorum_required: 0,
              ballots_cast_count: 0,
              quorum_met: false,
              pending_kyc_count: 0,
              turnout_percentage: 0,
            },
            activeRaceCount: 0,
            publishedRounds: [],
            milestones: [],
            serverTime,
          },
        },
        cors.headers,
      );
    }

    const electionId = election.id as string;
    const currentRound = election.current_round as number;

    const [stats, roundRacesCountRes, totalRacesCountRes, summariesRes] = await Promise.all([
      computePublicStats(supabaseAdmin, election),
      supabaseAdmin
        .from("election_round_races")
        .select("id", { count: "exact", head: true })
        .eq("election_id", electionId)
        .eq("round_number", currentRound),
      supabaseAdmin
        .from("election_races")
        .select("id", { count: "exact", head: true })
        .eq("election_id", electionId),
      supabaseAdmin
        .from("election_round_summaries")
        .select("round_number, certified_at, published_at")
        .eq("election_id", electionId)
        .order("round_number", { ascending: true }),
    ]);

    const activeRaceCount =
      (roundRacesCountRes.count ?? 0) > 0
        ? (roundRacesCountRes.count ?? 0)
        : (totalRacesCountRes.count ?? 0);

    const summaries = (summariesRes.data ?? []) as Array<Record<string, unknown>>;
    const publishedRounds = summaries
      .filter((s: Record<string, unknown>) => Boolean(s.published_at))
      .map((s: Record<string, unknown>) => s.round_number as number);

    const milestones: Array<{ label: string; timestamp: string }> = [];
    if (election.roll_frozen_at) {
      milestones.push({
        label: "Accredited Voter Roll Frozen",
        timestamp: election.roll_frozen_at as string,
      });
    }
    if (election.voting_opens_at) {
      milestones.push({
        label: `Round ${currentRound} Voting Opened`,
        timestamp: election.voting_opens_at as string,
      });
    }
    if (election.voting_ends_at) {
      milestones.push({
        label: election.status === "voting_open" ? "Scheduled Voting Close" : "Voting Closed",
        timestamp: election.voting_ends_at as string,
      });
    }
    for (const s of summaries) {
      if (s.certified_at) {
        milestones.push({
          label: `Round ${s.round_number} Certified by Electoral Committee`,
          timestamp: s.certified_at as string,
        });
      }
      if (s.published_at) {
        milestones.push({
          label: `Round ${s.round_number} Official Results Published`,
          timestamp: s.published_at as string,
        });
      }
    }
    if (election.kyc_purged_at) {
      milestones.push({
        label: "Sensitive KYC Photos Purged",
        timestamp: election.kyc_purged_at as string,
      });
    }

    milestones.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: toPublicElectionInfo(election),
          stats,
          activeRaceCount,
          publishedRounds,
          milestones,
          serverTime,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 4. LOGOUT (Revokes current x-voter-token)
  // ==========================================================================
  if (action === "logout") {
    const rawToken = req.headers.get("x-voter-token")?.trim() ?? "";
    if (rawToken) {
      const tokenHash = await sha256Hex(rawToken);
      await supabaseAdmin.rpc("rpc_revoke_delegate_session", { p_token_hash: tokenHash });
    }
    return jsonResponse(200, { ok: true, data: { loggedOut: true } }, cors.headers);
  }

  // ==========================================================================
  // AUTH ACTIONS: VERIFY ACCESS CODE & LOGIN WITH PIN
  // (Strict anti-enumeration, dummy PBKDF2, fail-closed IP + IP/phone + atomic delegate lockout)
  // ==========================================================================
  if (action === "verify_access_code" || action === "login_pin") {
    const ipHash = await sha256Hex(`sla-ip-rl:${serviceRoleKey.slice(0, 16)}:${ipAddress ?? "unknown"}`);
    const ipBucketKey = `voter_auth_ip:${ipHash}`;

    const checkRateLimitBucket = async (
      bucketKey: string,
      maxAttempts: number,
      windowSeconds: number,
      blockSeconds: number,
      increment: boolean,
    ): Promise<{ ok: boolean; allowed: boolean; retryAfterSeconds: number }> => {
      const { data, error } = await supabaseAdmin.rpc("rpc_check_and_bump_rate_limit", {
        p_bucket_key: bucketKey,
        p_max_attempts: maxAttempts,
        p_window_seconds: windowSeconds,
        p_block_seconds: blockSeconds,
        p_increment: increment,
      });
      if (error || !data || typeof data !== "object") {
        console.error(`Rate limit RPC failed closed for bucket ${bucketKey.slice(0, 24)}:`, error?.message);
        return { ok: false, allowed: false, retryAfterSeconds: 60 };
      }
      const obj = data as Record<string, unknown>;
      return {
        ok: true,
        allowed: Boolean(obj.allowed),
        retryAfterSeconds: Number(obj.retry_after_seconds ?? 0),
      };
    };

    const checkIpRateLimit = (increment: boolean) =>
      checkRateLimitBucket(
        ipBucketKey,
        IP_AUTH_MAX_FAILS,
        IP_AUTH_WINDOW_SECONDS,
        IP_AUTH_BLOCK_SECONDS,
        increment,
      );

    // Pre-check IP block before doing heavy crypto work (fail-closed on RPC error)
    const preCheck = await checkIpRateLimit(false);
    if (!preCheck.ok) {
      return jsonResponse(
        503,
        {
          ok: false,
          code: "RATE_LIMIT_UNAVAILABLE",
          error: "Authentication service is temporarily busy. Please try again in a moment.",
          retryAfterSeconds: preCheck.retryAfterSeconds,
        },
        cors.headers,
        { "Retry-After": String(preCheck.retryAfterSeconds) },
      );
    }
    if (!preCheck.allowed) {
      const retry = Math.max(1, preCheck.retryAfterSeconds);
      return jsonResponse(
        429,
        {
          ok: false,
          code: "RATE_LIMITED",
          error: "Too many failed sign-in attempts from this network. Please wait before trying again.",
          retryAfterSeconds: retry,
        },
        cors.headers,
        { "Retry-After": String(retry) },
      );
    }

    const phoneE164 = normalizePhoneE164(body.phone);
    const election = await resolveElection(supabaseAdmin, body.slug);

    // Unified IP+phone bucket eliminates fail-#5 401-vs-429 enumeration between unknown & registered phones
    const ipPhoneBucketKey = phoneE164
      ? `voter_auth_ip_phone:${await sha256Hex(
          `sla-ip-phone-rl:${serviceRoleKey.slice(0, 16)}:${ipAddress ?? "unknown"}:${
            (election?.id as string | undefined) ?? "none"
          }:${phoneE164}`,
        )}`
      : null;

    const checkIpPhoneRateLimit = async (increment: boolean) => {
      if (!ipPhoneBucketKey) {
        return { ok: true, allowed: true, retryAfterSeconds: 0 };
      }
      return await checkRateLimitBucket(
        ipPhoneBucketKey,
        DELEGATE_COOLDOWN_ATTEMPTS,
        DELEGATE_COOLDOWN_SECONDS,
        DELEGATE_COOLDOWN_SECONDS,
        increment,
      );
    };

    // Pre-check IP+phone cooldown BEFORE touching election_delegates
    const ipPhonePreCheck = await checkIpPhoneRateLimit(false);
    if (!ipPhonePreCheck.ok) {
      return jsonResponse(
        503,
        {
          ok: false,
          code: "RATE_LIMIT_UNAVAILABLE",
          error: "Authentication service is temporarily busy. Please try again in a moment.",
          retryAfterSeconds: ipPhonePreCheck.retryAfterSeconds,
        },
        cors.headers,
        { "Retry-After": String(ipPhonePreCheck.retryAfterSeconds) },
      );
    }
    if (!ipPhonePreCheck.allowed) {
      await verifySecretPbkdf2("cooldown-dummy", DUMMY_PBKDF2_HASH);
      const retry = Math.max(1, ipPhonePreCheck.retryAfterSeconds);
      return jsonResponse(
        429,
        {
          ok: false,
          code: "ACCOUNT_COOLDOWN",
          error: "Too many failed attempts. Please wait before trying again.",
          retryAfterSeconds: retry,
        },
        cors.headers,
        { "Retry-After": String(retry) },
      );
    }

    const recordDelegateFailure = async (delegate: Record<string, unknown>): Promise<Response> => {
      const [atomicFailRes, ipBump, ipPhoneBump] = await Promise.all([
        supabaseAdmin.rpc("rpc_record_delegate_auth_failure", {
          p_delegate_id: delegate.id as string,
          p_cooldown_threshold: DELEGATE_COOLDOWN_ATTEMPTS,
          p_cooldown_seconds: DELEGATE_COOLDOWN_SECONDS,
          p_lock_threshold: DELEGATE_PERMANENT_LOCK_ATTEMPTS,
        }),
        checkIpRateLimit(true),
        checkIpPhoneRateLimit(true),
      ]);

      if (atomicFailRes.error || !atomicFailRes.data || typeof atomicFailRes.data !== "object") {
        console.error("Atomic delegate auth failure RPC failed:", atomicFailRes.error?.message);
        return jsonResponse(
          503,
          {
            ok: false,
            code: "AUTH_SERVICE_UNAVAILABLE",
            error: "Authentication service is temporarily busy. Please try again shortly.",
            retryAfterSeconds: 60,
          },
          cors.headers,
          { "Retry-After": "60" },
        );
      }

      const failState = atomicFailRes.data as Record<string, unknown>;

      if (failState.is_permanently_locked) {
        return jsonResponse(
          429,
          {
            ok: false,
            code: "ACCOUNT_LOCKED",
            error:
              "This delegate account has been locked after repeated failed attempts. Contact the Electoral Administrator for a PIN reset code.",
          },
          cors.headers,
        );
      }

      if (failState.cooldown_triggered || !ipPhoneBump.allowed) {
        const retry = Math.max(
          1,
          Number(failState.retry_after_seconds || ipPhoneBump.retryAfterSeconds || DELEGATE_COOLDOWN_SECONDS),
        );
        return jsonResponse(
          429,
          {
            ok: false,
            code: "ACCOUNT_COOLDOWN",
            error: "Too many failed attempts. Please wait 15 minutes before trying again.",
            retryAfterSeconds: retry,
          },
          cors.headers,
          { "Retry-After": String(retry) },
        );
      }

      if (!ipBump.allowed) {
        const retry = Math.max(1, ipBump.retryAfterSeconds);
        return jsonResponse(
          429,
          {
            ok: false,
            code: "RATE_LIMITED",
            error: "Too many failed sign-in attempts from this network. Please wait before trying again.",
            retryAfterSeconds: retry,
          },
          cors.headers,
          { "Retry-After": String(retry) },
        );
      }

      return jsonResponse(401, { ok: false, code: "INVALID_CREDENTIALS", error: GENERIC_AUTH_ERROR }, cors.headers);
    };

    const failGenericWithDummyWork = async (secretInput: string): Promise<Response> => {
      await verifySecretPbkdf2(secretInput || "dummy-secret", DUMMY_PBKDF2_HASH);
      const [ipBump, ipPhoneBump] = await Promise.all([
        checkIpRateLimit(true),
        checkIpPhoneRateLimit(true),
      ]);
      if (!ipPhoneBump.allowed) {
        const retry = Math.max(1, ipPhoneBump.retryAfterSeconds || DELEGATE_COOLDOWN_SECONDS);
        return jsonResponse(
          429,
          {
            ok: false,
            code: "ACCOUNT_COOLDOWN",
            error: "Too many failed attempts. Please wait 15 minutes before trying again.",
            retryAfterSeconds: retry,
          },
          cors.headers,
          { "Retry-After": String(retry) },
        );
      }
      if (!ipBump.allowed) {
        const retry = Math.max(1, ipBump.retryAfterSeconds);
        return jsonResponse(
          429,
          {
            ok: false,
            code: "RATE_LIMITED",
            error: "Too many failed sign-in attempts from this network. Please wait before trying again.",
            retryAfterSeconds: retry,
          },
          cors.headers,
          { "Retry-After": String(retry) },
        );
      }
      return jsonResponse(401, { ok: false, code: "INVALID_CREDENTIALS", error: GENERIC_AUTH_ERROR }, cors.headers);
    };

    if (action === "verify_access_code") {
      const rawCode = typeof body.accessCode === "string" ? body.accessCode : "";
      const normalizedCode = rawCode.toUpperCase().replace(/[^0-9A-Z]/g, "");

      if (!phoneE164 || !election || !CROCKFORD_CODE_REGEX.test(normalizedCode)) {
        return await failGenericWithDummyWork(normalizedCode);
      }

      const { data: delegate, error: delErr } = await supabaseAdmin
        .from("election_delegates")
        .select("*")
        .eq("election_id", election.id as string)
        .eq("phone_e164", phoneE164)
        .maybeSingle();

      if (
        delErr ||
        !delegate ||
        !delegate.access_code_hash ||
        delegate.access_code_used_at !== null ||
        (delegate.access_code_purpose !== "initial_onboarding" && delegate.access_code_purpose !== "pin_reset")
      ) {
        return await failGenericWithDummyWork(normalizedCode);
      }

      if (delegate.is_permanently_locked) {
        await verifySecretPbkdf2(normalizedCode, DUMMY_PBKDF2_HASH);
        return jsonResponse(
          429,
          {
            ok: false,
            code: "ACCOUNT_LOCKED",
            error:
              "This delegate account is locked after repeated failed attempts. Contact the Electoral Administrator for assistance.",
          },
          cors.headers,
        );
      }

      if (delegate.locked_until) {
        const lockedUntilMs = new Date(delegate.locked_until as string).getTime();
        if (!Number.isNaN(lockedUntilMs) && lockedUntilMs > Date.now()) {
          await verifySecretPbkdf2(normalizedCode, DUMMY_PBKDF2_HASH);
          const retry = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000));
          return jsonResponse(
            429,
            {
              ok: false,
              code: "ACCOUNT_COOLDOWN",
              error: "Too many failed attempts. Please wait before trying again.",
              retryAfterSeconds: retry,
            },
            cors.headers,
            { "Retry-After": String(retry) },
          );
        }
      }

      const matched = await verifySecretPbkdf2(normalizedCode, delegate.access_code_hash as string);
      if (!matched) {
        return await recordDelegateFailure(delegate as Record<string, unknown>);
      }

      const electionStatus = election.status as string;
      const scope = delegate.access_code_purpose as "initial_onboarding" | "pin_reset";

      if (scope === "initial_onboarding") {
        if (electionStatus === "draft") {
          return jsonResponse(
            409,
            {
              ok: false,
              code: "REGISTRATION_NOT_OPEN",
              error: "Delegate accreditation has not opened yet. Please check back once the Electoral Committee opens registration.",
            },
            cors.headers,
          );
        }
        if (electionStatus === "voting_closed" || electionStatus === "certified") {
          return jsonResponse(
            409,
            { ok: false, code: "VOTING_CLOSED", error: "Voting has closed for this election." },
            cors.headers,
          );
        }
        if (
          (electionStatus === "roll_frozen" || electionStatus === "voting_open") &&
          delegate.kyc_status !== "approved"
        ) {
          return jsonResponse(
            403,
            {
              ok: false,
              code: "NOT_ACCREDITED",
              error: "Delegate accreditation has closed and the voter roll is frozen. Only verified (2/2 approved) delegates may proceed.",
            },
            cors.headers,
          );
        }
      } else {
        // pin_reset — strictly verified (2/2 approved) delegates only
        if (electionStatus === "draft") {
          return jsonResponse(
            409,
            {
              ok: false,
              code: "REGISTRATION_NOT_OPEN",
              error: "Delegate accreditation has not opened yet.",
            },
            cors.headers,
          );
        }
        if (electionStatus === "voting_closed" || electionStatus === "certified") {
          return jsonResponse(
            409,
            { ok: false, code: "VOTING_CLOSED", error: "Voting has closed for this election." },
            cors.headers,
          );
        }
        if (delegate.kyc_status !== "approved") {
          return jsonResponse(
            403,
            {
              ok: false,
              code: "NOT_ACCREDITED",
              error: "A Voting PIN can only be set after two Electoral Officers verify your identity.",
            },
            cors.headers,
          );
        }
      }

      // Reset failure counter and IP+phone cooldown bucket upon valid verification
      if ((delegate.failed_login_attempts as number) > 0 || delegate.locked_until) {
        await supabaseAdmin
          .from("election_delegates")
          .update({ failed_login_attempts: 0, locked_until: null })
          .eq("id", delegate.id as string);
      }
      if (ipPhoneBucketKey) {
        await supabaseAdmin.rpc("rpc_reset_rate_limit", { p_bucket_key: ipPhoneBucketKey });
      }

      const sessionScope: "onboarding" | "pin_reset" =
        scope === "initial_onboarding" ? "onboarding" : "pin_reset";
      const rawToken = generateOpaqueVoterToken();
      const tokenHash = await sha256Hex(rawToken);
      const expiresAtIso = new Date(Date.now() + ONBOARDING_SESSION_TTL_MS).toISOString();

      const { error: sessErr } = await supabaseAdmin.rpc("rpc_create_delegate_session", {
        p_election_id: election.id as string,
        p_delegate_id: delegate.id as string,
        p_token_hash: tokenHash,
        p_session_scope: sessionScope,
        p_expires_at: expiresAtIso,
      });

      if (sessErr) {
        console.error("Failed creating delegate onboarding session:", sessErr.message);
        return jsonResponse(500, { ok: false, error: "Unable to create verification session." }, cors.headers);
      }

      await writeDelegateAuditLog(supabaseAdmin, {
        electionId: election.id as string,
        delegateId: delegate.id as string,
        action: "delegate_access_code_verified",
        details: { session_scope: sessionScope, organization_name: delegate.organization_name },
        ipAddress,
        userAgent,
      });

      return jsonResponse(
        200,
        {
          ok: true,
          data: {
            voterToken: rawToken,
            sessionScope,
            expiresAt: expiresAtIso,
            delegate: toVoterDelegateProfile(delegate as Record<string, unknown>),
            election: toPublicElectionInfo(election),
          },
        },
        cors.headers,
      );
    }

    // ------------------------------------------------------------------------
    // LOGIN WITH 6-DIGIT PIN (Locked until voting opens)
    // ------------------------------------------------------------------------
    if (
      election &&
      (election.status === "draft" ||
        election.status === "registration_open" ||
        election.status === "roll_frozen")
    ) {
      return jsonResponse(
        409,
        {
          ok: false,
          code: "VOTING_NOT_OPEN",
          error: "Voting PIN sign-in is locked until voting opens.",
        },
        cors.headers,
      );
    }

    const pin = typeof body.pin === "string" ? body.pin.trim() : "";
    if (!phoneE164 || !election || !PIN_REGEX.test(pin)) {
      return await failGenericWithDummyWork(pin);
    }

    const { data: delegate, error: delErr } = await supabaseAdmin
      .from("election_delegates")
      .select("*")
      .eq("election_id", election.id as string)
      .eq("phone_e164", phoneE164)
      .maybeSingle();

    if (delErr || !delegate || !delegate.pin_hash) {
      return await failGenericWithDummyWork(pin);
    }

    if (delegate.is_permanently_locked) {
      await verifySecretPbkdf2(pin, DUMMY_PBKDF2_HASH);
      return jsonResponse(
        429,
        {
          ok: false,
          code: "ACCOUNT_LOCKED",
          error:
            "This delegate account is locked after repeated failed attempts. Contact the Electoral Administrator for a PIN reset code.",
        },
        cors.headers,
      );
    }

    if (delegate.locked_until) {
      const lockedUntilMs = new Date(delegate.locked_until as string).getTime();
      if (!Number.isNaN(lockedUntilMs) && lockedUntilMs > Date.now()) {
        await verifySecretPbkdf2(pin, DUMMY_PBKDF2_HASH);
        const retry = Math.max(1, Math.ceil((lockedUntilMs - Date.now()) / 1000));
        return jsonResponse(
          429,
          {
            ok: false,
            code: "ACCOUNT_COOLDOWN",
            error: "Too many failed attempts. Please wait before trying again.",
            retryAfterSeconds: retry,
          },
          cors.headers,
          { "Retry-After": String(retry) },
        );
      }
    }

    const pinValid = await verifySecretPbkdf2(pin, delegate.pin_hash as string);
    if (!pinValid) {
      return await recordDelegateFailure(delegate as Record<string, unknown>);
    }

    // Reset failed login counter and IP+phone cooldown bucket on successful sign-in
    if ((delegate.failed_login_attempts as number) > 0 || delegate.locked_until) {
      await supabaseAdmin
        .from("election_delegates")
        .update({ failed_login_attempts: 0, locked_until: null })
        .eq("id", delegate.id as string);
    }
    if (ipPhoneBucketKey) {
      await supabaseAdmin.rpc("rpc_reset_rate_limit", { p_bucket_key: ipPhoneBucketKey });
    }

    const rawToken = generateOpaqueVoterToken();
    const tokenHash = await sha256Hex(rawToken);
    const expiresAtIso = new Date(Date.now() + VOTER_SESSION_TTL_MS).toISOString();

    const [sessRes, turnoutRes] = await Promise.all([
      supabaseAdmin.rpc("rpc_create_delegate_session", {
        p_election_id: election.id as string,
        p_delegate_id: delegate.id as string,
        p_token_hash: tokenHash,
        p_session_scope: "voter",
        p_expires_at: expiresAtIso,
      }),
      supabaseAdmin
        .from("election_turnout")
        .select("delegate_id")
        .eq("election_id", election.id as string)
        .eq("round_number", election.current_round as number)
        .eq("delegate_id", delegate.id as string)
        .maybeSingle(),
    ]);

    if (sessRes.error) {
      console.error("Failed creating delegate voter session:", sessRes.error.message);
      return jsonResponse(500, { ok: false, error: "Unable to create delegate session." }, cors.headers);
    }

    await writeDelegateAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      delegateId: delegate.id as string,
      action: "delegate_pin_login",
      details: { organization_name: delegate.organization_name },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          voterToken: rawToken,
          sessionScope: "voter",
          expiresAt: expiresAtIso,
          delegate: toVoterDelegateProfile(delegate as Record<string, unknown>),
          election: toPublicElectionInfo(election),
          hasVotedCurrentRound: Boolean(turnoutRes.data),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // AUTHENTICATED DELEGATE ACTIONS (Validate x-voter-token)
  // ==========================================================================
  const rawVoterToken = req.headers.get("x-voter-token")?.trim() ?? "";
  if (!rawVoterToken) {
    return jsonResponse(
      401,
      { ok: false, code: "SESSION_MISSING", error: "Your delegate session has expired. Please sign in again." },
      cors.headers,
    );
  }

  const voterTokenHash = await sha256Hex(rawVoterToken);
  const { data: sessionData, error: sessionErr } = await supabaseAdmin.rpc(
    "rpc_validate_delegate_session",
    { p_token_hash: voterTokenHash },
  );

  if (sessionErr || !sessionData || typeof sessionData !== "object" || !(sessionData as Record<string, unknown>).valid) {
    return jsonResponse(
      401,
      { ok: false, code: "SESSION_INVALID", error: "Your delegate session has expired. Please sign in again." },
      cors.headers,
    );
  }

  const sess = sessionData as {
    valid: boolean;
    session_id: string;
    election_id: string;
    delegate_id: string;
    session_scope: "onboarding" | "pin_reset" | "voter";
    expires_at: string;
  };

  const [electionRes, delegateRes] = await Promise.all([
    supabaseAdmin.from("elections").select("*").eq("id", sess.election_id).maybeSingle(),
    supabaseAdmin
      .from("election_delegates")
      .select("*")
      .eq("id", sess.delegate_id)
      .eq("election_id", sess.election_id)
      .maybeSingle(),
  ]);

  if (electionRes.error || !electionRes.data || delegateRes.error || !delegateRes.data) {
    return jsonResponse(
      401,
      { ok: false, code: "SESSION_INVALID", error: "Delegate session is no longer valid. Please sign in again." },
      cors.headers,
    );
  }

  const election = electionRes.data as Record<string, unknown>;
  const delegate = delegateRes.data as Record<string, unknown>;

  if (delegate.is_permanently_locked) {
    await supabaseAdmin.rpc("rpc_revoke_delegate_session", { p_token_hash: voterTokenHash });
    return jsonResponse(
      401,
      { ok: false, code: "ACCOUNT_LOCKED", error: "This delegate account is locked. Please contact the Electoral Administrator." },
      cors.headers,
    );
  }

  // ==========================================================================
  // 5. REQUEST KYC UPLOAD URLS (onboarding OR rejected voter while registration_open)
  // ==========================================================================
  if (action === "request_kyc_upload_urls") {
    if (election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "KYC document uploads are only permitted while registration is open." },
        cors.headers,
      );
    }

    const allowedForOnboarding =
      sess.session_scope === "onboarding" &&
      (delegate.kyc_status === "not_started" || delegate.kyc_status === "rejected");
    const allowedForResubmit = sess.session_scope === "voter" && delegate.kyc_status === "rejected";

    if (!allowedForOnboarding && !allowedForResubmit) {
      return jsonResponse(
        403,
        { ok: false, error: "You are not currently eligible to upload new KYC verification photos." },
        cors.headers,
      );
    }

    const idMimeType = typeof body.idMimeType === "string" ? body.idMimeType.trim().toLowerCase() : "";
    const selfieMimeType = typeof body.selfieMimeType === "string" ? body.selfieMimeType.trim().toLowerCase() : "";
    const idExt = ALLOWED_KYC_MIMES[idMimeType];
    const selfieExt = ALLOWED_KYC_MIMES[selfieMimeType];

    if (!idExt || !selfieExt) {
      return jsonResponse(
        400,
        { ok: false, error: "Only JPEG, PNG, or WebP images are permitted for ID card and selfie uploads." },
        cors.headers,
      );
    }

    // Enforce max 5 upload-URL requests per hour per delegate (fail-closed on RPC error)
    const { data: rlData, error: rlErr } = await supabaseAdmin.rpc("rpc_check_and_bump_rate_limit", {
      p_bucket_key: `kyc_upload:${delegate.id as string}`,
      p_max_attempts: KYC_UPLOAD_RATE_LIMIT_THRESHOLD,
      p_window_seconds: KYC_UPLOAD_WINDOW_SECONDS,
      p_block_seconds: KYC_UPLOAD_WINDOW_SECONDS,
      p_increment: true,
    });

    if (rlErr || !rlData || typeof rlData !== "object") {
      console.error("KYC upload rate-limit RPC failed closed:", rlErr?.message);
      return jsonResponse(
        503,
        { ok: false, code: "RATE_LIMIT_UNAVAILABLE", error: "Upload service is temporarily busy. Please retry shortly." },
        cors.headers,
      );
    }

    if (!(rlData as Record<string, unknown>).allowed) {
      const retry = Math.max(1, Number((rlData as Record<string, unknown>).retry_after_seconds ?? 3600));
      return jsonResponse(
        429,
        {
          ok: false,
          code: "UPLOAD_RATE_LIMITED",
          error: "Too many photo upload attempts. Please wait before trying again.",
          retryAfterSeconds: retry,
        },
        cors.headers,
        { "Retry-After": String(retry) },
      );
    }

    const nextVersion = Number(delegate.kyc_submission_version ?? 0) + 1;
    const baseFolder = `${election.id as string}/${delegate.id as string}/v${nextVersion}`;
    const idPath = `${baseFolder}/id.${idExt}`;
    const selfiePath = `${baseFolder}/selfie.${selfieExt}`;

    const [idUrlRes, selfieUrlRes] = await Promise.all([
      supabaseAdmin.storage.from("election-kyc").createSignedUploadUrl(idPath, { upsert: true }),
      supabaseAdmin.storage.from("election-kyc").createSignedUploadUrl(selfiePath, { upsert: true }),
    ]);

    if (
      idUrlRes.error ||
      !idUrlRes.data?.signedUrl ||
      selfieUrlRes.error ||
      !selfieUrlRes.data?.signedUrl
    ) {
      console.error("Failed creating KYC signed upload URLs:", {
        idErr: idUrlRes.error?.message,
        selfieErr: selfieUrlRes.error?.message,
      });
      return jsonResponse(
        500,
        { ok: false, error: "Unable to prepare secure photo upload links. Please retry." },
        cors.headers,
      );
    }

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          submissionVersion: nextVersion,
          idUpload: {
            path: idPath,
            signedUrl: idUrlRes.data.signedUrl,
            token: idUrlRes.data.token,
          },
          selfieUpload: {
            path: selfiePath,
            signedUrl: selfieUrlRes.data.signedUrl,
            token: selfieUrlRes.data.token,
          },
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 6. SUBMIT KYC (onboarding scope + registration_open — NO PIN until 2/2 verified!)
  // ==========================================================================
  if (action === "submit_kyc") {
    if (sess.session_scope !== "onboarding") {
      return jsonResponse(
        403,
        { ok: false, error: "This action requires an active onboarding session." },
        cors.headers,
      );
    }

    if (election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "Registration and KYC submission are currently closed." },
        cors.headers,
      );
    }

    if (delegate.kyc_status !== "not_started") {
      return jsonResponse(
        409,
        { ok: false, error: "Your identity verification photos have already been submitted." },
        cors.headers,
      );
    }

    const idDocumentPath = typeof body.idDocumentPath === "string" ? body.idDocumentPath.trim() : "";
    const selfiePath = typeof body.selfiePath === "string" ? body.selfiePath.trim() : "";
    const nextVersion = Number(delegate.kyc_submission_version ?? 0) + 1;

    const uploadCheck = await verifyUploadedKycFiles(
      supabaseAdmin,
      election.id as string,
      delegate.id as string,
      nextVersion,
      idDocumentPath,
      selfiePath,
    );
    if (!uploadCheck.ok) {
      return jsonResponse(400, { ok: false, error: uploadCheck.error }, cors.headers);
    }

    const { data: updatedDelegate, error: updateErr } = await supabaseAdmin
      .from("election_delegates")
      .update({
        kyc_status: "submitted",
        kyc_submission_version: nextVersion,
        id_document_path: idDocumentPath,
        selfie_path: selfiePath,
        rejection_reason: null,
      })
      .eq("id", delegate.id as string)
      .eq("kyc_status", "not_started")
      .select("*")
      .maybeSingle();

    if (updateErr || !updatedDelegate) {
      console.error("Failed submitting delegate KYC:", updateErr?.message);
      return jsonResponse(
        409,
        { ok: false, error: "Unable to submit verification photos right now. Please refresh and try again." },
        cors.headers,
      );
    }

    await writeDelegateAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      delegateId: delegate.id as string,
      action: "delegate_kyc_submitted",
      details: {
        organization_name: delegate.organization_name,
        kyc_submission_version: nextVersion,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          delegate: toVoterDelegateProfile(updatedDelegate as Record<string, unknown>),
          sessionScope: "onboarding",
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 7. SET VOTING PIN / COMPLETE PIN RESET (STRICTLY after 2/2 KYC approval!)
  // ==========================================================================
  if (action === "set_voting_pin" || action === "complete_pin_reset") {
    const allowedScope =
      sess.session_scope === "pin_reset" ||
      (action === "set_voting_pin" && sess.session_scope === "onboarding");

    if (!allowedScope) {
      return jsonResponse(
        403,
        { ok: false, error: "This action requires an active verification or PIN reset session." },
        cors.headers,
      );
    }

    if (delegate.kyc_status !== "approved") {
      return jsonResponse(
        403,
        {
          ok: false,
          code: "NOT_ACCREDITED",
          error: "You can only create a Voting PIN after two Electoral Officers have verified your identity.",
        },
        cors.headers,
      );
    }

    if (election.status !== "voting_open") {
      const isBeforeVoting =
        election.status === "draft" ||
        election.status === "registration_open" ||
        election.status === "roll_frozen";
      return jsonResponse(
        409,
        {
          ok: false,
          code: isBeforeVoting ? "VOTING_NOT_OPEN" : "VOTING_CLOSED",
          error: isBeforeVoting
            ? "Voting PIN setup is locked until voting opens."
            : "Voting PIN setup is not open in the current election phase.",
        },
        cors.headers,
      );
    }

    if (!delegate.access_code_hash || delegate.access_code_used_at !== null) {
      return jsonResponse(
        409,
        { ok: false, error: "This one-time access code has already been redeemed." },
        cors.headers,
      );
    }

    const pinCheck = validateVotingPin(body.pin);
    if (!pinCheck.ok) {
      return jsonResponse(400, { ok: false, error: pinCheck.error }, cors.headers);
    }

    const pinHash = await hashSecretPbkdf2(pinCheck.pin);
    const nowIso = new Date().toISOString();

    const { data: updatedDelegate, error: updateErr } = await supabaseAdmin
      .from("election_delegates")
      .update({
        pin_hash: pinHash,
        access_code_hash: null,
        access_code_used_at: nowIso,
        failed_login_attempts: 0,
        locked_until: null,
        is_permanently_locked: false,
      })
      .eq("id", delegate.id as string)
      .eq("kyc_status", "approved")
      .is("access_code_used_at", null)
      .select("*")
      .maybeSingle();

    if (updateErr || !updatedDelegate) {
      return jsonResponse(
        409,
        { ok: false, error: "Unable to save Voting PIN (the access code may have already been redeemed)." },
        cors.headers,
      );
    }

    const newExpiresAt = new Date(Date.now() + VOTER_SESSION_TTL_MS).toISOString();
    const { data: promoted, error: promoteErr } = await supabaseAdmin.rpc(
      "rpc_promote_delegate_session",
      {
        p_token_hash: voterTokenHash,
        p_new_scope: "voter",
        p_new_expires_at: newExpiresAt,
      },
    );

    if (promoteErr || !promoted) {
      return jsonResponse(
        500,
        { ok: false, error: "PIN saved, but session upgrade failed. Please sign in with your new 6-digit PIN." },
        cors.headers,
      );
    }

    const auditAction =
      sess.session_scope === "pin_reset"
        ? "delegate_pin_reset_completed"
        : "delegate_pin_created";

    await writeDelegateAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      delegateId: delegate.id as string,
      action: auditAction,
      details: {
        organization_name: delegate.organization_name,
        preserved_kyc_status: updatedDelegate.kyc_status,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          delegate: toVoterDelegateProfile(updatedDelegate as Record<string, unknown>),
          sessionScope: "voter",
          expiresAt: newExpiresAt,
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 8. RESUBMIT KYC (onboarding or voter scope + rejected + registration_open)
  // ==========================================================================
  if (action === "resubmit_kyc") {
    if (sess.session_scope !== "onboarding" && sess.session_scope !== "voter") {
      return jsonResponse(
        403,
        { ok: false, code: "SCOPE_REQUIRED", error: "Please sign in with your access code to resubmit photos." },
        cors.headers,
      );
    }

    if (election.status !== "registration_open") {
      return jsonResponse(
        409,
        { ok: false, error: "KYC resubmission is only permitted while registration is open." },
        cors.headers,
      );
    }

    if (delegate.kyc_status !== "rejected") {
      return jsonResponse(
        409,
        { ok: false, error: "KYC resubmission is only available when your previous submission was rejected." },
        cors.headers,
      );
    }

    const idDocumentPath = typeof body.idDocumentPath === "string" ? body.idDocumentPath.trim() : "";
    const selfiePath = typeof body.selfiePath === "string" ? body.selfiePath.trim() : "";
    const prevVersion = Number(delegate.kyc_submission_version ?? 0);
    const nextVersion = prevVersion + 1;

    const uploadCheck = await verifyUploadedKycFiles(
      supabaseAdmin,
      election.id as string,
      delegate.id as string,
      nextVersion,
      idDocumentPath,
      selfiePath,
    );
    if (!uploadCheck.ok) {
      return jsonResponse(400, { ok: false, error: uploadCheck.error }, cors.headers);
    }

    const oldPaths: string[] = [];
    if (typeof delegate.id_document_path === "string" && delegate.id_document_path !== idDocumentPath) {
      oldPaths.push(delegate.id_document_path);
    }
    if (typeof delegate.selfie_path === "string" && delegate.selfie_path !== selfiePath) {
      oldPaths.push(delegate.selfie_path);
    }

    // Clear any stale approvals before promoting back to submitted
    await supabaseAdmin
      .from("election_kyc_approvals")
      .delete()
      .eq("delegate_id", delegate.id as string);

    const { data: updatedDelegate, error: updateErr } = await supabaseAdmin
      .from("election_delegates")
      .update({
        kyc_status: "submitted",
        kyc_submission_version: nextVersion,
        id_document_path: idDocumentPath,
        selfie_path: selfiePath,
        rejection_reason: null,
      })
      .eq("id", delegate.id as string)
      .eq("kyc_status", "rejected")
      .select("*")
      .maybeSingle();

    if (updateErr || !updatedDelegate) {
      return jsonResponse(409, { ok: false, error: "Unable to resubmit KYC right now. Please refresh and try again." }, cors.headers);
    }

    // Best-effort cleanup of superseded KYC image files from previous submission version
    if (oldPaths.length > 0) {
      const { error: remErr } = await supabaseAdmin.storage.from("election-kyc").remove(oldPaths);
      if (remErr) {
        console.error("Old KYC file cleanup warning:", remErr.message);
      }
    }

    await writeDelegateAuditLog(supabaseAdmin, {
      electionId: election.id as string,
      delegateId: delegate.id as string,
      action: "delegate_kyc_resubmitted",
      details: {
        organization_name: delegate.organization_name,
        previous_version: prevVersion,
        kyc_submission_version: nextVersion,
      },
      ipAddress,
      userAgent,
    });

    return jsonResponse(
      200,
      { ok: true, data: { delegate: toVoterDelegateProfile(updatedDelegate as Record<string, unknown>) } },
      cors.headers,
    );
  }

  // ==========================================================================
  // 9. GET STATUS (Returns fresh election/delegate/KYC/turnout status)
  // ==========================================================================
  if (action === "get_status") {
    const kycVersion = Number(delegate.kyc_submission_version ?? 0);

    const [approvalsRes, turnoutRes, publishedCountRes] = await Promise.all([
      kycVersion > 0
        ? supabaseAdmin
            .from("election_kyc_approvals")
            .select("id", { count: "exact", head: true })
            .eq("delegate_id", delegate.id as string)
            .eq("submission_version", kycVersion)
        : Promise.resolve({ count: 0, error: null }),
      supabaseAdmin
        .from("election_turnout")
        .select("voted_at")
        .eq("election_id", election.id as string)
        .eq("round_number", election.current_round as number)
        .eq("delegate_id", delegate.id as string)
        .maybeSingle(),
      supabaseAdmin
        .from("election_round_summaries")
        .select("id", { count: "exact", head: true })
        .eq("election_id", election.id as string)
        .not("published_at", "is", null),
    ]);

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: toPublicElectionInfo(election),
          delegate: toVoterDelegateProfile(delegate),
          sessionScope: sess.session_scope,
          approvalsCount: approvalsRes.count ?? 0,
          approvalsRequired: 2,
          hasVotedCurrentRound: Boolean(turnoutRes.data),
          votedAt: (turnoutRes.data?.voted_at as string | null) ?? null,
          publishedResultsAvailable: (publishedCountRes.count ?? 0) > 0,
          serverTime: new Date().toISOString(),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // ALL ACTIONS BELOW STRICTLY REQUIRE session_scope === 'voter'
  // ==========================================================================
  if (sess.session_scope !== "voter") {
    return jsonResponse(
      403,
      { ok: false, code: "SCOPE_REQUIRED", error: "Please create your 6-digit Voting PIN first." },
      cors.headers,
    );
  }

  // ==========================================================================
  // 10. GET BALLOT (voter + approved + voting_open + before deadline + unvoted)
  // ==========================================================================
  if (action === "get_ballot") {
    if (sess.session_scope !== "voter") {
      return jsonResponse(
        403,
        { ok: false, code: "SCOPE_REQUIRED", error: "Please complete your account activation or PIN setup first." },
        cors.headers,
      );
    }

    if (delegate.kyc_status !== "approved") {
      return jsonResponse(
        403,
        {
          ok: false,
          code: "NOT_ACCREDITED",
          error: "Your identity accreditation (2/2 Electoral Committee approvals) is required before accessing the ballot.",
        },
        cors.headers,
      );
    }

    if (election.status !== "voting_open") {
      return jsonResponse(
        409,
        { ok: false, code: "VOTING_NOT_OPEN", error: "Voting is not currently open for this election." },
        cors.headers,
      );
    }

    if (election.voting_ends_at) {
      const endsMs = new Date(election.voting_ends_at as string).getTime();
      if (!Number.isNaN(endsMs) && Date.now() > endsMs) {
        return jsonResponse(
          409,
          { ok: false, code: "VOTING_WINDOW_EXPIRED", error: "The voting window has closed." },
          cors.headers,
        );
      }
    }

    const currentRound = election.current_round as number;

    const { data: turnoutRow, error: turnoutErr } = await supabaseAdmin
      .from("election_turnout")
      .select("delegate_id")
      .eq("election_id", election.id as string)
      .eq("round_number", currentRound)
      .eq("delegate_id", delegate.id as string)
      .maybeSingle();

    if (turnoutErr) {
      return jsonResponse(500, { ok: false, error: "Unable to verify voting status." }, cors.headers);
    }

    if (turnoutRow) {
      return jsonResponse(
        409,
        { ok: false, code: "ALREADY_VOTED", error: "You have already cast your ballot for this voting round." },
        cors.headers,
      );
    }

    const { data: roundRaces, error: rrErr } = await supabaseAdmin
      .from("election_round_races")
      .select("race_id, ballot_mode, eligible_candidate_ids, seats_to_fill")
      .eq("election_id", election.id as string)
      .eq("round_number", currentRound);

    if (rrErr || !roundRaces || roundRaces.length === 0) {
      return jsonResponse(409, { ok: false, error: "No active ballot positions are configured for this round." }, cors.headers);
    }

    const typedRoundRaces = roundRaces as Array<Record<string, unknown>>;
    const raceIds = typedRoundRaces.map((rr: Record<string, unknown>) => rr.race_id as string);
    const [racesRes, candsRes] = await Promise.all([
      supabaseAdmin
        .from("election_races")
        .select("*")
        .in("id", raceIds)
        .order("display_order", { ascending: true }),
      supabaseAdmin
        .from("election_candidates")
        .select("*")
        .in("race_id", raceIds)
        .eq("is_active", true)
        .order("display_order", { ascending: true })
        .order("created_at", { ascending: true }),
    ]);

    if (racesRes.error || candsRes.error) {
      return jsonResponse(500, { ok: false, error: "Failed loading ballot positions and candidates." }, cors.headers);
    }

    const rrMap = new Map<
      string,
      {
        race_id: string;
        ballot_mode: "unopposed" | "contested";
        eligible_candidate_ids: string[] | null;
        seats_to_fill: number | null;
      }
    >();
    for (const rr of typedRoundRaces) {
      rrMap.set(rr.race_id as string, {
        race_id: rr.race_id as string,
        ballot_mode: rr.ballot_mode as "unopposed" | "contested",
        eligible_candidate_ids: Array.isArray(rr.eligible_candidate_ids)
          ? (rr.eligible_candidate_ids as string[])
          : null,
        seats_to_fill:
          typeof rr.seats_to_fill === "number" && Number.isInteger(rr.seats_to_fill)
            ? rr.seats_to_fill
            : null,
      });
    }
    const candsByRace = new Map<string, Record<string, unknown>[]>();
    for (const c of (candsRes.data ?? []) as Array<Record<string, unknown>>) {
      const rid = c.race_id as string;
      const list = candsByRace.get(rid) ?? [];
      list.push(c);
      candsByRace.set(rid, list);
    }

    const races = ((racesRes.data ?? []) as Array<Record<string, unknown>>).map(
      (race: Record<string, unknown>) => {
        const rr = rrMap.get(race.id as string)!;
        const eligibleIds = Array.isArray(rr.eligible_candidate_ids)
          ? new Set(rr.eligible_candidate_ids as string[])
          : null;
        const raceCandidates = (candsByRace.get(race.id as string) ?? []).filter(
          (c: Record<string, unknown>) => !eligibleIds || eligibleIds.has(c.id as string),
        );

        return {
          race_id: race.id as string,
          position_title: race.position_title as string,
          display_order: race.display_order as number,
          seats_to_fill: rr.seats_to_fill ?? (race.seats_to_fill as number),
          allow_abstain: race.allow_abstain as boolean,
          description: (race.description as string | null) ?? null,
          ballot_mode: rr.ballot_mode as "unopposed" | "contested",
          candidates: raceCandidates,
        };
      },
    );

    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          election: toPublicElectionInfo(election),
          roundNumber: currentRound,
          hasVotedCurrentRound: false,
          races,
          serverTime: new Date().toISOString(),
        },
      },
      cors.headers,
    );
  }

  // ==========================================================================
  // 11. CAST BALLOT (Atomic Secret Ballot via app_private.cast_delegate_ballot)
  // ==========================================================================
  if (action === "cast_ballot") {
    if (sess.session_scope !== "voter") {
      return jsonResponse(
        403,
        { ok: false, code: "SCOPE_REQUIRED", error: "Please complete your account activation or PIN setup first." },
        cors.headers,
      );
    }

    if (!Array.isArray(body.selections) || body.selections.length === 0) {
      return jsonResponse(400, { ok: false, error: "Ballot selections are required." }, cors.headers);
    }

    const { data: castResult, error: castErr } = await supabaseAdmin.rpc("rpc_cast_delegate_ballot", {
      p_election_id: election.id as string,
      p_delegate_id: delegate.id as string,
      p_selections: body.selections,
    });

    if (castErr || !castResult || typeof castResult !== "object") {
      const msg = castErr?.message || "Unable to submit ballot.";
      const lower = msg.toLowerCase();
      const status =
        lower.includes("not currently open") ||
        lower.includes("has closed") ||
        lower.includes("not been approved")
          ? 409
          : 400;
      return jsonResponse(status, { ok: false, error: msg }, cors.headers);
    }

    const resObj = castResult as Record<string, unknown>;
    const alreadyVoted = Boolean(resObj.already_voted);
    const roundNumber = Number(resObj.round_number ?? election.current_round);
    const receiptCode =
      !alreadyVoted && typeof resObj.receipt_code === "string" ? resObj.receipt_code : null;

    // STRICT SECRET BALLOT: NEVER log receipt_code or selections anywhere
    return jsonResponse(
      200,
      {
        ok: true,
        data: {
          alreadyVoted,
          roundNumber,
          receiptCode,
        },
      },
      cors.headers,
    );
  }

  return jsonResponse(400, { ok: false, error: "Unsupported action." }, cors.headers);
});

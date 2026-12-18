import type { BadgeVariant } from '../AdminBadge';
import { formatPhoneDisplay, normalizePhoneE164 } from '../../../lib/phone';
import type {
  AdminElectionWorkspaceResponse,
  BulkImportDelegateInput,
  CommitteeActionStatus,
  CommitteeActionWithActors,
  CommitteeDelegateRow,
  CommitteeWorkspaceResponse,
  DelegateKycStatus,
  ElectionRaceWithCandidates,
  ElectionRecord,
  ElectionResultWithDetails,
  ElectionRoundRace,
  ElectionStatus,
  ElectoralOfficerSummary,
  IssuedAccessCodeItem,
  OrganizationCategory,
  RaceResultOutcome,
  RoundSummaryWithOfficers,
} from '../../../types/elections';

export interface ElectionConsoleWorkspace {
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
  canManageElectionCodes: boolean;
  currentOfficerId: string | null;
  isElectoralOfficer: boolean;
  serverTime: string;
}

export function normalizeAdminWorkspace(
  res: AdminElectionWorkspaceResponse,
  authCanManageCodes: boolean,
  currentUserId: string | null = null
): ElectionConsoleWorkspace {
  const canManageCodes = Boolean(res.canManageElectionCodes && authCanManageCodes);
  const currentOfficerId = canManageCodes && currentUserId ? currentUserId : null;

  return {
    elections: res.elections,
    activeElection: res.activeElection,
    races: res.races,
    roundRaces: res.roundRaces,
    delegates: res.delegates.map((d) => {
      const approvedByCurrent = Boolean(
        currentOfficerId && d.approvals.some((a) => a.officer_id === currentOfficerId)
      );
      const needsCurrentReview = Boolean(
        canManageCodes &&
          (d.kyc_status === 'submitted' || d.kyc_status === 'partially_approved') &&
          !approvedByCurrent
      );
      return {
        ...d,
        approved_by_current_officer: approvedByCurrent,
        needs_current_officer_review: needsCurrentReview,
      };
    }),
    officers: res.committeeOfficers,
    actions: res.committeeActions,
    roundSummaries: res.roundSummaries,
    results: res.results,
    turnout: res.turnout,
    canManageElectionCodes: canManageCodes,
    currentOfficerId,
    isElectoralOfficer: canManageCodes,
    serverTime: res.serverTime,
  };
}

export function normalizeCommitteeWorkspace(
  res: CommitteeWorkspaceResponse
): ElectionConsoleWorkspace {
  return {
    elections: res.elections,
    activeElection: res.activeElection,
    races: res.races,
    roundRaces: res.roundRaces,
    delegates: res.delegates,
    officers: res.officers,
    actions: res.actions,
    roundSummaries: res.roundSummaries,
    results: res.results,
    turnout: res.turnout,
    canManageElectionCodes: false,
    currentOfficerId: res.currentOfficerId,
    isElectoralOfficer: res.isElectoralOfficer,
    serverTime: res.serverTime,
  };
}

export function getElectionStatusBadgeVariant(
  status: ElectionStatus,
  isPublished = false
): BadgeVariant {
  if (status === 'certified' && isPublished) return 'success';
  switch (status) {
    case 'draft':
      return 'neutral';
    case 'registration_open':
      return 'info';
    case 'roll_frozen':
      return 'warning';
    case 'voting_open':
      return 'success';
    case 'voting_closed':
      return 'warning';
    case 'certified':
      return 'info';
    default:
      return 'neutral';
  }
}

export function getKycStatusBadgeVariant(status: DelegateKycStatus): BadgeVariant {
  switch (status) {
    case 'approved':
      return 'success';
    case 'partially_approved':
      return 'info';
    case 'submitted':
      return 'warning';
    case 'rejected':
      return 'danger';
    case 'not_started':
    default:
      return 'neutral';
  }
}

export function getOutcomeBadgeMeta(outcome: RaceResultOutcome): {
  label: string;
  variant: BadgeVariant;
} {
  switch (outcome) {
    case 'elected':
      return { label: 'Elected', variant: 'success' };
    case 'tied':
      return { label: 'Tied — Runoff Required', variant: 'warning' };
    case 'not_carried':
      return { label: 'Not Carried', variant: 'danger' };
    case 'no_quorum':
      return { label: 'No Quorum', variant: 'neutral' };
    default:
      return { label: outcome, variant: 'neutral' };
  }
}

export function getCommitteeActionStatusMeta(status: CommitteeActionStatus): {
  label: string;
  variant: BadgeVariant;
} {
  switch (status) {
    case 'pending':
      return { label: 'Pending 2nd Sign-Off', variant: 'warning' };
    case 'executed':
      return { label: 'Executed (2/3)', variant: 'success' };
    case 'cancelled':
      return { label: 'Cancelled', variant: 'danger' };
    case 'superseded':
      return { label: 'Superseded', variant: 'neutral' };
    default:
      return { label: status, variant: 'neutral' };
  }
}

export function formatDateTimeUtc(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return `${date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
    hour12: false,
  })} UTC`;
}

export function formatDateTimeLocal(iso: string | null | undefined): string {
  if (!iso) return '—';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function toUtcDateTimeInputValue(iso: string | null | undefined): string {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(
    date.getUTCDate()
  )}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export function fromUtcDateTimeInputValue(inputValue: string): string | null {
  const trimmed = inputValue.trim();
  if (!trimmed) return null;
  const isoCandidate = trimmed.endsWith('Z') ? trimmed : `${trimmed}:00Z`;
  const parsed = new Date(isoCandidate);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed.toISOString();
}

export function slugifyElectionTitle(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 80);
}

// ============================================================================
// CSV Parsing for Bulk Delegate Import
// ============================================================================

export interface ParsedDelegateCsvRow {
  rowNumber: number;
  organizationName: string;
  organizationCategory: OrganizationCategory | null;
  rawCategory: string;
  fullName: string;
  rawPhone: string;
  normalizedPhone: string | null;
  errors: string[];
  warnings: string[];
}

function parseCsvMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  const normalized = csvText.replace(/^\uFEFF/, '');

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r' && next === '\n') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      currentRow.push(currentCell.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  currentRow.push(currentCell.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  return rows;
}

export function normalizeOrganizationCategoryInput(
  raw: string
): OrganizationCategory | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

  if (!cleaned) return null;

  if (
    cleaned === 'club' ||
    cleaned === 'clubs' ||
    cleaned === 'swimming_club' ||
    cleaned === 'eligible_swimming_club' ||
    cleaned === 'eligible_swimming_clubs'
  ) {
    return 'club';
  }
  if (
    cleaned === 'school_corporate' ||
    cleaned === 'school' ||
    cleaned === 'schools' ||
    cleaned === 'corporate' ||
    cleaned === 'school_and_corporate' ||
    cleaned === 'school_corporate_entity' ||
    cleaned === 'eligible_school_corporate' ||
    cleaned === 'eligible_school_and_corporate'
  ) {
    return 'school_corporate';
  }
  if (
    cleaned === 'regional_association' ||
    cleaned === 'regional_associations' ||
    cleaned === 'regional' ||
    cleaned === 'region'
  ) {
    return 'regional_association';
  }
  if (
    cleaned === 'standing_committee' ||
    cleaned === 'standing_committees' ||
    cleaned === 'committee' ||
    cleaned === 'committees'
  ) {
    return 'standing_committee';
  }

  return null;
}

export function parseDelegatesCsv(
  csvText: string,
  existingOrgNamesLower: Set<string>,
  existingPhones: Set<string>
): { rows: ParsedDelegateCsvRow[]; headerError: string | null } {
  const matrix = parseCsvMatrix(csvText);
  if (matrix.length === 0) {
    return { rows: [], headerError: null };
  }

  const firstRowNormalized = matrix[0].map((col) =>
    col
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
  );

  const findIndex = (candidates: string[]) =>
    firstRowNormalized.findIndex((h) => candidates.includes(h));

  let orgIdx = findIndex([
    'organization_name',
    'organization',
    'organisation_name',
    'organisation',
    'member_organization',
    'club',
    'entity',
  ]);
  let catIdx = findIndex(['organization_category', 'category', 'type', 'group']);
  let nameIdx = findIndex([
    'full_name',
    'representative',
    'delegate_name',
    'delegate',
    'name',
    'contact_name',
  ]);
  let phoneIdx = findIndex([
    'phone',
    'phone_e164',
    'phone_number',
    'mobile',
    'whatsapp',
    'contact',
    'telephone',
  ]);

  const hasHeader = orgIdx !== -1 || nameIdx !== -1 || catIdx !== -1;
  const startRow = hasHeader ? 1 : 0;

  if (!hasHeader) {
    if (matrix[0].length < 3) {
      return {
        rows: [],
        headerError:
          'CSV must include columns: organization_name, organization_category, full_name, phone (optional).',
      };
    }
    orgIdx = 0;
    catIdx = 1;
    nameIdx = 2;
    phoneIdx = matrix[0].length >= 4 ? 3 : -1;
  } else if (orgIdx === -1 || catIdx === -1 || nameIdx === -1) {
    return {
      rows: [],
      headerError:
        'Missing required CSV headers. Include organization_name, organization_category, full_name, and optional phone.',
    };
  }

  const seenOrgs = new Set<string>();
  const seenPhones = new Set<string>();
  const parsedRows: ParsedDelegateCsvRow[] = [];

  for (let i = startRow; i < matrix.length; i += 1) {
    const cols = matrix[i];
    const rowNumber = i + 1;
    const organizationName = (cols[orgIdx] ?? '').trim();
    const rawCategory = (cols[catIdx] ?? '').trim();
    const fullName = (cols[nameIdx] ?? '').trim();
    const rawPhone = phoneIdx >= 0 ? (cols[phoneIdx] ?? '').trim() : '';

    const errors: string[] = [];
    const warnings: string[] = [];

    if (organizationName.length < 2) {
      errors.push('Organization name is required (min 2 chars).');
    } else {
      const orgKey = organizationName.toLowerCase();
      if (existingOrgNamesLower.has(orgKey)) {
        errors.push('Organization already exists in this election.');
      } else if (seenOrgs.has(orgKey)) {
        errors.push('Duplicate organization name in CSV.');
      } else {
        seenOrgs.add(orgKey);
      }
    }

    const organizationCategory = normalizeOrganizationCategoryInput(rawCategory);
    if (!organizationCategory) {
      errors.push(
        `Invalid category "${rawCategory || '(blank)'}". Use club, school_corporate, regional_association, or standing_committee.`
      );
    }

    if (fullName.length < 2) {
      errors.push('Representative full name is required (min 2 chars).');
    }

    let normalizedPhone: string | null = null;
    if (!rawPhone) {
      warnings.push('No phone number — access code issuance will wait until added.');
    } else {
      normalizedPhone = normalizePhoneE164(rawPhone);
      if (!normalizedPhone) {
        errors.push(`Invalid phone "${rawPhone}". Use Sierra Leone (076...) or E.164 (+232...).`);
      } else if (existingPhones.has(normalizedPhone)) {
        errors.push(`Phone ${formatPhoneDisplay(normalizedPhone)} already belongs to an existing delegate.`);
      } else if (seenPhones.has(normalizedPhone)) {
        errors.push(`Duplicate phone ${formatPhoneDisplay(normalizedPhone)} in CSV.`);
      } else {
        seenPhones.add(normalizedPhone);
      }
    }

    parsedRows.push({
      rowNumber,
      organizationName,
      organizationCategory,
      rawCategory,
      fullName,
      rawPhone,
      normalizedPhone,
      errors,
      warnings,
    });
  }

  return { rows: parsedRows, headerError: null };
}

export function toBulkImportPayloadInputs(
  rows: ParsedDelegateCsvRow[]
): BulkImportDelegateInput[] {
  return rows
    .filter((r) => r.errors.length === 0 && r.organizationCategory !== null)
    .map((r) => ({
      organizationName: r.organizationName,
      organizationCategory: r.organizationCategory as OrganizationCategory,
      fullName: r.fullName,
      phone: r.normalizedPhone,
    }));
}

// ============================================================================
// One-Time Plaintext Code Distribution Helpers (WhatsApp, CSV, Print)
// ============================================================================

export function buildWhatsAppInviteMessage(
  item: IssuedAccessCodeItem,
  electionTitle: string,
  voteUrl: string
): string {
  const formattedPhone = formatPhoneDisplay(item.phoneE164);
  if (item.purpose === 'pin_reset') {
    return [
      `Hello ${item.fullName} (${item.organizationName}),`,
      '',
      `Here is your one-time PIN Recovery Code for the ${electionTitle}:`,
      `Portal: ${voteUrl}`,
      `Phone: ${formattedPhone}`,
      `One-Time Code: ${item.accessCode}`,
      '',
      'Open the link, choose "Access Code", enter your phone number and this code, and set a new private 6-digit Voting PIN. Your existing accreditation remains preserved.',
      'Do not share this code with anyone.',
    ].join('\n');
  }

  return [
    `Hello ${item.fullName} (${item.organizationName}),`,
    '',
    `You are invited to complete Delegate Accreditation for the ${electionTitle} (Sierra Leone Aquatics).`,
    `Portal: ${voteUrl}`,
    `Registered Phone: ${formattedPhone}`,
    `One-Time Access Code: ${item.accessCode}`,
    '',
    'Steps:',
    '1. Open the voting link in Chrome or Safari.',
    '2. Enter your phone number and access code, then upload your Government ID and a live selfie.',
    '3. Wait for two Electoral Officers to verify your identity.',
    '4. Once approved, sign back in with this same code to create your private 6-digit Voting PIN.',
    '',
    'Keep this code confidential. It stays active until you create your Voting PIN after verification.',
  ].join('\n');
}

export function buildWhatsAppDirectUrl(phoneE164: string, message: string): string {
  const digitsOnly = phoneE164.replace(/[^0-9]/g, '');
  return `https://wa.me/${digitsOnly}?text=${encodeURIComponent(message)}`;
}

function escapeCsvCell(value: string, allowLeadingPlus = false): string {
  const safe =
    !allowLeadingPlus && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  const escaped = safe.replace(/"/g, '""');
  return `"${escaped}"`;
}

export function exportIssuedCodesCsv(
  items: IssuedAccessCodeItem[],
  electionSlug: string,
  voteUrl: string
): void {
  const headers = [
    'Organization',
    'Category',
    'Representative',
    'Phone (E.164)',
    'Formatted Phone',
    'One-Time Access Code',
    'Purpose',
    'Voting Portal URL',
    'Issued At (UTC)',
  ];

  const lines = [
    headers.map((h) => escapeCsvCell(h)).join(','),
    ...items.map((item) =>
      [
        escapeCsvCell(item.organizationName),
        escapeCsvCell(item.organizationCategory),
        escapeCsvCell(item.fullName),
        escapeCsvCell(item.phoneE164, true),
        escapeCsvCell(formatPhoneDisplay(item.phoneE164), true),
        escapeCsvCell(item.accessCode),
        escapeCsvCell(item.purpose === 'pin_reset' ? 'PIN Reset' : 'Initial Onboarding'),
        escapeCsvCell(voteUrl),
        escapeCsvCell(formatDateTimeUtc(item.issuedAt)),
      ].join(',')
    ),
  ];

  const blob = new Blob([lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `sla-election-codes-${electionSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function printIssuedCodeSlips(
  items: IssuedAccessCodeItem[],
  electionTitle: string,
  voteUrl: string
): void {
  const win = window.open('', '_blank', 'noopener,noreferrer,width=900,height=720');
  if (!win) {
    return;
  }

  const slipsHtml = items
    .map(
      (item) => `
      <div class="slip">
        <div class="slip-header">
          <div>
            <div class="eyebrow">Sierra Leone Aquatics · Confidential Delegate Credential</div>
            <h2>${escapeHtml(electionTitle)}</h2>
          </div>
          <span class="tag">${item.purpose === 'pin_reset' ? 'PIN RESET CODE' : 'ONBOARDING CODE'}</span>
        </div>
        <div class="meta-grid">
          <div><span class="label">Organization</span><strong>${escapeHtml(item.organizationName)}</strong></div>
          <div><span class="label">Representative</span><strong>${escapeHtml(item.fullName)}</strong></div>
          <div><span class="label">Registered Phone</span><strong>${escapeHtml(formatPhoneDisplay(item.phoneE164))}</strong></div>
          <div><span class="label">Portal URL</span><strong>${escapeHtml(voteUrl)}</strong></div>
        </div>
        <div class="code-box">
          <div class="label">One-Time Access Code</div>
          <div class="code">${escapeHtml(item.accessCode)}</div>
          <div class="hint">Keep confidential. Expires once you set your 6-digit Voting PIN after 2/2 identity verification.</div>
        </div>
      </div>`
    )
    .join('');

  win.document.open();
  win.document.write(`<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Delegate Access Code Slips — ${escapeHtml(electionTitle)}</title>
  <style>
    * { box-sizing: border-box; }
    body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #0f172a; margin: 24px; background: #fff; }
    .notice { background: #fff7ed; border: 1px solid #fdba74; color: #9a3412; padding: 12px 16px; border-radius: 10px; font-size: 12px; margin-bottom: 20px; }
    .slip { border: 1px solid #cbd5e1; border-radius: 12px; padding: 18px 20px; margin-bottom: 18px; page-break-inside: avoid; }
    .slip-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; border-bottom: 1px solid #e2e8f0; padding-bottom: 10px; margin-bottom: 12px; }
    .eyebrow { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; font-weight: 700; color: #005FB3; }
    h2 { margin: 4px 0 0; font-size: 15px; }
    .tag { font-size: 10px; font-weight: 700; padding: 4px 8px; border-radius: 999px; background: #e6f0ff; color: #004A8F; white-space: nowrap; }
    .meta-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 18px; margin-bottom: 14px; font-size: 12px; }
    .label { display: block; font-size: 10px; text-transform: uppercase; letter-spacing: 0.06em; color: #64748b; margin-bottom: 2px; font-weight: 600; }
    .code-box { background: #f8fafc; border: 1.5px dashed #94a3b8; border-radius: 10px; padding: 12px 16px; text-align: center; }
    .code { font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace; font-size: 24px; font-weight: 800; letter-spacing: 0.18em; color: #0f172a; margin: 4px 0; }
    .hint { font-size: 11px; color: #475569; }
    @media print { .notice { display: none; } body { margin: 10mm; } }
  </style>
</head>
<body>
  <div class="notice"><strong>Confidential:</strong> Distribute each slip privately to its named delegate. Destroy unused paper copies after accreditation.</div>
  ${slipsHtml}
  <script>window.onload = function() { window.print(); };</script>
</body>
</html>`);
  win.document.close();
}

// ============================================================================
// Audit Log Formatters
// ============================================================================

export function formatAuditActionMeta(action: string): {
  label: string;
  variant: BadgeVariant;
} {
  const normalized = action.toLowerCase();
  if (normalized.includes('certif') || normalized.includes('publish')) {
    return { label: humanizeAction(action), variant: 'success' };
  }
  if (
    normalized.includes('reject') ||
    normalized.includes('cancel') ||
    normalized.includes('delete') ||
    normalized.includes('purge') ||
    normalized.includes('lock') ||
    normalized.includes('failed')
  ) {
    return { label: humanizeAction(action), variant: 'danger' };
  }
  if (
    normalized.includes('propose') ||
    normalized.includes('freeze') ||
    normalized.includes('close') ||
    normalized.includes('regenerate') ||
    normalized.includes('reset')
  ) {
    return { label: humanizeAction(action), variant: 'warning' };
  }
  if (
    normalized.includes('approve') ||
    normalized.includes('confirm') ||
    normalized.includes('open') ||
    normalized.includes('generate') ||
    normalized.includes('kyc')
  ) {
    return { label: humanizeAction(action), variant: 'info' };
  }
  return { label: humanizeAction(action), variant: 'neutral' };
}

function humanizeAction(action: string): string {
  return action
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

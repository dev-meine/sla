const E164_REGEX = /^\+[1-9][0-9]{7,14}$/;
const SIERRA_LEONE_LOCAL_9_REGEX = /^0([1-9][0-9]{7})$/;
const SIERRA_LEONE_LOCAL_8_REGEX = /^([1-9][0-9]{7})$/;
const SIERRA_LEONE_INTL_REGEX = /^2320?([1-9][0-9]{7})$/;

/**
 * Canonical phone normalizer shared with Edge Function validation rules.
 *
 * Accepts:
 * - Sierra Leone local formats: "076 10 02 46", "76100246", "23276100246", "+232 076 10 02 46"
 * - International E.164 formats: "+44 7700 900123", "0044 7700 900123", "+1 (202) 555-0199"
 *
 * Returns strict E.164 ("+23276100246") or null if invalid/empty.
 */
export function normalizePhoneE164(rawInput: string | null | undefined): string | null {
  if (typeof rawInput !== 'string') {
    return null;
  }

  const trimmed = rawInput.trim();
  if (!trimmed) {
    return null;
  }

  // Strip common formatting punctuation while preserving a leading '+'
  let cleaned = trimmed.replace(/[\s\-().\u00A0]/g, '');

  // Reject unexpected characters (letters, extra symbols)
  if (!/^\+?[0-9]+$/.test(cleaned)) {
    return null;
  }

  // Convert international dialing prefix 00 -> +
  if (cleaned.startsWith('00')) {
    cleaned = `+${cleaned.slice(2)}`;
  }

  if (cleaned.startsWith('+')) {
    const digitsAfterPlus = cleaned.slice(1);
    const slMatch = SIERRA_LEONE_INTL_REGEX.exec(digitsAfterPlus);
    if (slMatch) {
      return `+232${slMatch[1]}`;
    }
    const candidate = `+${digitsAfterPlus}`;
    return E164_REGEX.test(candidate) ? candidate : null;
  }

  // No leading '+': check Sierra Leone formats first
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

  // Fallback for bare international digits (10-15 digits starting with 1-9)
  if (/^[1-9][0-9]{9,14}$/.test(cleaned)) {
    const candidate = `+${cleaned}`;
    return E164_REGEX.test(candidate) ? candidate : null;
  }

  return null;
}

export function isValidPhoneE164(value: string | null | undefined): boolean {
  return typeof value === 'string' && E164_REGEX.test(value);
}

/**
 * Formats an E.164 (or raw) phone number for human-friendly display.
 * Sierra Leone numbers render as "+232 76 100 246".
 */
export function formatPhoneDisplay(rawInput: string | null | undefined): string {
  if (!rawInput) {
    return '';
  }

  const normalized = normalizePhoneE164(rawInput);
  if (!normalized) {
    return rawInput.trim();
  }

  // Sierra Leone: +232 XX XXX XXX
  if (normalized.startsWith('+232') && normalized.length === 12) {
    const local = normalized.slice(4);
    return `+232 ${local.slice(0, 2)} ${local.slice(2, 5)} ${local.slice(5)}`;
  }

  // NANP (+1): +1 (XXX) XXX-XXXX
  if (normalized.startsWith('+1') && normalized.length === 12) {
    const local = normalized.slice(2);
    return `+1 (${local.slice(0, 3)}) ${local.slice(3, 6)}-${local.slice(6)}`;
  }

  // Generic international grouping: +CC XXX XXX XXXX
  const match = /^(\+[1-9][0-9]{1,2})([0-9]+)$/.exec(normalized);
  if (!match) {
    return normalized;
  }
  const [, cc, rest] = match;
  const groups = rest.match(/.{1,3}/g) ?? [rest];
  return `${cc} ${groups.join(' ')}`;
}

/**
 * Masks an E.164 phone number for privacy-conscious UI readouts (e.g. "+232 •• ••• 246").
 */
export function maskPhoneDisplay(rawInput: string | null | undefined): string {
  const normalized = normalizePhoneE164(rawInput);
  if (!normalized) {
    return '';
  }

  const last3 = normalized.slice(-3);
  if (normalized.startsWith('+232') && normalized.length === 12) {
    return `+232 •• ••• ${last3}`;
  }
  return `${normalized.slice(0, 3)} ••••• ${last3}`;
}

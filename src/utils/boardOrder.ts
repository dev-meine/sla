export interface OrderableBoardMember {
  name: string;
  position: string;
  display_order?: number | null;
}

/**
 * Official Sierra Leone Aquatics Executive Board protocol order:
 * 1. President
 * 2. Vice President
 * 3. Secretary General
 * 4. Assistant Secretary General
 * 5. Treasurer
 * 6. Women's Representative
 * 7. Public Relations Officers (PRO I, PRO II, PRO III)
 * 8. Executive / Ex-Officio Members
 * 9. Appointed Congress Representatives & Assistants (European/Americas Rep, Media Assistant)
 * 10. Honorary President
 * 11. Appointed Technical & Medical Staff (Technical Director, Team Medic)
 */
export function getExecutiveProtocolRank(member: OrderableBoardMember): number {
  const pos = (member.position || '').toLowerCase().trim();

  // Honorary President sits after elected executive officers
  if (pos.includes('honorary')) {
    return 90;
  }

  // Vice President (must check before President)
  if (
    (pos.includes('vice') && pos.includes('president')) ||
    /\bvp\b/.test(pos)
  ) {
    return 20;
  }

  // President
  if (pos.includes('president')) {
    return 10;
  }

  // Assistant / Deputy Secretary General (must check before Secretary General)
  if (
    (pos.includes('asst') || pos.includes('assistant') || pos.includes('deputy')) &&
    pos.includes('secretary')
  ) {
    return 40;
  }

  // Secretary General
  if (pos.includes('secretary')) {
    return 30;
  }

  // Treasurer
  if (pos.includes('treasurer')) {
    return 50;
  }

  // Women's Representative
  if (pos.includes('women')) {
    return 60;
  }

  // Public Relations Officers (check III/3 before II/2 before I/1)
  if (
    pos.includes('public') ||
    pos.includes('publice') ||
    pos.includes('relations') ||
    /\bpro\s*[123]?\b/.test(pos)
  ) {
    if (/\b(iii|3)\b/.test(pos) || /\bpro\s*3\b/.test(pos)) {
      return 72;
    }
    if (/\b(ii|2)\b/.test(pos) || /\bpro\s*2\b/.test(pos)) {
      return 71;
    }
    if (/\b(i|1)\b/.test(pos) || /\bpro\s*1\b/.test(pos)) {
      return 70;
    }
    return 73;
  }

  // Executive / Ex-Officio Members
  if (pos.includes('member') || pos.includes('ex-officio') || pos.includes('ex officio')) {
    return 80;
  }

  // Congress-Appointed Regional Representatives & Media Assistant
  if (pos.includes('european')) {
    return 85;
  }
  if (pos.includes('americas')) {
    return 86;
  }
  if (pos.includes('media')) {
    return 88;
  }

  // Appointed Technical & Medical Officials
  if (pos.includes('technical')) {
    return 95;
  }
  if (pos.includes('medic') || pos.includes('medical')) {
    return 96;
  }

  return 100;
}

export function sortBoardMembers<T extends OrderableBoardMember>(members: T[]): T[] {
  return [...members].sort((a, b) => {
    const aCustom = typeof a.display_order === 'number' && !Number.isNaN(a.display_order);
    const bCustom = typeof b.display_order === 'number' && !Number.isNaN(b.display_order);

    if (aCustom && bCustom && a.display_order !== b.display_order) {
      return (a.display_order as number) - (b.display_order as number);
    }
    if (aCustom && !bCustom) return -1;
    if (!aCustom && bCustom) return 1;

    const rankDiff = getExecutiveProtocolRank(a) - getExecutiveProtocolRank(b);
    if (rankDiff !== 0) return rankDiff;

    return a.name.localeCompare(b.name);
  });
}

/**
 * Which household member a browser capture belongs to (the loyalty extension, docs/loyalty-extension.md).
 *
 * The same program can be held by several members (Me and Spouse both have Membership Rewards), and a program page
 * often shows no member number. So the extension says whose page it is (`householdMemberId`, chosen in its popup), and
 * the server finds that member's account. What the page itself shows is a check, not the decision:
 *  - the member number's last digits, when they belong to another member's account of this program;
 *  - a greeting name ("Hi, Sam"), when it is the first name of exactly one other member.
 * Either one is a mismatch: nothing is saved until the member switches, or confirms the member they chose.
 */
import { norm } from './import';
import { RELATIONSHIP_LABELS } from './loyalty-import';

export interface HouseholdMemberRef {
  id: string;
  nickname: string;
  relationship: string;
  isPrimary: boolean;
}

/** "Me" for the account's own member; the relationship for the others ("Spouse"); the name when the role is Other. */
export function memberRole(m: Pick<HouseholdMemberRef, 'relationship' | 'isPrimary'>): string {
  if (m.isPrimary) return 'Me';
  return RELATIONSHIP_LABELS.find(([k]) => k === m.relationship)?.[1] ?? 'Other';
}

/** Last digits on the page and on the account match when one ends with the other (pages show 4, 5 or 6). */
export const digitsMatch = (page: string, account: string | null) => {
  if (!account) return false;
  const a = account.toUpperCase();
  const p = page.toUpperCase();
  return a.endsWith(p) || p.endsWith(a);
};

const firstName = (s: string) => norm(s).split(' ')[0] ?? '';

export interface Mismatch {
  /** the member the page appears to belong to */
  memberId: string;
  memberName: string;
  reason: string;
}

/**
 * Whether the page looks like another member's: by member number (strong), else by greeting name (weak).
 * Returns null when nothing on the page points elsewhere.
 */
export function memberMismatch(input: {
  selected: HouseholdMemberRef;
  members: HouseholdMemberRef[];
  /** this program's accounts in the household */
  accounts: Array<{ profileId: string; accountLast4: string | null; balance?: number }>;
  /** the balance the page shows */
  pageBalance?: number | null;
  programName: string;
  pageDigits?: string | null;
  detectedName?: string | null;
}): Mismatch | null {
  const { selected, members, accounts, programName } = input;
  const byId = new Map(members.map((m) => [m.id, m]));
  if (input.pageDigits) {
    const owners = new Set(accounts.filter((a) => digitsMatch(input.pageDigits as string, a.accountLast4)).map((a) => a.profileId));
    if (owners.size && !owners.has(selected.id)) {
      const other = owners.size === 1 ? byId.get([...owners][0]) : undefined;
      if (other) return { memberId: other.id, memberName: other.nickname, reason: `This page shows member number …${input.pageDigits.slice(-4)}, which is ${other.nickname}'s ${programName} account, not ${selected.nickname}'s.` };
    }
    // the number is the chosen member's (or nobody's yet): the page is theirs
    return null;
  }
  const name = input.detectedName ? firstName(input.detectedName) : '';
  if (name.length >= 2 && firstName(selected.nickname) !== name) {
    const others = members.filter((m) => m.id !== selected.id && firstName(m.nickname) === name);
    if (others.length === 1) return { memberId: others[0].id, memberName: others[0].nickname, reason: `This page greets ${input.detectedName}, which looks like ${others[0].nickname}, not ${selected.nickname}.` };
  }
  // no number and no name to go by: exactly another member's balance, and not the chosen member's, is most likely their page
  const shown = input.pageBalance;
  if (shown && shown >= 100) {
    const holders = new Set(accounts.filter((a) => a.balance === shown).map((a) => a.profileId));
    const own = accounts.filter((a) => a.profileId === selected.id && (a.balance ?? 0) > 0);
    const other = holders.size === 1 && own.length && !holders.has(selected.id) ? byId.get([...holders][0]) : undefined;
    if (other && firstName(selected.nickname) !== name) return { memberId: other.id, memberName: other.nickname, reason: `This page shows ${shown.toLocaleString('en-US')}, exactly ${other.nickname}'s ${programName} balance and not ${selected.nickname}'s.` };
  }
  return null;
}

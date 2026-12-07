/**
 * Whose e-mail is it? (docs/sync-orchestrator.md, "E-mail and household members"). A loyalty or card e-mail that
 * arrives at a household-wide address — the owner's forwarding address or a mailbox not assigned to one member — can
 * belong to any member who holds that program. This decides from what the message itself shows, strongest first:
 *  1. the member number or card digits, when they are exactly one member's account or card;
 *  2. the original recipient (To / Delivered-To / X-Original-To, or the "To:" line of a forwarded block), when it is
 *     exactly one member's e-mail address or alias;
 *  3. the greeting ("Dear Sam", "Hi Sam,"), when it is exactly one member's first name.
 * Anything else is left to the member (NEEDS_MEMBER). Pure; addresses are compared, never stored here.
 */

export interface MailMember {
  id: string;
  nickname: string;
  email: string | null;
  aliases: string[];
}

export interface MailEvidence {
  /** every recipient address the message carries (headers and forwarded blocks) */
  recipients: string[];
  /** the message text (only the top is read for a greeting) */
  text: string;
  /** members whose account or card matches the digits the message shows (empty when it shows none) */
  digitOwners: string[];
}

export interface MemberResolution {
  profileId: string | null;
  why: string;
}

const ADDRESS = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const NOT_NAMES = new Set(['member', 'members', 'guest', 'there', 'valued', 'customer', 'cardmember', 'card', 'traveler', 'traveller', 'friend', 'sir', 'madam', 'all', 'team']);
const first = (s: string) => s.trim().toLowerCase().split(/\s+/)[0] ?? '';
/** Gmail ignores dots and "+tags" in the local part */
export const canonicalAddress = (a: string) => {
  const [local, domain] = a.trim().toLowerCase().split('@');
  if (!domain) return a.trim().toLowerCase();
  const gmail = domain === 'gmail.com' || domain === 'googlemail.com';
  const l = local.split('+')[0];
  return `${gmail ? l.replace(/\./g, '') : l}@${gmail ? 'gmail.com' : domain}`;
};

/** Recipient addresses from header values and from forwarded blocks ("---------- Forwarded message ---------\nTo: …"). */
export function mailRecipients(headerValues: string[], text: string): string[] {
  const out = new Set<string>();
  for (const v of headerValues) for (const m of v.matchAll(ADDRESS)) out.add(canonicalAddress(m[0]));
  for (const m of text.slice(0, 6_000).matchAll(/^\s*>?\s*(?:To|Delivered-To|Original-To)\s*:\s*(.+)$/gim)) for (const a of m[1].matchAll(ADDRESS)) out.add(canonicalAddress(a[0]));
  return [...out];
}

/** The first name the message greets, from its top: "Dear Sam", "Hi Sam,", "Hello, Sam", "Sam, your points…". */
export function greetingName(text: string): string | null {
  const top = text.slice(0, 1_500);
  const re = /(?:^|\n|\b)(?:Dear|Hi|Hello|Hey|Good (?:morning|afternoon|evening))\s*,?\s+([A-Z][A-Za-z'’-]{1,30})\b/g;
  for (let m = re.exec(top); m; m = re.exec(top)) if (!NOT_NAMES.has(m[1].toLowerCase())) return m[1];
  const lead = /^\s*([A-Z][a-z'’-]{1,30}),\s+(?:your|you|thank|thanks|welcome|here)/m.exec(top);
  return lead && !NOT_NAMES.has(lead[1].toLowerCase()) ? lead[1] : null;
}

export function resolveMailMember(members: MailMember[], e: MailEvidence): MemberResolution {
  if (members.length === 1) return { profileId: members[0].id, why: 'Only one household member.' };
  const owners = [...new Set(e.digitOwners)];
  if (owners.length === 1) return { profileId: owners[0], why: "The number in the message is this member's." };
  const rec = new Set(e.recipients.map(canonicalAddress));
  const byAddress = members.filter((m) => [m.email, ...m.aliases].filter((a): a is string => !!a).some((a) => rec.has(canonicalAddress(a))));
  if (byAddress.length === 1) return { profileId: byAddress[0].id, why: "Sent to this member's e-mail address." };
  const name = greetingName(e.text);
  if (name) {
    const byName = members.filter((m) => first(m.nickname) === name.toLowerCase());
    if (byName.length === 1) return { profileId: byName[0].id, why: `The message greets ${name}.` };
  }
  return { profileId: null, why: byAddress.length > 1 ? 'Sent to an address several members use.' : 'The message does not say which member it is for.' };
}

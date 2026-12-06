/** Household members, as both extensions' pickers show them (pure). */

export interface HouseholdMember {
  id: string;
  name: string;
  /** Me, Spouse, Partner, Child, Parent, Business Partner, Other */
  role: string;
  isPrimary: boolean;
}

/** "Alex (Me)", "Sam (Spouse)"; just the name when the role says nothing more. */
export const memberLabel = (m: Pick<HouseholdMember, 'name' | 'role'>) => (m.role === 'Other' || !m.role ? m.name : `${m.name} (${m.role})`);

/** The member to use: the one chosen before when still in the household, else the account's own member. */
export function pickMember(members: HouseholdMember[] | null | undefined, savedId: string | null | undefined): HouseholdMember | null {
  if (!members?.length) return null;
  return members.find((m) => m.id === savedId) ?? members.find((m) => m.isPrimary) ?? members[0];
}

/** Members from a server reply: only well-formed entries, names cut to 60 characters. */
export function cleanMembers(list: unknown): HouseholdMember[] {
  return (Array.isArray(list) ? list : [])
    .filter((m): m is HouseholdMember => !!m && typeof m === 'object' && typeof (m as HouseholdMember).id === 'string' && typeof (m as HouseholdMember).name === 'string')
    .map((m) => ({ id: m.id, name: m.name.slice(0, 60), role: typeof m.role === 'string' ? m.role : 'Other', isPrimary: m.isPrimary === true }));
}

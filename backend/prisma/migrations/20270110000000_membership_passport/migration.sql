-- Passports and the other trusted-traveler programs as memberships (the tracker's Program Type = Membership rows)
ALTER TYPE "MembershipKind" ADD VALUE IF NOT EXISTS 'NEXUS';
ALTER TYPE "MembershipKind" ADD VALUE IF NOT EXISTS 'SENTRI';
ALTER TYPE "MembershipKind" ADD VALUE IF NOT EXISTS 'PASSPORT';

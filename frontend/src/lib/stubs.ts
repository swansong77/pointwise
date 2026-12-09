/**
 * Legacy stub metadata map. All navigation stub tabs have been removed or promoted to live pages;
 * legacy URLs redirect directly to their canonical live destinations.
 */
export interface StubInfo {
  title: string;
  description: string;
  related: Array<{ href: string; label: string }>;
}

export const STUBS: Record<string, StubInfo> = {};

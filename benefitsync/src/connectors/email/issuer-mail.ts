/**
 * Issuer notices, parsed deterministically: a statement credit posted, an offer added, an offer's reward earned, an
 * enrollment confirmed. Rules are data (sender domains + generic wording) written against synthetic fixtures; none
 * is verified against real issuer mail, so a rule that does not match produces nothing rather than a guess.
 * Used for the member's mailbox (platform Gmail / Graph connectors) and for forwarded mail.
 */
import { createHash } from 'crypto';
import { gmailConnector as platformGmail, MailParser, outlookConnector as platformOutlook } from '../../platform/connectors/email/mailbox.connector';
import { Fetch } from '../../platform/connectors/sdk/http';
import { BenefitObservation, OfferProgram, RawRecord } from '../../core/types';

export interface IssuerMailRule {
  issuer: string;
  domains: string[];
  program: OfferProgram;
  verified: false;
}

export const ISSUER_MAIL: IssuerMailRule[] = [
  { issuer: 'AMEX', domains: ['americanexpress.com', 'aexp.com', 'welcome.americanexpress.com'], program: 'AMEX_OFFERS', verified: false },
  { issuer: 'CHASE', domains: ['chase.com', 'alertsp.chase.com'], program: 'CHASE_OFFERS', verified: false },
  { issuer: 'CITI', domains: ['citi.com', 'info6.citi.com'], program: 'CITI_MERCHANT_OFFERS', verified: false },
  { issuer: 'CAPITAL_ONE', domains: ['capitalone.com', 'notification.capitalone.com'], program: 'CAPITAL_ONE_OFFERS', verified: false },
  { issuer: 'BOA', domains: ['bankofamerica.com', 'ealerts.bankofamerica.com'], program: 'BANKAMERIDEALS', verified: false },
  { issuer: 'WELLS_FARGO', domains: ['wellsfargo.com', 'notify.wellsfargo.com'], program: 'WELLS_FARGO_DEALS', verified: false },
  { issuer: 'MOCK_ISSUER_API', domains: ['mockbank.test'], program: 'OTHER', verified: false },
];

const norm = (d: string) => d.toLowerCase().replace(/^www\./, '');
export function issuerForDomain(domain: string): IssuerMailRule | null {
  const d = norm(domain);
  let best: { r: IssuerMailRule; len: number } | null = null;
  for (const r of ISSUER_MAIL) for (const x of r.domains) if ((d === x || d.endsWith(`.${x}`)) && (!best || x.length > best.len)) best = { r, len: x.length };
  return best?.r ?? null;
}

const MONEY = '\\$\\s?(\\d{1,3}(?:,\\d{3})*(?:\\.\\d{2})?|\\d+(?:\\.\\d{2})?)';
const NAME = "([A-Z0-9][\\w&+'.\\- ]{1,40}?)";
const END = '(?=[.,;!\\n]|\\s+(?:has|was|have|on|to|for|is)\\b|$)';
const cents = (s: string) => Math.round(Number(s.replace(/,/g, '')) * 100);
const LAST4 = /(?:card|account)\s+(?:ending|ending in|ending with|that ends in)\s*(?:in\s*)?[-•*x ]*(\d{4,5})\b/i;

const CREDIT_RES = [new RegExp(`statement credit of ${MONEY}[^.\\n]{0,60}?\\b(?:for|from|at|toward)\\s+(?:your\\s+)?${NAME}${END}`, 'i'), new RegExp(`(?:a|your)\\s+${MONEY}\\s+${NAME}\\s+(?:statement )?credit (?:has been|was) (?:applied|posted|added)`, 'i')];
const OFFER_ADDED = new RegExp(`you(?:'ve| have)\\s+(?:successfully\\s+)?(?:added|saved|enrolled in)\\s+(?:an?|the|your)\\s+offer\\s+(?:for|at|from)\\s+${NAME}${END}`, 'i');
const OFFER_EARNED = new RegExp(`(?:you(?:'ve| have)|you)\\s+(?:earned|received|got)\\s+${MONEY}\\s+back[^.\\n]{0,40}?\\b(?:at|from|with)\\s+${NAME}${END}`, 'i');
const ENROLLED = new RegExp(`(?:you(?:'re| are) (?:now )?enrolled in|enrollment (?:in|for) )\\s*(?:the\\s+)?${NAME}\\s*(?:benefit|credit)?${END}`, 'i');

const key = (...p: string[]) => createHash('sha256').update(p.join('|')).digest('hex').slice(0, 24);

/** One message → observations. Unrelated mail produces nothing. */
export function parseIssuerMail(fromDomain: string, subject: string, text: string, observedAt: Date): BenefitObservation[] {
  const rule = issuerForDomain(fromDomain);
  if (!rule) return [];
  const body = `${subject}\n${text}`.replace(/ /g, ' ').slice(0, 20_000);
  const last4 = LAST4.exec(body)?.[1] ?? null;
  const base = { provider: rule.issuer, ruleConfidence: 70, observedAt };
  const out: BenefitObservation[] = [];
  for (const re of CREDIT_RES) {
    const m = re.exec(body);
    if (!m) continue;
    const [amount, merchant] = re === CREDIT_RES[0] ? [m[1], m[2]] : [m[1], m[2]];
    out.push({ ...base, rule: 'email:credit', entity: 'CREDIT', field: 'credit', value: { cardKey: null, last4, merchant: merchant.trim(), amountCents: cents(amount), postedAt: observedAt } });
    break;
  }
  const earned = OFFER_EARNED.exec(body);
  if (earned) {
    const merchant = earned[2].trim();
    out.push({ ...base, rule: 'email:offer-earned', entity: 'OFFER', field: 'offer', value: { cardKey: null, last4, program: rule.program, externalKey: `email:${key(rule.issuer, last4 ?? '', merchant.toLowerCase())}`, merchant, title: `${merchant} offer`, rewardCents: cents(earned[1]), state: 'USED' } });
  } else {
    const added = OFFER_ADDED.exec(body);
    if (added) {
      const merchant = added[1].trim();
      out.push({ ...base, rule: 'email:offer-added', entity: 'OFFER', field: 'offer', value: { cardKey: null, last4, program: rule.program, externalKey: `email:${key(rule.issuer, last4 ?? '', merchant.toLowerCase())}`, merchant, title: `${merchant} offer`, state: 'ADDED' } });
    }
  }
  const enr = ENROLLED.exec(body);
  if (enr) out.push({ ...base, rule: 'email:enrolled', entity: 'ENROLLMENT', field: 'enrollment', value: { cardKey: null, last4, name: enr[1].trim(), enrolled: true } });
  return out;
}

export const ISSUER_MAIL_PARSER: MailParser = {
  senderDomains: () => [...new Set(ISSUER_MAIL.flatMap((r) => r.domains.map(norm)))],
  normalize: (raw: RawRecord[]) => raw.flatMap((r) => (r.kind === 'EMAIL_TEXT' ? parseIssuerMail(String(r.data.fromDomain), String(r.data.subject ?? ''), String(r.data.text), r.observedAt) : [])),
};

const KINDS = ['CARD_BENEFITS', 'MERCHANT_OFFERS'];
export const gmailConnector = (id: string, secret: string, http: Fetch = fetch) => platformGmail(id, secret, ISSUER_MAIL_PARSER, KINDS, http);
export const outlookConnector = (id: string, secret: string, http: Fetch = fetch) => platformOutlook(id, secret, ISSUER_MAIL_PARSER, KINDS, http);

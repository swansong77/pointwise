# BenefitSync

A separate, multi-tenant service on [sync-platform](../sync-platform). It tracks card benefits: credits by reset period, statement credits, enrollment and how much of each credit is used. It also tracks merchant offers (available, added, used, expiring), and answers which card, benefit and offer a household should use.

It reads through four tiers:
- issuer API (OAuth);
- email (read-only Gmail or Outlook, plus forwarded mail);
- a browser reading the member's own pages, and adding offers only when the member approved each one;
- the member's own confirmation.

PointWise is one tenant, and it never signs in to an issuer itself.

- Architecture: [docs/benefitsync-architecture.md](../docs/benefitsync-architecture.md)
- Safety, including the rules for adding offers: [docs/benefitsync-safety.md](../docs/benefitsync-safety.md)
- Connectors: [docs/benefitsync-connector-sdk.md](../docs/benefitsync-connector-sdk.md)

```
npm test                  # engines (periods, matching, offers, optimize, recommend), mail rules, connectors vs the mock issuer
npm run test:integration  # Postgres (benefitsync_test): cards, credits, approved adds, CAPTCHA stops, scan, signed events
npm run platform:check    # src/platform matches sync-platform
node mock-site/server.js  # the fictional issuer, on :4299
```

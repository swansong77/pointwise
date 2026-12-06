/**
 * Chase pages as the Cards extension reads them, one element per line. Chase has no credit tracker page: the account
 * dashboard shows the cards, a Chase Offers carousel and the activity. Written from Chase's public layout; every
 * amount, merchant and card number is made up.
 */

export const CHASE_DASHBOARD = `
Accounts
Sapphire Reserve (...4321)
Current balance $1,234.56
Freedom Unlimited (...5678)
Current balance $210.00
Chase Offers
Corner Coffee Co
5% cash back
Example Outfitters
10% cash back
See all offers
Pending
Dec 5, 2026
UBER ONE CREDIT
-$9.99
Dec 4, 2026
FIXTURE BISTRO
$42.10
Recent activity
Dec 3, 2026
DOORDASH DASHPASS CREDIT
-$10.00
Dec 2, 2026
Payment Thank You - Web
-$500.00
Dec 1, 2026
TRAVEL CREDIT $50.00 CR
Nov 30, 2026
FIXTURE BOOKS
$18.00
`;

export const CHASE_OFFERS_PAGE = `
Accounts
Sapphire Reserve (...4321)
Freedom Unlimited (...5678)
Chase Offers
Freedom Unlimited (...5678)
All offers (3)
Corner Coffee Co
5% cash back
4d left
Hotel Example
$25 cash back on $250+
Expires 01/15/2027
Example Pharmacy
10% cash back
Expires 12/31/2026
`;

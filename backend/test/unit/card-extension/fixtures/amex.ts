/**
 * American Express pages as the Cards extension reads them (one element per line). The layout and wording follow a
 * real capture (Dec 2026); every amount used, spent or saved, the balances, card digits and member numbers are made up.
 */

export const AMEX_BENEFITS = `
Membership Rewards® Points 123,456
Platinum Card®••••31009
Benefits
Track Progress
Spend Progress (2)
Centurion Lounge Complimentary Guest Access
$3,150 spent
$71,850 To Go
Spend $75,000.00 in eligible purchases by Dec 31, 2026 to receive complimentary guest access to The Centurion Lounge through Jan 31, 2028.
View Details
Unlimited Delta Sky Club Access
10 of 10 Visits available through Jan 31, 2027.
$3,150 spent
$71,850 To Go
View Details
Credit Earned (6)
$300 Digital Entertainment Credit
Earned this Year: $250
$0 Earned Dec
$25 To Go
Receive up to $25 back each month on eligible purchases with participating providers.
View Details
$219 CLEAR+ Credit
$0 Earned
$219 To Go
Use your Card to pay for a CLEAR+ Membership and get up to $219 back per calendar year.
View Details
Walmart+ Monthly Membership Credit
Earned this Year: $116.55
$0 Earned Dec
Receive a monthly statement credit of $12.95 + applicable taxes for one Walmart+ monthly membership.
View Details
$400 Resy Credit
Earned this Year: $200
$0 Earned Oct - Dec
$100 To Go
Get up to $100 back quarterly on eligible purchases with U.S. Resy restaurants.
View Details
$300 lululemon Credit
Earned this Year: $150
$0 Earned Oct - Dec
$75 To Go
Get up to $75 back each quarter on eligible purchases at U.S. lululemon retail stores and online.
View Details
$120 Uber One Credit
$95 Earned
$25 To Go
Receive up to $120 in statement credits each calendar year when you pay for an auto-renewing Uber One membership.
View Details
Completed Benefits (6)
Airline Fee credit
Congratulations, you’ve received $200 of your Airline Fee credit benefit this year!
View Details
$600 Lodging Credit (formerly known as the $600 Hotel Credit)
Earned this Year: $300
$300 Earned Jul - Dec
Congratulations, you've received $300 of your Lodging Credit benefit this half of the year!
View Details
$200 Oura Ring Credit
Congratulations, you've received $200 of your Oura Ring credit benefit this year!
View Details
Marriott Bonvoy® Gold Elite Status
Marriott Bonvoy Number: - 1111
View Details
Hertz Gold+ President’s Circle Status
View Details
`;

export const AMEX_OFFERS = `
Platinum Card®••••31009
Amex Offers
Saved from Offers $40.00
Added to Card (20)
View All
Ooma - Internet Phone Service
Expires 12/11/26
Shop in France at Samaritaine Paris Pont-neuf
Expires 12/12/26
LensDirect
Expires 12/18/26
Perplexity AI Pro & Max Plans - Special Amex Offer
Expires 12/28/26
Explore Special Welcome Offer
Blue Business® Plus Card
Learn More
Earn 20,000 Bonus Points
Add an Additional Card Member
Learn More
American Express® Savings
Explore Now
Earn 35,000 Points
Business Checking
Learn More
You're Pre-Approved
Business Line of Credit
Learn More
Loans That Fit Your Lifestyle
Learn More
Travel More Confidently
Learn More
Recommended Offers
NEW
Nordstrom - Special Amex Offer
Spend $200 or more, earn $50 back
Expires 12/31/26
Add to Card
Teleflora
Spend $20 or more, earn $20 back, up to 10 times (total of $200).
Expires 1/15/27
Add to Card
Shake Shack
Earn 10% back on purchases, up to a total of $4
Expires 12/20/26
Add to Card
NEW
Moe's Southwest Grill
Earn 15% back on a single purchase, up to a total of $6
Expires 1/31/27
Add to Card
Tire Agent - Online Tire and Wheels
Earn 15% back on purchases
Expires 2/28/27
Add to Card
`;

/** The same page as Amex's inline elements give it when nothing separates them ("$0" "Earned" "Dec" → "$0EarnedDec"). */
export const AMEX_BENEFITS_GLUED = AMEX_BENEFITS.replace(/^\$([\d,.]+) (Earned|spent|To Go)(?: (.+))?$/gm, (_m, a: string, w: string, rest?: string) => `$${a}${w}${rest ?? ""}`).replace(/Earned this Year: \$/g, "Earned this Year:$");

import { accountDue, effectivePolicy, watchOutcome, WATCH_INTERVAL_MS } from '../../src/domain/sync-schedule';
import { confirmationLast4, findDates, kindOf, parseItinerary } from '../../src/domain/itinerary-email';

/** AwardWallet parity, Phase 4: update rules, Balance Watch, expiry rules, and confirmation e-mails (synthetic). */
const now = new Date('2026-12-07T12:00:00Z');
const H = 3_600_000;
const DAY = 24 * H;

describe('update rules', () => {
  const base = { nextRefreshAt: new Date(now.getTime() - H), now, backgroundUpdating: true, dontUpdate: false, archived: false, watching: false, lastObservedAt: new Date(now.getTime() - DAY) };
  it('archived and Don\'t update are never due', () => {
    expect(accountDue({ ...base, archived: true })).toEqual({ due: false, reason: 'OFF' });
    expect(accountDue({ ...base, dontUpdate: true, watching: true })).toEqual({ due: false, reason: 'OFF' });
  });
  it('a watch is checked every 4 hours, even with Background updating off', () => {
    expect(accountDue({ ...base, watching: true, backgroundUpdating: false })).toEqual({ due: true, reason: 'WATCH' });
    expect(accountDue({ ...base, watching: true, lastObservedAt: new Date(now.getTime() - WATCH_INTERVAL_MS + 60_000) }).due).toBe(false);
    expect(accountDue({ ...base, watching: true, lastObservedAt: null }).due).toBe(true);
  });
  it('Background updating off means only when asked; otherwise the schedule', () => {
    expect(accountDue({ ...base, backgroundUpdating: false })).toEqual({ due: false, reason: 'MANUAL_ONLY' });
    expect(accountDue(base)).toEqual({ due: true, reason: 'SCHEDULE' });
    expect(accountDue({ ...base, nextRefreshAt: new Date(now.getTime() + H) }).due).toBe(false);
  });
});

describe('Balance Watch', () => {
  const w = { baseline: 10_000, expected: 20_000, balance: 10_000, startedAt: new Date(now.getTime() - DAY), now };
  it('arrives at 95% of the expected points', () => {
    expect(watchOutcome({ ...w, balance: 29_000 })).toEqual({ state: 'ARRIVED', gained: 19_000 });
    expect(watchOutcome({ ...w, balance: 28_000 })).toEqual({ state: 'WAITING', gained: 18_000 });
  });
  it('without an expected amount, any increase', () => {
    expect(watchOutcome({ ...w, expected: null, balance: 10_001 }).state).toBe('ARRIVED');
    expect(watchOutcome({ ...w, expected: null }).state).toBe('WAITING');
  });
  it('times out after 30 days; no baseline never arrives', () => {
    expect(watchOutcome({ ...w, startedAt: new Date(now.getTime() - 30 * DAY) }).state).toBe('TIMED_OUT');
    expect(watchOutcome({ ...w, baseline: null, balance: 99_999 })).toEqual({ state: 'WAITING', gained: 0 });
  });
});

describe('expiry rules', () => {
  const program = { type: 'ACTIVITY' as const, months: 18, verified: false, source: 'general knowledge' };
  it("Don't expire, then the account's rule, then the program's", () => {
    expect(effectivePolicy({ doNotExpire: true, type: 'FIXED', months: 12 }, program)).toMatchObject({ type: 'NEVER', origin: 'DONT_EXPIRE', verified: true });
    expect(effectivePolicy({ doNotExpire: false, type: 'FIXED', months: 36 }, program)).toMatchObject({ type: 'FIXED', months: 36, origin: 'ACCOUNT', verified: true });
    expect(effectivePolicy({ doNotExpire: false, type: 'NEVER', months: 36 }, program)).toMatchObject({ type: 'NEVER', months: null });
    expect(effectivePolicy({ doNotExpire: false, type: null, months: null }, program)).toEqual({ ...program, origin: 'PROGRAM' });
  });
});

describe('confirmation e-mails', () => {
  it('reads a flight', () => {
    const p = parseItinerary(
      'email.united.com',
      'Your trip confirmation: SFO to EWR',
      'Thanks for booking.\nConfirmation number: K7QX2B\nFlight UA 1234\nDeparture: Jan 14, 2027 8:05 AM\nReturn: January 21, 2027\nSFO - EWR\nTotal paid: $86.40\nMiles used: 25,000 miles',
      now,
    )!;
    expect(p).toMatchObject({ kind: 'FLIGHT', origin: 'SFO', destination: 'EWR', confirmationLast4: 'QX2B', pointsUsed: 25_000, cashCents: 8640, title: 'Flight SFO → EWR' });
    expect(p.startAt.toISOString().slice(0, 10)).toBe('2027-01-14');
    expect(p.endAt!.toISOString().slice(0, 10)).toBe('2027-01-21');
  });

  it('reads a hotel stay', () => {
    const p = parseItinerary(
      'reservations.examplehotels.com',
      'Reservation confirmed',
      'Hotel: Harbor View Suites\nAddress: 1 Pier Rd, Portland\nCheck-in: 2027-03-02\nCheck-out: 2027-03-05\nReservation #: 88812345\n3 nights, room total $612.00',
      now,
    )!;
    expect(p).toMatchObject({ kind: 'HOTEL', provider: 'Examplehotels', title: 'Stay: Harbor View Suites', destination: '1 Pier Rd, Portland', confirmationLast4: '2345', cashCents: 61200 });
    expect(p.endAt!.toISOString().slice(0, 10)).toBe('2027-03-05');
  });

  it('reads a car rental, a train and a cruise', () => {
    const car = parseItinerary('rentals.example.com', 'Your car rental', 'Pick-up location: Denver Airport\nPick-up: 04/10/2027\nReturn: 04/14/2027\nVehicle: compact', now)!;
    expect(car).toMatchObject({ kind: 'CAR', origin: 'Denver Airport', title: 'Car rental: Example' });
    const train = parseItinerary('amtrak.example', 'Train ticket', 'Your Amtrak ticket\nDeparting from: Boston\nTo: New York\nDeparture date: 12 February 2027\nCoach seat', now)!;
    expect(train).toMatchObject({ kind: 'TRAIN', origin: 'Boston', destination: 'New York', title: 'Train Boston → New York' });
    const cruise = parseItinerary('cruises.example.com', 'Your cruise', 'Sailing date: Feb 3\nEmbark at Miami', now)!;
    expect(cruise.kind).toBe('CRUISE');
    expect(cruise.startAt.toISOString().slice(0, 10)).toBe('2027-02-03');
  });

  it('ignores mail that is not a booking or has no date', () => {
    expect(parseItinerary('news.example.com', 'Weekly deals', 'Save on flights this week!', now)).toBeNull();
    expect(parseItinerary('email.united.com', 'Flight SFO to EWR', 'Your flight SFO to EWR is booked.', now)).toBeNull();
  });

  it('drops an end before the start, and an unknown sender becomes its domain', () => {
    const p = parseItinerary('x', 'Flight booked', 'Flight AA 100 JFK to LAX\nDeparture: 2027-05-10\nArrival: 2027-05-01', now)!;
    expect(p.endAt).toBeNull();
    expect(p.provider).toBe('X');
    expect(parseItinerary('no-reply.bookings.example.org', 'Flight THE to AND', 'flight BA 1\nDeparture: 2027-05-10\nFrom: Here\nTo: There', now)).toMatchObject({ origin: 'Here', destination: 'There' });
  });

  it('kinds, dates and confirmation codes', () => {
    expect(kindOf('hello', 'nothing')).toBeNull();
    expect(findDates('on Feb 30, 2027 or 13/01/2027 or 2027-02-29', now)).toEqual([]);
    expect(findDates('Dec 1', now)[0].date.toISOString().slice(0, 10)).toBe('2027-12-01');
    expect(findDates('Dec 8', now)[0].date.toISOString().slice(0, 10)).toBe('2026-12-08');
    expect(confirmationLast4('Confirmation code: ABCDEF')).toBe('CDEF');
    expect(confirmationLast4('reservation is confirmed')).toBeNull();
    expect(confirmationLast4('no code here')).toBeNull();
  });
});

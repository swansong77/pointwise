/**
 * The share target (manifest.ts) is normally answered on the phone by the service worker (public/sw.js), which keeps the shared
 * statement on the device. This only runs when the worker was not ready yet (the first moments after installing): the file is not
 * read or kept, and Spending asks to share it again.
 */
const retry = () => new Response(null, { status: 303, headers: { Location: '/spending?shared=retry' } });

export function POST() {
  return retry();
}

export function GET() {
  return retry();
}

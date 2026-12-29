// Keeps the body-tracking library from reporting home.
//
// MediaPipe sends Google a usage report about once a minute: no pictures and
// no body points, but counts and timings of what it did. A camera standing in
// a living room should not be reporting anything to anyone, so those reports
// are stopped here, before they leave the phone. The library copes well: after
// one failed report it gives up sending them.
const REPORT_ADDRESS = /^https?:\/\/odml\.pa\.googleapis\.com\//i;

let blocked = 0;

export function isUsageReport(url: string): boolean {
  return REPORT_ADDRESS.test(url);
}

/** How many reports have been stopped so far. */
export function blockedReports(): number {
  return blocked;
}

export function blockUsageReports(): void {
  const real = window.fetch;
  if (typeof real !== 'function') return;
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    let url = '';
    try {
      url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    } catch {
      // Not something we can read an address from; let it through.
    }
    if (isUsageReport(url)) {
      blocked++;
      return Promise.resolve(new Response('', { status: 403, statusText: 'Blocked by Motion Arcade' }));
    }
    return real.call(window, input, init);
  };
}

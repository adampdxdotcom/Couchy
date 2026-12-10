/**
 * Shared fetch wrapper for Couchy API modules.
 * Sends session cookies, parses structured backend error payloads,
 * and broadcasts auth expiration events for the top-level auth gate.
 */
export async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const { headers: customHeaders, ...restOptions } = options || {};
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...restOptions,
    headers: {
      'Content-Type': 'application/json',
      'X-Requested-With': 'Couchy',
      ...(customHeaders as Record<string, string> | undefined),
    },
  });
  if (!res.ok) {
    let errMsg = `HTTP ${res.status}`;
    let errCode: string | undefined;
    try {
      const body = await res.json();
      if (body.error) errMsg = body.error;
      if (body.code) errCode = String(body.code);
    } catch {
      // ignore parse error
    }
    if (res.status === 401 && errCode === 'AUTH_REQUIRED' && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('couchy:auth-required'));
    }
    const err = new Error(errMsg) as Error & { code?: string; status?: number };
    err.code = errCode;
    err.status = res.status;
    throw err;
  }
  return res.json() as Promise<T>;
}

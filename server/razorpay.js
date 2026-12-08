// Minimal Razorpay Subscriptions client. Test-mode keys only for now.
const BASE = 'https://api.razorpay.com/v1/subscriptions';

export const isTestKey = (id) => /^rzp_test_[A-Za-z0-9]+$/.test(id);

export function razorpay(keyId, secret, fetchImpl = fetch) {
  if (!isTestKey(keyId)) throw new Error('Only Razorpay test keys (rzp_test_…) are accepted.');
  const call = async (path, body) => {
    const res = await fetchImpl(`${BASE}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        authorization: `Basic ${Buffer.from(`${keyId}:${secret}`).toString('base64')}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error?.description ?? `Razorpay returned ${res.status}`);
    return data;
  };
  const id = encodeURIComponent;
  return {
    fetch: (sub) => call(id(sub)),
    pause: (sub) => call(`${id(sub)}/pause`, { pause_at: 'now' }),
    resume: (sub) => call(`${id(sub)}/resume`, { resume_at: 'now' }),
  };
}

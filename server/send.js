// Sign-in codes by email (Resend) and SMS (MSG91). A channel exists only when its keys are set.
const post = async (url, headers, body, fetchImpl) => {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(10_000) });
  if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
  return res;
};

/** Plain email, or null when it is not configured. */
export const mailer = (env, fetchImpl = fetch) => (env.RESEND_API_KEY && env.EMAIL_FROM
  ? (to, subject, text) => post('https://api.resend.com/emails', { authorization: `Bearer ${env.RESEND_API_KEY}` },
    { from: env.EMAIL_FROM, to: [to], subject, text }, fetchImpl)
  : null);

export function senders(env, fetchImpl = fetch) {
  const out = {};
  if (env.RESEND_API_KEY && env.EMAIL_FROM) {
    out.email = (to, code) => mailer(env, fetchImpl)(to, `${code} is your Rukko code`, `Your sign-in code is ${code}. It works for 10 minutes.`);
  }
  if (env.MSG91_AUTH_KEY && env.MSG91_TEMPLATE_ID) {
    // The DLT-approved template must use the variable ##otp##.
    out.phone = async (to, code) => {
      const res = await post('https://control.msg91.com/api/v5/flow', { authkey: env.MSG91_AUTH_KEY },
        { template_id: env.MSG91_TEMPLATE_ID, recipients: [{ mobiles: to, otp: code }] }, fetchImpl);
      const data = await res.json();
      if (data.type !== 'success') throw new Error(`MSG91: ${data.message}`);
    };
  }
  return out;
}

/** Local testing only: print the code instead of sending it. */
export const consoleSenders = () => Object.fromEntries(['email', 'phone'].map((c) => [c, async (to, code) => console.log(`[test code] ${to}: ${code}`)]));

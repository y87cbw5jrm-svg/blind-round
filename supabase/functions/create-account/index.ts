// Creates an account that signs in with passkeys only: no email address, no password.
// It returns a one-time token; the page swaps it for a session and then registers a passkey.
// The account gets a placeholder address that can never receive mail (…@passkey.invalid).
// No imports: it calls Supabase Auth and the database over HTTP with the project's service key.

const LIMIT_PER_HOUR = 10; // new accounts per network address per hour
const LIMIT_ALL_PER_HOUR = 300; // new accounts per hour in total, in case addresses are spoofed

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

async function sha256(s: string) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const URL_ = Deno.env.get('SUPABASE_URL')!;
const KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || Deno.env.get('SUPABASE_INTERNAL_SECRET_KEY') || '';
const headers: Record<string, string> = { apikey: KEY, 'Content-Type': 'application/json' };
if (KEY.startsWith('eyJ')) headers.Authorization = `Bearer ${KEY}`;
const call = (path: string, method: string, body?: unknown) =>
  fetch(URL_ + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
  if (req.method !== 'POST') return json(405, { error: 'method_not_allowed' });
  if (!KEY) return json(500, { error: 'unavailable' });

  // Rate limit by a hash of the caller's address; the address itself is never stored.
  const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-real-ip') ||
    (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unknown';
  const slot = await call('/rest/v1/rpc/claim_account_slot', 'POST',
    { p_hash: await sha256(`${URL_}|${ip}`), p_per_ip: LIMIT_PER_HOUR, p_total: LIMIT_ALL_PER_HOUR });
  if (!slot.ok) return json(500, { error: 'unavailable' });
  if ((await slot.json()) !== true) return json(429, { error: 'too_many_accounts' });

  const email = `u-${crypto.randomUUID()}@passkey.invalid`;
  const made = await call('/auth/v1/admin/users', 'POST',
    { email, email_confirm: true, user_metadata: { passkey_only: true } });
  const user = made.ok ? await made.json() : null;
  if (!user || !user.id) {
    console.error('createUser failed', made.status, user ? '' : await made.text().catch(() => ''));
    return json(500, { error: 'create_failed' });
  }
  const link = await call('/auth/v1/admin/generate_link', 'POST', { type: 'magiclink', email });
  const l = link.ok ? await link.json() : null;
  const tokenHash = l && (l.hashed_token || (l.properties && l.properties.hashed_token));
  if (!tokenHash) {
    console.error('generate_link failed', link.status);
    await call(`/auth/v1/admin/users/${user.id}`, 'DELETE');
    return json(500, { error: 'create_failed' });
  }
  return json(200, { token_hash: tokenHash });
});

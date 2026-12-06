/* Sign-in: passkeys first, with a one-time email code for a person's first sign-in
   and for a device that has no passkey yet. A passkey can only be added while signed in. */
import { sb } from './db.js';

export const passkeysSupported = () =>
  typeof window !== 'undefined' && !!window.PublicKeyCredential && !!navigator.credentials;

export async function currentUser() {
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.user : null;
}

/** Calls fn(user) on sign-in and sign-out. Returns an unsubscribe function. */
export function onChange(fn) {
  const { data } = sb.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'INITIAL_SESSION' || event === 'USER_UPDATED') {
      // Run outside the auth lock: calling Supabase inside this callback can deadlock.
      setTimeout(() => fn(session ? session.user : null, event), 0);
    }
  });
  return () => data.subscription.unsubscribe();
}

export async function signInWithPasskey() {
  const { data, error } = await sb.auth.signInWithPasskey();
  if (error) throw error;
  return data.user;
}

export async function sendCode(email) {
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: true } });
  if (error) throw error;
}

export async function verifyCode(email, token) {
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
  return data.user;
}

export async function addPasskey() {
  const { data, error } = await sb.auth.registerPasskey();
  if (error) throw error;
  return data;
}
export async function listPasskeys() {
  const { data, error } = await sb.auth.passkey.list();
  if (error) throw error;
  return data || [];
}
export async function renamePasskey(passkeyId, friendlyName) {
  const { error } = await sb.auth.passkey.update({ passkeyId, friendlyName });
  if (error) throw error;
}
export async function deletePasskey(passkeyId) {
  const { error } = await sb.auth.passkey.delete({ passkeyId });
  if (error) throw error;
}

/** A name for a new passkey, such as "Safari on iPhone", so a person can tell their devices apart. */
export function deviceLabel() {
  const ua = navigator.userAgent || '';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  const br = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return [br, os].filter(Boolean).join(' on ') || 'Passkey';
}

export async function signOut() {
  const { error } = await sb.auth.signOut();
  if (error) throw error;
}

/** A sentence a person can act on, for any sign-in error. */
export function message(e, doing) {
  const code = (e && (e.code || (e.cause && e.cause.name) || e.name)) || '';
  const msg = String((e && e.message) || '');
  const causeName = e && e.cause && e.cause.name;
  if (code === 'ERROR_CEREMONY_ABORTED' || causeName === 'AbortError') return '';
  if (causeName === 'NotAllowedError' || /NotAllowedError|not allowed|timed out/i.test(msg)) {
    return doing === 'add'
      ? 'No passkey was created. You can try again any time.'
      : 'No passkey was used. If this device doesn’t have one for Blind Round yet, sign in with an email code.';
  }
  if (code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED' || causeName === 'InvalidStateError')
    return 'This device already has a passkey for your account.';
  if (code === 'webauthn_challenge_expired') return 'That took too long. Try again.';
  if (/Browser does not support WebAuthn/i.test(msg)) return 'This browser doesn’t support passkeys. Sign in with an email code instead.';
  if (code === 'ERROR_INVALID_DOMAIN' || code === 'ERROR_INVALID_RP_ID')
    return 'Passkeys aren’t set up for this web address. Sign in with an email code, and tell whoever runs this app.';
  if (code === 'passkey_not_found' || code === 'webauthn_credential_not_found' || /credential not found|passkey not found/i.test(msg))
    return 'That passkey isn’t linked to an account here any more. Sign in with an email code, then add a new one.';
  if (code === 'otp_expired' || /expired|invalid/i.test(msg) && doing === 'code')
    return 'That code didn’t work. Check it, or send a new one.';
  if (code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit' || e && e.status === 429)
    return 'Too many tries. Wait a minute, then try again.';
  if (code === 'email_address_invalid' || /invalid.*email|email.*invalid/i.test(msg)) return 'That email address doesn’t look right.';
  if (code === 'signup_disabled') return 'New sign-ups are turned off for this app. Ask whoever runs it to invite you.';
  if (/fetch|network/i.test(msg)) return 'Couldn’t reach the server. Check your connection and try again.';
  return msg ? `That didn’t work: ${msg}` : 'That didn’t work. Try again.';
}

/* Data layer: every read and write the app makes, over Supabase.
   The access rules live in the database (supabase/migrations); nothing here is trusted by it. */
import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

export const configured = !!(url && key);
export const sb = configured ? createClient(url, key) : null;

const MEETING_COLS = 'id, host, title, context, state, created_at, ended_at';

function check({ data, error }) {
  if (error) throw error;
  return data;
}

/* ---- profiles ---- */
export async function getName(uid) {
  const rows = check(await sb.from('profiles').select('name').eq('id', uid));
  return rows.length ? rows[0].name : '';
}
export async function saveName(uid, name) {
  check(await sb.from('profiles').upsert({ id: uid, name, updated_at: new Date().toISOString() }));
}
/** Names of people who share a meeting with you (the database hides everyone else). */
export async function names(ids) {
  if (!ids.length) return {};
  const rows = check(await sb.from('profiles').select('id, name').in('id', ids));
  return Object.fromEntries(rows.map(r => [r.id, r.name]));
}

/* ---- meetings ---- */
/** Meetings you host or have joined that are still running, newest first. */
export async function listMeetings() {
  return check(await sb.from('meetings').select(MEETING_COLS).is('ended_at', null)
    .order('created_at', { ascending: false }).limit(100));
}
export async function getMeeting(mid) {
  const rows = check(await sb.from('meetings').select(MEETING_COLS).eq('id', mid));
  return rows[0] || null;
}
export async function createMeeting(title, context, state) {
  return check(await sb.from('meetings').insert({ title, context, state }).select(MEETING_COLS).single());
}
/** Join from a link. False when there's no running meeting with that id. */
export async function joinMeeting(mid) {
  return check(await sb.rpc('join_meeting', { mid }));
}
/** Host only: deep-merges the patch into the meeting state and returns the new state. */
export async function patchMeeting(mid, patch) {
  return check(await sb.rpc('patch_meeting', { mid, patch }));
}
/** Host only: deletes every answer, shared and private, and marks the meeting ended. */
export async function endMeeting(mid) {
  check(await sb.rpc('end_meeting', { mid }));
}

/* ---- the room ---- */
export async function people(mid) {
  return check(await sb.from('participants').select('user_id, sealed, joined_at').eq('meeting_id', mid)
    .order('joined_at'));
}
export async function markSealed(mid, k) {
  check(await sb.rpc('mark_sealed', { mid, k }));
}

/* ---- answers ---- */
/** Your own sealed answers for a meeting; only you can read them. */
export async function getPrivate(mid, uid) {
  const rows = check(await sb.from('private_answers').select('data').eq('meeting_id', mid).eq('user_id', uid));
  return rows.length ? rows[0].data : null;
}
export async function savePrivate(mid, uid, data) {
  check(await sb.from('private_answers').upsert({ meeting_id: mid, user_id: uid, data, updated_at: new Date().toISOString() }));
}
/** The shared pool: no names, no times. */
export async function pool(mid) {
  // Sorted by the random id, so the order says nothing about who answered first.
  return check(await sb.from('answers').select('id, kind, body').eq('meeting_id', mid).order('id'));
}
/** Adds an answer to an open round. Sending the same id twice is fine. */
export async function postAnswer(mid, kind, id, body) {
  const { error } = await sb.from('answers').insert({ meeting_id: mid, id, kind, body });
  if (error && error.code !== '23505') throw error;
}

/* ---- team record ---- */
export async function results(host) {
  return check(await sb.from('results').select('meeting_id, title, question, r1, r2, outcome, n, scored_at')
    .eq('host', host).order('scored_at', { ascending: false }).limit(200));
}
export async function recordResult(mid, r) {
  check(await sb.rpc('record_result', {
    mid, p_title: r.title, p_question: r.q, p_r1: r.r1, p_r2: r.r2, p_outcome: r.out, p_n: r.n,
  }));
}

/* ---- live updates ----
   Realtime only delivers rows you're allowed to read. Each change triggers a refetch of
   that part (debounced), and callers also refetch on a timer in case an event is missed. */
let chanN = 0;
export function watch(specs, onChange, onStatus) {
  const ch = sb.channel('br-' + (++chanN) + '-' + Math.random().toString(36).slice(2, 8));
  for (const s of specs) {
    ch.on('postgres_changes', { event: s.event || '*', schema: 'public', table: s.table, ...(s.filter ? { filter: s.filter } : {}) },
      () => onChange(s.part));
  }
  ch.subscribe(status => { if (onStatus) onStatus(status); });
  return () => { sb.removeChannel(ch); };
}

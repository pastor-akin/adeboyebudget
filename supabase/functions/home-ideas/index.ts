// Meal ideas for Adeboye Home.
//   key  : the public key a phone needs to subscribe
//   test : sends one idea to the signed-in person's own phones
//   send : the scheduled one, to every phone (needs the cron secret)
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import { choose, ideas } from './ideas.ts';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const APP = 'https://pastor-akin.github.io/adeboyebudget/home/';
const cors = { 'Access-Control-Allow-Origin': 'https://pastor-akin.github.io', 'Access-Control-Allow-Headers': 'authorization, content-type, apikey, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
const must = <T>({ data, error }: { data: T; error: unknown }) => { if (error) throw error; return data; };

async function state() {
  const read = async () => must(await db.from('home_push_state').select('*').eq('id', 1).single());
  const s = await read();
  if (s.vapid_public) return s;
  const k = webpush.generateVAPIDKeys();  // made once, here, and kept only in the database
  must(await db.from('home_push_state').update({ vapid_public: k.publicKey, vapid_private: k.privateKey }).eq('id', 1).is('vapid_public', null).select('id'));
  return read();
}

async function deliver(s: any, subs: any[], msg: { title: string; body: string; place?: string }) {
  let sent = 0, failed = 0;
  for (const x of subs) {
    try {
      const r = webpush.generateRequestDetails({ endpoint: x.endpoint, keys: { p256dh: x.p256dh, auth: x.auth } }, JSON.stringify({ title: msg.title, body: msg.body, url: APP + (msg.place ? '?p=' + msg.place : '') }), {
        vapidDetails: { subject: APP, publicKey: s.vapid_public, privateKey: s.vapid_private }, TTL: 4 * 3600, contentEncoding: 'aes128gcm',
      });
      const res = await fetch(r.endpoint, { method: 'POST', headers: r.headers as Record<string, string>, body: r.body, signal: AbortSignal.timeout(10000) });
      if (res.ok) sent++;
      else { failed++; console.error('push', new URL(x.endpoint).host, res.status, (await res.text()).slice(0, 200)); }
      if (res.status === 404 || res.status === 410) await db.from('home_push_subs').delete().eq('endpoint', x.endpoint);  // phone turned it off
    } catch (e) { failed++; console.error('push', String(e)); }
  }
  return { sent, failed };
}

async function idea(recent: string[]) {
  const [items, places] = await Promise.all([db.from('home_items').select('*').gt('qty', 0), db.from('home_places').select('*').order('sort')]);
  return choose(ideas(must(items) as any, must(places) as any, new Date()), recent);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  try {
    const { action } = await req.json().catch(() => ({}));
    if (action === 'send') {
      const s = await state();
      if (req.headers.get('x-home-cron') !== s.cron_secret) return json({ error: 'Not allowed' }, 401);
      const pick = await idea(s.recent);
      if (!pick) return json({ sent: 0, reason: 'nothing to suggest' });
      const r = await deliver(s, must(await db.from('home_push_subs').select('*')) as any[], pick);
      if (r.sent) await db.from('home_push_state').update({ recent: [pick.key, ...s.recent].slice(0, 6) }).eq('id', 1);
      return json(r);
    }
    // Everything else needs someone from the household.
    const { data: { user } } = await db.auth.getUser((req.headers.get('authorization') ?? '').replace(/^Bearer /i, ''));
    const member = user && must(await db.from('home_members').select('user_id').eq('user_id', user.id).maybeSingle());
    if (!member) return json({ error: 'Not allowed' }, 401);
    const s = await state();
    if (action === 'key') return json({ key: s.vapid_public });
    if (action === 'test') {
      const subs = must(await db.from('home_push_subs').select('*').eq('user_id', user!.id)) as any[];
      return json(await deliver(s, subs, (await idea([])) ?? { title: 'Meal ideas are on', body: 'Once your kitchen is filled in, ideas will come from what you have.' }));
    }
    return json({ error: 'Unknown action' }, 400);
  } catch (e) { console.error(e); return json({ error: 'Something went wrong' }, 500); }
});

/* Battle.net for BiSbound: a Cloudflare Worker.
 *
 * BiSbound is a static site, so it can't keep a secret. This worker holds the keys and does two things: sign players
 * in with Battle.net, and read the gear a WoW: Forever character is wearing. Once a day it also deletes Battle.net data
 * that is past its expiry (see Clean-up below). Paste it into a Worker in the Cloudflare dashboard and set:
 *   BLIZZARD_CLIENT_ID        your client's ID from https://develop.battle.net/access/clients
 *   BLIZZARD_CLIENT_SECRET    that client's secret (add it as a Secret, not as plain text)
 *   FIREBASE_SERVICE_ACCOUNT  the JSON key file of a Google service account in the Firebase project, pasted whole
 *                             (add it as a Secret). It only signs sign-in tokens; the account needs no roles.
 *   FIREBASE_WEB_API_KEY      the apiKey from the site's firebase-config.js (plain text: it's public by design), for the
 *                             clean-up's sign-in
 *   ALLOWED_ORIGINS           optional: sites allowed to use it, comma-separated (default https://bisbound.com and
 *                             https://digifais.github.io, the old address, which GitHub forwards to bisbound.com)
 *   GUILD_NAME, GUILD_REGION  optional: the one guild this site is for (default High Grade Slackers, eu)
 *   OFFICER_RANK              optional: in-game ranks up to this number are officers on the site (default 1: rank 0 is
 *                             the guild master, rank 1 the officers). Higher ranks are members.
 * The Blizzard client needs this worker's /callback address as a redirect URL, e.g.
 * https://bis-tracker-bnet.digifais.workers.dev/callback
 *
 * Sign-in: GET /login?to=<page of the site>  sends the player to Battle.net. Battle.net sends them back to /callback,
 * which asks Blizzard who they are and returns them to the page as <page>#bnet=<token>, or <page>#bnet-error=<reason>
 * (denied, blizzard, not-configured or signing). The token is a Firebase custom token for the user "bnet-<Battle.net
 * account id>", with the BattleTag as the claim "battletag"; it is valid for 5 minutes.
 * With /login?to=<page>&chars=1 the player is also asked for their WoW profile, and the address back gets
 * &chars=<base64url JSON>: the account's WoW: Forever characters [{ n: first name, s: surname, r: region, l: level,
 * c: class, ra: race, f: 'H' or 'A' }], or &chars=- when Blizzard shared none (the WoW profile wasn't allowed).
 *
 * Guild check: BiSbound is for one guild. At sign-in the worker looks up the guild of the account's WoW: Forever
 * characters in GUILD_REGION (the 10 highest), and the guild's roster for their rank. The sign-in token always carries
 * the claim gc: 1 (checked). For a member of the guild it also carries guild (the guild's name), bis (owner for rank 0,
 * officer up to OFFICER_RANK, member below) and gchar (that character's name); when Battle.net didn't answer, gerr
 * (profile: no WoW profile shared, blizzard: no answer). firestore.rules only lets in sign-ins with the guild's name, for
 * 14 days. Battle.net only sees a guild change after the player logs out of the game.
 * GET /guild?region=eu&name=first-last  →  { name, id, guild: { name, id }, rank, members } for one character: to check
 * the setup (it's what the armory shows anyway). rank is null when the roster has no rank for it.
 *
 * Gear: GET /?region=eu&name=first-last, with the header Authorization: Bearer <Firebase ID token> of a player signed in
 * to BiSbound  →  { name, region, level, avatar, talents, items: [{ slot, id, name, quality, icon, enchants: [effect ids] }] }
 * level is the character's level from its profile; avatar is the address of its portrait (its head, as Blizzard renders
 * it); talents are its talent sets [{ active, trees: [{ name, points }] }] (dual spec: two sets). Each is null if
 * Blizzard has none.
 * quality is 0 (poor) to 5 (legendary); icon is the icon as Blizzard names it: a file name (e.g. inv_helmet_29), or for WoW: Forever the icon's number
 * (e.g. 133152, served at https://render.worldofwarcraft.com/icons/56/133152.jpg); null if Blizzard has none;
 * enchants are the permanent ones only (no weapon oils or other temporary ones).
 * Errors: 400 bad-request, 401 signin (no valid sign-in), 403 origin, 404 not-found (no such character, or its profile
 * isn't shared), 502 blizzard.
 *
 * Clean-up: Blizzard's API terms allow keeping Battle.net data 30 days at most. The site keeps a character's Battle.net
 * data in users/{uid}/bnet/{charId} with an expireAt (29 days after it was fetched) and deletes it itself when a player
 * opens the site. For players who don't come back, add a Cron Trigger to this worker (Settings -> Triggers -> Cron
 * Triggers, e.g. "0 4 * * *": every day at 04:00 UTC). It signs in to Firebase as the account "svc-bnet-cleanup" (claim
 * cleanup: true), which firestore.rules lets do two things only: list the bnet documents (their expireAt) and delete
 * the ones past it. It logs { seen, deleted, failed }; a run that fails shows as an error under the worker's past cron
 * events. It stays within the free plan's 50 requests a run: 6000 documents a day at most, the rest the next day.
 */

const REGIONS = ['us', 'eu', 'kr', 'tw'];
const SITE = 'https://bisbound.com/';
const CACHE_MS = 5 * 60 * 1000; // the same character again within 5 minutes is answered from memory
const NAME_PART = /^[\p{L}]{2,24}$/u;
const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };
// The guild this site is for: keep the name the same as in firestore.rules and firebase-config.js.
const GUILD = 'High Grade Slackers';
const GUILD_REGION = 'eu';
const GUILD_CHECKS = 10; // characters looked up at sign-in, highest level first: one request to Blizzard each

let token = null;        // { value, until } — one token per worker instance, renewed shortly before it expires
let signer = null;       // { email, key (a promise), project }: the service account that signs sign-in tokens
const recent = new Map(); // "region/name" → { at, status, body }
const icons = new Map();  // item id → icon file name: icons don't change, so each is asked for once per worker instance

export default {
  async fetch(req, env) {
    const allowed = String(env.ALLOWED_ORIGINS || 'https://bisbound.com,https://digifais.github.io').split(',').map(s => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

    // Sign-in pages are opened by the browser itself (no Origin header): they check the page they return to instead.
    const path = new URL(req.url).pathname;
    if (path === '/login' || path === '/callback') {
      if (req.method !== 'GET') return new Response(null, { status: 405 });
      return path === '/login' ? login(req, env, allowed) : callback(req, env, allowed);
    }

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'GET') return reply(405, { error: 'method' });
    if (!allowed.includes(origin)) return reply(403, { error: 'origin' });

    const q = new URL(req.url).searchParams;
    const region = String(q.get('region') || '').toLowerCase();
    const parts = String(q.get('name') || '').trim().toLowerCase().split(/[\s-]+/).filter(Boolean);
    if (!REGIONS.includes(region) || parts.length !== 2 || !parts.every(p => NAME_PART.test(p))) return reply(400, { error: 'bad-request' });
    const slug = parts.join('-');

    if (path === '/guild') {
      if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET) return reply(502, { error: 'blizzard', detail: 'not-configured' });
      const [st, out] = await guildLookup(env, region, slug);
      return reply(st, out);
    }
    // Gear only for players signed in to BiSbound: the site sends its Firebase sign-in along.
    if (!(await signedInUser(env, req))) return reply(401, { error: 'signin' });

    const key = `${region}/${slug}`;
    const hit = recent.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return reply(hit.status, hit.body);

    if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET) return reply(502, { error: 'blizzard', detail: 'not-configured' });
    let bearer, res;
    try { bearer = await getToken(env); } catch { return reply(502, { error: 'blizzard', detail: 'token' }); } // wrong ID or secret
    try {
      res = await fetch(`https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}/equipment`
        + `?namespace=profile-forever-${region}&locale=en_US`, { headers: { Authorization: `Bearer ${bearer}` } });
    } catch {
      return reply(502, { error: 'blizzard', detail: 'unreachable' });
    }
    let status, body;
    if (res.status === 404) { status = 404; body = { error: 'not-found' }; }
    else if (!res.ok) {
      if (res.status === 401) token = null; // a token Blizzard no longer accepts: get a new one next time
      return reply(502, { error: 'blizzard', status: res.status });
    } else {
      const data = await res.json();
      const worn = (data.equipped_items || []).filter(e => e && e.item && e.item.id);
      const [found, profile] = await Promise.all([Promise.all(worn.map(e => iconOf(e, region, bearer))), profileOf(data, region, slug, bearer)]);
      status = 200;
      body = {
        name: data.character && data.character.name || null,
        region,
        level: profile.level,
        avatar: profile.avatar,
        talents: profile.talents,
        items: worn.map((e, n) => ({
          slot: e.slot && e.slot.type || null,
          id: e.item.id,
          name: e.name || null,
          quality: e.quality && e.quality.type in QUALITY ? QUALITY[e.quality.type] : null,
          icon: found[n],
          enchants: (e.enchantments || []).filter(x => x && (!x.enchantment_slot || x.enchantment_slot.type === 'PERMANENT'))
            .map(x => x.enchantment_id).filter(Boolean),
        })),
      };
    }
    if (recent.size > 500) recent.clear();
    recent.set(key, { at: Date.now(), status, body });
    return reply(status, body);
  },

  // The Cron Trigger: delete Battle.net data past its expiry. A failed run throws, so it shows as an error under the
  // worker's past cron events (and in its logs).
  async scheduled(event, env) {
    let r;
    try { r = await cleanup(env); } catch (e) { console.log('bnet clean-up failed:', String((e && e.message) || e)); throw e; }
    console.log('bnet clean-up', JSON.stringify(r));
    if (r.failed) throw new Error(`bnet clean-up: ${r.failed} not deleted (${r.why})`);
  },
};

const CLEANUP_UID = 'svc-bnet-cleanup';
const PAGE = 300;
const PAGES = 20; // a page costs two requests (list, delete); Cloudflare's free plan allows 50 per run
async function cleanup(env) {
  if (!env.FIREBASE_SERVICE_ACCOUNT || !env.FIREBASE_WEB_API_KEY) throw new Error('not configured: FIREBASE_SERVICE_ACCOUNT and FIREBASE_WEB_API_KEY');
  // sign in as the clean-up account: a custom token, swapped for an ID token, which Firestore checks against firestore.rules
  const custom = await customToken(env, CLEANUP_UID, { cleanup: true });
  const si = await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(env.FIREBASE_WEB_API_KEY)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Referer: SITE }, // the web key may be limited to the site's address
    body: JSON.stringify({ token: custom, returnSecureToken: true }),
  });
  if (!si.ok) throw new Error(`sign-in ${si.status} ${(await si.text()).slice(0, 300)}`);
  const { idToken } = await si.json();
  if (!signer.project) throw new Error('no project_id in FIREBASE_SERVICE_ACCOUNT');
  const auth = { Authorization: `Bearer ${idToken}` };
  const docs = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(signer.project)}/databases/(default)/documents`;
  const now = Date.now();
  let after = null, seen = 0, deleted = 0, failed = 0, more = false, why = null;
  for (let n = 0; ; n++) {
    if (n === PAGES) { more = true; break; } // the rest tomorrow
    // every users/{uid}/bnet document, only its expireAt, a page at a time
    const query = {
      from: [{ collectionId: 'bnet', allDescendants: true }],
      select: { fields: [{ fieldPath: 'expireAt' }] },
      orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }],
      limit: PAGE,
      ...(after ? { startAt: { values: [{ referenceValue: after }], before: false } } : {}),
    };
    const res = await fetch(`${docs}:runQuery`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: query }) });
    if (!res.ok) throw new Error(`list ${res.status} ${(await res.text()).slice(0, 300)}`);
    const page = (await res.json()).map(x => x && x.document).filter(Boolean);
    seen += page.length;
    const gone = page.filter(d => Date.parse(((d.fields || {}).expireAt || {}).timestampValue || '') < now).map(d => d.name);
    if (gone.length) {
      // the page's expired ones in one request, all or none: if the rules refuse one (say its player opened the site
      // just now and it was refreshed), the page waits for the next run
      const cm = await fetch(`${docs}:commit`, { method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' }, body: JSON.stringify({ writes: gone.map(name => ({ delete: name })) }) });
      if (cm.ok) deleted += gone.length;
      else { failed += gone.length; why = `delete ${cm.status} ${(await cm.text()).slice(0, 300)}`; }
    }
    if (page.length < PAGE) break;
    after = page[page.length - 1].name;
  }
  return { seen, deleted, failed, ...(more ? { more } : {}), ...(why ? { why } : {}) };
}

// An item's icon, from the media link Blizzard puts on each item. The link is only followed to Blizzard's own API,
// because the token goes with it. Anything that goes wrong gives null: the gear still syncs, just without that icon.
async function iconOf(e, region, bearer) {
  const id = e.item.id;
  if (icons.has(id)) return icons.get(id);
  const url = blizzardUrl(e.media && e.media.key && e.media.key.href, region, '/data/wow/media/item/');
  if (!url) return null;
  try {
    const data = await blizzardJson(url, bearer);
    if (!data) return null;
    const asset = (data.assets || []).find(a => a && a.key === 'icon');
    const m = asset && /\/([a-z0-9_-]+)\.(?:jpg|png)$/i.exec(String(asset.value || ''));
    if (!m) return null;
    if (icons.size > 5000) icons.clear();
    icons.set(id, m[1].toLowerCase());
    return m[1].toLowerCase();
  } catch {
    return null;
  }
}

// Only Blizzard's own API gets the token: anything else, or a path outside the character API, isn't followed.
function blizzardUrl(href, region, path) {
  try {
    const url = new URL(href);
    return url.protocol === 'https:' && url.hostname === `${region}.api.blizzard.com` && url.pathname.startsWith(path) ? url : null;
  } catch { return null; }
}
async function blizzardJson(url, bearer) {
  try {
    const res = await fetch(url.href, { headers: { Authorization: `Bearer ${bearer}` } });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

// The character's level and portrait. The level is on its profile page (linked from the equipment page); the portrait
// on its character-media page, next to the equipment page or else linked from the profile. Only an image on Blizzard's
// render server is passed on. Anything that goes wrong gives null for that part.
async function profileOf(data, region, slug, bearer) {
  const base = `https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}`;
  const link = blizzardUrl(data.character && data.character.key && data.character.key.href, region, '/profile/wow/character/')
    || new URL(`${base}?namespace=profile-forever-${region}&locale=en_US`);
  const [summary, direct, specs] = await Promise.all([
    blizzardJson(link, bearer),
    blizzardJson(new URL(`${base}/character-media?namespace=profile-forever-${region}&locale=en_US`), bearer),
    blizzardJson(new URL(`${base}/specializations?namespace=profile-forever-${region}&locale=en_US`), bearer),
  ]);
  let media = direct;
  if (!media) {
    const m = summary && blizzardUrl(summary.media && summary.media.href, region, '/profile/wow/character/');
    media = m && await blizzardJson(m, bearer);
  }
  const level = summary && Number.isInteger(summary.level) && summary.level > 0 && summary.level <= 100 ? summary.level : null;
  const assets = media && Array.isArray(media.assets) ? media.assets : [];
  const pick = (assets.find(a => a && a.key === 'avatar') || {}).value || (media && media.avatar_url) || null; // avatar_url: the older shape
  let avatar = null;
  try {
    const url = new URL(pick);
    if (url.protocol === 'https:' && url.hostname === 'render.worldofwarcraft.com' && /\.(jpe?g|png)$/i.test(url.pathname)) avatar = url.href;
  } catch { /* no portrait */ }
  return { level, avatar, talents: talentsOf(specs) };
}

// Talent sets, small: which set is active and the points in each tree. Names come as text, or per language.
function talentsOf(d) {
  if (!d || !Array.isArray(d.specialization_groups)) return null;
  const word = v => (typeof v === 'string' ? v : v && typeof v === 'object' ? (typeof v.name === 'string' ? v.name : word(v.name)) || v.en_US || v.en_GB || null : null);
  const groups = d.specialization_groups.slice(0, 2).map(g => ({
    active: !!(g && g.is_active),
    trees: ((g && g.specializations) || []).slice(0, 3).map(x => ({
      name: String(word(x.specialization_name) || word(x.specialization) || '').slice(0, 30),
      points: Number.isInteger(x.spent_points) ? x.spent_points : (x.talents || []).reduce((n, t) => n + (Number(t && t.talent_rank) || 1), 0),
    })).filter(t => t.name),
  })).filter(g => g.trees.length);
  return groups.length ? groups : null;
}

async function getToken(env) {
  if (token && Date.now() < token.until) return token.value;
  const res = await fetch('https://oauth.battle.net/token', {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + btoa(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials',
  });
  if (!res.ok) throw new Error('token ' + res.status);
  const t = await res.json();
  token = { value: t.access_token, until: Date.now() + Math.max(60, (t.expires_in || 3600) - 300) * 1000 };
  return token.value;
}


/* ---------- sign in with Battle.net ---------- */
const SIGNIN_MS = 10 * 60 * 1000; // from clicking "Sign in" to coming back from Battle.net
const FIREBASE_AUD = 'https://identitytoolkit.googleapis.com/google.identity.identitytoolkit.v1.IdentityToolkit';
const COOKIE = 'bnet_signin';
const enc = s => new TextEncoder().encode(s);
const b64url = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), c => c.charCodeAt(0));
const callbackUrl = req => new URL('/callback', req.url).href;

// The page to go back to: only a page of one of the allowed sites.
function returnTo(raw, allowed) {
  try {
    const u = new URL(raw);
    if (!allowed.includes(u.origin)) return null;
    u.hash = '';
    return u.href;
  } catch { return null; }
}
const stateKey = env => crypto.subtle.importKey('raw', enc('bnet-signin-state:' + env.BLIZZARD_CLIENT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
const page = (status, text) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>BiSbound sign-in</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">${text}</body>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
const back = (to, hash) => new Response(null, { status: 302, headers: {
  Location: `${to}#${hash}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'Set-Cookie': `${COOKIE}=; Max-Age=0; Path=/callback; Secure; HttpOnly; SameSite=Lax`,
} });
const AGAIN = 'Go back to BiSbound and click "Sign in with Battle.net" again.';

// Step 1: off to Battle.net. The state carries the page to return to, signed so it can't be changed on the way, and a
// random number that must match a cookie in this browser: a sign-in can only finish in the browser that started it.
async function login(req, env, allowed) {
  const lq = new URL(req.url).searchParams;
  const to = returnTo(lq.get('to'), allowed);
  const chars = lq.get('chars') === '1';
  if (!to) return page(400, `This sign-in link doesn't come from BiSbound. ${AGAIN}`);
  if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET || !env.FIREBASE_SERVICE_ACCOUNT) return back(to, 'bnet-error=not-configured');
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const body = b64url(enc(JSON.stringify({ to, n: nonce, t: Date.now(), ...(chars ? { c: 1 } : {}) })));
  const sig = b64url(await crypto.subtle.sign('HMAC', await stateKey(env), enc(body)));
  const auth = new URL('https://oauth.battle.net/authorize');
  // the WoW profile always: the guild check needs the account's characters
  auth.search = new URLSearchParams({ response_type: 'code', client_id: env.BLIZZARD_CLIENT_ID, redirect_uri: callbackUrl(req), scope: 'openid wow.profile', state: `${body}.${sig}` });
  return new Response(null, { status: 302, headers: {
    Location: auth.href, 'Cache-Control': 'no-store',
    'Set-Cookie': `${COOKIE}=${nonce}; Max-Age=${SIGNIN_MS / 1000}; Path=/callback; Secure; HttpOnly; SameSite=Lax`,
  } });
}

// Step 2: back from Battle.net. Ask Blizzard who signed in, and send them back with a token for Firebase.
async function callback(req, env, allowed) {
  const q = new URL(req.url).searchParams;
  const [body, sig] = String(q.get('state') || '').split('.');
  let st = null;
  try {
    if (body && sig && await crypto.subtle.verify('HMAC', await stateKey(env), unb64(sig), enc(body))) st = JSON.parse(new TextDecoder().decode(unb64(body)));
  } catch { st = null; }
  const cookie = /(?:^|;\s*)bnet_signin=([\w-]+)/.exec(req.headers.get('Cookie') || '');
  const to = st && returnTo(st.to, allowed);
  if (!to || !cookie || cookie[1] !== st.n || !(Date.now() - st.t < SIGNIN_MS)) {
    return page(400, `This sign-in took too long, or was started in another browser. ${AGAIN}`);
  }
  if (q.get('error') || !q.get('code')) return back(to, 'bnet-error=denied'); // the player said no on Battle.net's page

  let who, access;
  try {
    const tr = await fetch('https://oauth.battle.net/token', {
      method: 'POST',
      headers: { Authorization: 'Basic ' + btoa(`${env.BLIZZARD_CLIENT_ID}:${env.BLIZZARD_CLIENT_SECRET}`), 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: callbackUrl(req) }),
    });
    if (!tr.ok) throw new Error('token ' + tr.status);
    access = (await tr.json()).access_token;
    const ur = await fetch('https://oauth.battle.net/userinfo', { headers: { Authorization: `Bearer ${access}` } });
    if (!ur.ok) throw new Error('userinfo ' + ur.status);
    who = await ur.json();
  } catch { return back(to, 'bnet-error=blizzard'); }
  const id = String(who && (who.id != null ? who.id : who.sub) || '');
  if (!/^\d{1,20}$/.test(id)) return back(to, 'bnet-error=blizzard');
  const tag = who && typeof who.battletag === 'string' && who.battletag.length <= 40 ? who.battletag : null;
  const list = await foreverChars(access);
  let gm;
  try { gm = await guildCheck(env, list); } catch (e) { console.log('guild check failed:', String((e && e.message) || e)); gm = { gerr: 'blizzard' }; }
  if (gm.gerr) console.log('guild check:', gm.gerr);
  let token;
  try { token = await customToken(env, 'bnet-' + id, { ...(tag ? { battletag: tag } : {}), gc: 1, ...gm }); } catch { return back(to, 'bnet-error=signing'); }
  if (!st.c) return back(to, 'bnet=' + token);
  const shown = list && list.map(({ h, id: _, ...c }) => c); // the links and ids were for the guild check only
  return back(to, `bnet=${token}&chars=${shown ? b64url(enc(JSON.stringify(shown))) : '-'}`);
}

// Is the player in the site's guild? Looks up the account's characters in the guild's region (highest level first) and
// the guild's roster for their rank. {} when not, { gerr } when Battle.net didn't answer, else the claims to add.
const sameName = (a, b) => typeof a === 'string' && a.trim().replace(/\s+/g, ' ').toLowerCase() === String(b).trim().replace(/\s+/g, ' ').toLowerCase();
const guildName = env => String(env.GUILD_NAME || GUILD).trim().replace(/\s+/g, ' '); // also the claim: must match firestore.rules exactly
const guildRegion = env => String(env.GUILD_REGION || GUILD_REGION).trim().toLowerCase();
async function guildCheck(env, list) {
  if (!list) return { gerr: 'profile' };
  const name = guildName(env), region = guildRegion(env);
  const officerRank = /^\d{1,2}$/.test(String(env.OFFICER_RANK || '').trim()) ? Number(env.OFFICER_RANK) : 1;
  const mine = list.filter(c => c.r === region && c.h).sort((a, b) => b.l - a.l).slice(0, GUILD_CHECKS);
  if (!mine.length) return {};
  let bearer;
  try { bearer = await getToken(env); } catch { return { gerr: 'blizzard' }; }
  const sums = await Promise.all(mine.map(c => blizzardJson(blizzardUrl(c.h, region, '/profile/wow/character/'), bearer)));
  if (!sums.some(Boolean)) return { gerr: 'blizzard' };
  const hits = mine.map((c, i) => ({ c, s: sums[i] })).filter(x => x.s && x.s.guild && sameName(x.s.guild.name, name));
  if (!hits.length) return {};
  const roster = await rosterOf(hits[0].s.guild, region, bearer);
  if (!roster) console.log('guild check: no roster, rank unknown');
  let best = null;
  for (const h of hits) {
    const m = roster && roster.find(x => x.id === h.s.id);
    const rank = m && m.rank != null ? m.rank : 99; // not on the roster (yet): a member
    if (!best || rank < best.rank) best = { rank, c: h.c };
  }
  const bis = best.rank === 0 ? 'owner' : best.rank <= officerRank ? 'officer' : 'member';
  return { guild: name, bis, gchar: `${best.c.n} ${best.c.s}`.slice(0, 40) };
}

// A guild's roster [{ id, name, rank }] from the guild a character summary names; null when Blizzard has none.
async function rosterOf(g, region, bearer) {
  const gurl = blizzardUrl(g && g.key && g.key.href, region, '/data/wow/guild/');
  if (!gurl) return null;
  const direct = new URL(gurl.href);
  direct.pathname = direct.pathname.replace(/\/+$/, '') + '/roster';
  let r = await blizzardJson(direct, bearer);
  if (!r || !Array.isArray(r.members)) { // not next to the guild: follow the guild's own link
    const gd = await blizzardJson(gurl, bearer);
    const link = blizzardUrl(gd && gd.roster && gd.roster.href, region, '/data/wow/guild/');
    r = link && link.href !== direct.href ? await blizzardJson(link, bearer) : null;
  }
  if (!r || !Array.isArray(r.members)) return null;
  return r.members.map(m => ({ id: m && m.character && m.character.id, name: m && m.character && m.character.name, rank: m && Number.isInteger(m.rank) ? m.rank : null }))
    .filter(m => m.id != null);
}

// GET /guild: one character's guild and rank, to check the setup.
async function guildLookup(env, region, slug) {
  let bearer;
  try { bearer = await getToken(env); } catch { return [502, { error: 'blizzard', detail: 'token' }]; }
  const s = await blizzardJson(new URL(`https://${region}.api.blizzard.com/profile/wow/character/${encodeURIComponent(slug)}?namespace=profile-forever-${region}&locale=en_US`), bearer);
  if (!s) return [404, { error: 'not-found' }];
  const g = s.guild || null;
  const roster = g ? await rosterOf(g, region, bearer) : null;
  const m = roster && roster.find(x => x.id === s.id);
  return [200, { name: s.name || null, id: s.id ?? null, guild: g ? { name: g.name || null, id: g.id ?? null } : null, rank: m ? m.rank : null, members: roster ? roster.length : null }];
}

// The player's Firebase sign-in (an ID token from the site), checked against Google's public keys: its payload, or null.
const JWKS_URL = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let jwks = null; // { keys: Map kid → CryptoKey, until, at }
async function googleKey(kid) {
  const now = Date.now();
  if (!jwks || now > jwks.until || (!jwks.keys.has(kid) && now - jwks.at > 60e3)) {
    const res = await fetch(JWKS_URL);
    if (res.ok) {
      const age = /max-age=(\d+)/.exec(res.headers.get('Cache-Control') || '');
      const data = await res.json();
      const keys = new Map();
      for (const k of data.keys || []) {
        try { keys.set(k.kid, await crypto.subtle.importKey('jwk', k, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify'])); } catch { /* not a signing key */ }
      }
      jwks = { keys, at: now, until: now + Math.min(Number(age && age[1]) || 3600, 86400) * 1000 };
    }
  }
  return (jwks && jwks.keys.get(kid)) || null;
}
async function signedInUser(env, req) {
  const m = /^Bearer ([\w-]+)\.([\w-]+)\.([\w-]+)$/.exec(req.headers.get('Authorization') || '');
  if (!m) return null;
  try {
    const project = loadSigner(env).project;
    const head = JSON.parse(new TextDecoder().decode(unb64(m[1])));
    const body = JSON.parse(new TextDecoder().decode(unb64(m[2])));
    const now = Date.now() / 1000;
    if (head.alg !== 'RS256' || !project || body.aud !== project || body.iss !== `https://securetoken.google.com/${project}`
      || !(body.exp > now) || !(body.iat < now + 300) || typeof body.sub !== 'string' || !body.sub) return null;
    const key = await googleKey(head.kid);
    return key && await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, unb64(m[3]), enc(`${m[1]}.${m[2]}`)) ? body : null;
  } catch { return null; }
}

// The account's WoW: Forever characters, for the site's character picker. Only characters Blizzard files under
// WoW: Forever count (the namespace on their link is profile-forever-<region>), never retail or Classic ones.
// null when no region shared anything (the player didn't allow their WoW profile, or Blizzard didn't answer).
async function foreverChars(bearer) {
  const answers = await Promise.all(REGIONS.map(async region => {
    try {
      const res = await fetch(`https://${region}.api.blizzard.com/profile/user/wow?namespace=profile-forever-${region}&locale=en_US`,
        { headers: { Authorization: `Bearer ${bearer}` } });
      if (res.status === 404) return { region, chars: [] }; // no WoW: Forever characters in this region
      if (!res.ok) return null;
      const data = await res.json();
      return { region, chars: (data.wow_accounts || []).flatMap(a => (a && a.characters) || []) };
    } catch { return null; }
  }));
  if (!answers.some(Boolean)) return null;
  const text = (v, max) => (typeof v === 'string' && v && v.length <= max ? v : null);
  const out = [];
  for (const a of answers.filter(Boolean)) for (const c of a.chars) {
    let ns = null;
    try { ns = new URL(c.character.href).searchParams.get('namespace'); } catch { /* no link: not counted */ }
    if (ns !== `profile-forever-${a.region}`) continue;
    const n = text(c.name, 24), sur = text(c.surname, 24);
    const cls = text(c.playable_class && c.playable_class.name, 30), race = text(c.playable_race && c.playable_race.name, 30);
    if (!n || !sur || !cls || !race) continue;
    out.push({ n, s: sur, r: a.region, l: Number.isInteger(c.level) ? c.level : 0, c: cls, ra: race, f: c.faction && c.faction.type === 'ALLIANCE' ? 'A' : 'H',
      h: c.character.href, id: c.id }); // h and id: for the guild check, not sent to the site
  }
  return out.slice(0, 60);
}

// A Firebase custom token: a JWT signed by the service account, which Firebase accepts as "this is user <uid>".
function loadSigner(env) {
  if (!signer) {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    if (!sa.client_email) throw new Error('no client_email');
    const der = unb64(String(sa.private_key || '').replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''));
    // the key as a promise: imported once; a key that fails to import is tried again next time
    const key = crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']).catch(e => { signer = null; throw e; });
    signer = { email: sa.client_email, project: sa.project_id || null, key };
  }
  return signer;
}
async function customToken(env, uid, claims) {
  const key = await loadSigner(env).key;
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64url(enc(JSON.stringify({ iss: signer.email, sub: signer.email, aud: FIREBASE_AUD, iat: now, exp: now + 300, uid, ...(claims ? { claims } : {}) })));
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, enc(`${head}.${body}`)));
  return `${head}.${body}.${sig}`;
}


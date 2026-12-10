/* Battle.net for the BiS Tracker: a Cloudflare Worker.
 *
 * The tracker is a static site, so it can't keep a secret. This worker holds the keys and does two things: sign players
 * in with Battle.net, and read the gear a WoW: Forever character is wearing. Paste it into a Worker in the Cloudflare
 * dashboard and set:
 *   BLIZZARD_CLIENT_ID        your client's ID from https://develop.battle.net/access/clients
 *   BLIZZARD_CLIENT_SECRET    that client's secret (add it as a Secret, not as plain text)
 *   FIREBASE_SERVICE_ACCOUNT  the JSON key file of a Google service account in the Firebase project, pasted whole
 *                             (add it as a Secret). It only signs sign-in tokens; the account needs no roles.
 *   ALLOWED_ORIGINS           optional: sites allowed to use it, comma-separated (default https://digifais.github.io)
 * The Blizzard client needs this worker's /callback address as a redirect URL, e.g.
 * https://bis-tracker-bnet.digifais.workers.dev/callback
 *
 * Sign-in: GET /login?to=<page of the site>  sends the player to Battle.net. Battle.net sends them back to /callback,
 * which asks Blizzard who they are and returns them to the page as <page>#bnet=<token>, or <page>#bnet-error=<reason>
 * (denied, blizzard, not-configured or signing). The token is a Firebase custom token for the user "bnet-<Battle.net
 * account id>", with the BattleTag as the claim "battletag"; it is valid for 5 minutes.
 * GET /login?to=<page>&peek=1  is a check: after Battle.net it shows what Blizzard shares about your WoW: Forever
 * characters (the account's character list and their talents) on a page, and signs nothing in.
 *
 * Gear: GET /?region=eu&name=first-last  →  { name, region, level, avatar, items: [{ slot, id, name, quality, icon, enchants: [effect ids] }] }
 * level is the character's level from its profile; avatar is the address of its portrait (its head, as Blizzard renders
 * it). Either is null if Blizzard has none.
 * quality is 0 (poor) to 5 (legendary); icon is the icon as Blizzard names it: a file name (e.g. inv_helmet_29), or for WoW: Forever the icon's number
 * (e.g. 133152, served at https://render.worldofwarcraft.com/icons/56/133152.jpg); null if Blizzard has none;
 * enchants are the permanent ones only (no weapon oils or other temporary ones).
 * Errors: 400 bad-request, 403 origin, 404 not-found (no such character, or its profile isn't shared), 502 blizzard.
 */

const REGIONS = ['us', 'eu', 'kr', 'tw'];
const CACHE_MS = 5 * 60 * 1000; // the same character again within 5 minutes is answered from memory
const NAME_PART = /^[\p{L}]{2,24}$/u;
const QUALITY = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 };

let token = null;        // { value, until } — one token per worker instance, renewed shortly before it expires
let signer = null;       // { email, key }: the service account that signs sign-in tokens
const recent = new Map(); // "region/name" → { at, status, body }
const icons = new Map();  // item id → icon file name: icons don't change, so each is asked for once per worker instance

export default {
  async fetch(req, env) {
    const allowed = String(env.ALLOWED_ORIGINS || 'https://digifais.github.io').split(',').map(s => s.trim()).filter(Boolean);
    const origin = req.headers.get('Origin') || '';
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'GET, OPTIONS',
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
};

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
  const [summary, direct] = await Promise.all([
    blizzardJson(link, bearer),
    blizzardJson(new URL(`${base}/character-media?namespace=profile-forever-${region}&locale=en_US`), bearer),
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
  return { level, avatar };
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
<title>BiS Tracker sign-in</title><body style="font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem">${text}</body>`,
  { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
const back = (to, hash) => new Response(null, { status: 302, headers: {
  Location: `${to}#${hash}`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  'Set-Cookie': `${COOKIE}=; Max-Age=0; Path=/callback; Secure; HttpOnly; SameSite=Lax`,
} });
const AGAIN = 'Go back to the BiS Tracker and click "Sign in with Battle.net" again.';

// Step 1: off to Battle.net. The state carries the page to return to, signed so it can't be changed on the way, and a
// random number that must match a cookie in this browser: a sign-in can only finish in the browser that started it.
async function login(req, env, allowed) {
  const lq = new URL(req.url).searchParams;
  const to = returnTo(lq.get('to'), allowed);
  const peek = lq.get('peek') === '1';
  if (!to) return page(400, `This sign-in link doesn't come from the BiS Tracker. ${AGAIN}`);
  if (!env.BLIZZARD_CLIENT_ID || !env.BLIZZARD_CLIENT_SECRET || !env.FIREBASE_SERVICE_ACCOUNT) return back(to, 'bnet-error=not-configured');
  const nonce = b64url(crypto.getRandomValues(new Uint8Array(16)));
  const body = b64url(enc(JSON.stringify({ to, n: nonce, t: Date.now(), ...(peek ? { p: 1 } : {}) })));
  const sig = b64url(await crypto.subtle.sign('HMAC', await stateKey(env), enc(body)));
  const auth = new URL('https://oauth.battle.net/authorize');
  auth.search = new URLSearchParams({ response_type: 'code', client_id: env.BLIZZARD_CLIENT_ID, redirect_uri: callbackUrl(req), scope: peek ? 'openid wow.profile' : 'openid', state: `${body}.${sig}` });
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
  if (st.p) return peekPage(access, who, to);
  const id = String(who && (who.id != null ? who.id : who.sub) || '');
  if (!/^\d{1,20}$/.test(id)) return back(to, 'bnet-error=blizzard');
  const tag = who && typeof who.battletag === 'string' && who.battletag.length <= 40 ? who.battletag : null;
  try {
    return back(to, 'bnet=' + await customToken(env, 'bnet-' + id, tag ? { battletag: tag } : null));
  } catch { return back(to, 'bnet-error=signing'); }
}

// A Firebase custom token: a JWT signed by the service account, which Firebase accepts as "this is user <uid>".
async function customToken(env, uid, claims) {
  if (!signer) {
    const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT);
    const der = unb64(String(sa.private_key || '').replace(/-----[A-Z ]+-----/g, '').replace(/\s+/g, ''));
    const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
    if (!sa.client_email) throw new Error('no client_email');
    signer = { email: sa.client_email, key };
  }
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(enc(JSON.stringify({ alg: 'RS256', typ: 'JWT' })));
  const body = b64url(enc(JSON.stringify({ iss: signer.email, sub: signer.email, aud: FIREBASE_AUD, iat: now, exp: now + 300, uid, ...(claims ? { claims } : {}) })));
  const sig = b64url(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', signer.key, enc(`${head}.${body}`)));
  return `${head}.${body}.${sig}`;
}

// The check page (/login?peek=1): what Blizzard shares about this account's WoW: Forever characters, shown only to the
// player who just signed in. Nothing is saved and no sign-in token is made.
async function peekPage(bearer, who, to) {
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const get = async url => {
    try {
      const res = await fetch(url.href, { headers: { Authorization: `Bearer ${bearer}` } });
      let data = null;
      try { data = await res.json(); } catch { /* not JSON */ }
      return { status: res.status, data };
    } catch { return { status: 'no answer', data: null }; }
  };
  const regions = await Promise.all(REGIONS.map(async region => {
    const r = await get(new URL(`https://${region}.api.blizzard.com/profile/user/wow?namespace=profile-forever-${region}&locale=en_US`));
    const chars = r.status === 200 && r.data ? (r.data.wow_accounts || []).flatMap(a => (a && a.characters) || []) : [];
    return { region, status: r.status, chars };
  }));
  const all = regions.flatMap(r => r.chars.map(c => ({ region: r.region, c }))).slice(0, 16);
  const talents = await Promise.all(all.map(async ({ region, c }) => {
    const link = blizzardUrl(c && (c.character && c.character.href || c.key && c.key.href), region, '/profile/wow/character/');
    if (!link) return { status: 'no link', data: null };
    link.pathname += '/specializations';
    return get(link);
  }));
  const pick = v => v && typeof v === 'object' ? (v.name || v.type || v.slug || '') : v;
  // which game a character belongs to, from the namespace on Blizzard's own link to it: only profile-forever-* is Forever
  const game = c => { try { return new URL(c.character && c.character.href || c.key && c.key.href).searchParams.get('namespace') || '?'; } catch { return '?'; } };
  const trees = d => {
    if (!d) return '';
    const groups = d.specialization_groups || (d.specializations ? [{ specializations: d.specializations }] : []);
    return groups.map(g => (g.specializations || []).map(x => `${pick(x.specialization_name || x.specialization || x.name)} ${x.spent_points != null ? x.spent_points : ''}`.trim()).join(' / ')
      + (g.is_active ? ' (active)' : '')).filter(Boolean).join('; ') || Object.keys(d).filter(k => k !== '_links').join(', ');
  };
  const cut = v => esc(JSON.stringify(v, null, 1).slice(0, 2500));
  const rows = all.map(({ region, c }, n) => `<tr><td>${esc(c.name)}</td><td>${esc(region)}</td><td>${esc(c.level)}</td><td>${esc(pick(c.playable_race))}</td>
    <td>${esc(pick(c.playable_class))}</td><td>${esc(pick(c.faction))}</td><td>${esc(pick(c.realm))}</td><td>${esc(game(c))}</td><td>${esc(talents[n].status)}: ${esc(trees(talents[n].data))}</td></tr>`).join('');
  const html = `<h1 style="font-size:1.3rem">What Battle.net shares for WoW: Forever</h1>
<p>Signed in as <b>${esc(who && who.battletag)}</b>. Nothing was saved; you can close this page or <a href="${esc(to)}">go back to the BiS Tracker</a>.</p>
<p>Character lists per region: ${regions.map(r => `${esc(r.region)} ${esc(r.status)} (${r.chars.length})`).join(' · ')}</p>
${all.length ? `<table border="1" cellpadding="4" style="border-collapse:collapse;font-size:14px"><tr><th>Name</th><th>Region</th><th>Level</th><th>Race</th><th>Class</th><th>Faction</th><th>Realm</th><th>Game</th><th>Talents</th></tr>${rows}</table>
<h2 style="font-size:1rem">First character, as Blizzard sends it</h2><pre style="white-space:pre-wrap;font-size:12px">${cut(all[0].c)}</pre>
<h2 style="font-size:1rem">Its talents, as Blizzard sends them</h2><pre style="white-space:pre-wrap;font-size:12px">${cut(talents[0].data)}</pre>`
    : '<p><b>No WoW: Forever characters came back.</b></p>'}`;
  return page(200, html);
}

/* Battle.net gear sync for the BiS Tracker: a Cloudflare Worker.
 *
 * The tracker is a static site, so it can't keep a secret. This worker holds the Blizzard API key and does one thing:
 * read the gear a WoW: Forever character is wearing. Paste it into a Worker in the Cloudflare dashboard and set:
 *   BLIZZARD_CLIENT_ID      your client's ID from https://develop.battle.net/access/clients
 *   BLIZZARD_CLIENT_SECRET  that client's secret (add it as a Secret, not as plain text)
 *   ALLOWED_ORIGINS         optional: sites allowed to use it, comma-separated (default https://digifais.github.io)
 *
 * GET /?region=eu&name=first-last  →  { name, region, level, avatar, items: [{ slot, id, name, quality, icon, enchants: [effect ids] }] }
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

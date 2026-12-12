/* BiSbound's sim engine, for the Sim tab's best raid gear.
 *
 * It runs WoWSims Forever's own sim (https://github.com/wowsims/forever, open source, MIT): the engine (lib.wasm.gz),
 * its worker (sim_worker.js, which carries Go's wasm_exec.js) and its item database (db.json), loaded from wowsims.com
 * the way wowsims.com loads them itself. The Sim tab puts this script in a frame of its own (srcdoc) with
 * sandbox="allow-scripts" and without allow-same-origin, so all of that runs in an opaque origin: it can't read
 * BiSbound's storage, cookies or guild login. It talks to BiSbound through postMessage only: WoWSims settings, gear and
 * the items to choose from in; progress, the gear set and its stats out.
 *
 * It builds the gear set that sims best from your gear, the raids' drops and the guide's pre-raid list: each item is
 * first simmed in your gear on its own, the best few per slot are kept, and then those are tried in every slot against
 * the set so far, round after round, until no swap gains (so hit and other caps count). Tier pieces are also tried
 * together, for their set bonuses. An item with random suffixes ("of the Owl") is tried with the few suffixes worth most
 * to you, from what each stat adds to your gear in the sim. Every sim uses the same seed, so two sims differ by the gear
 * only, and a difference's ± comes from the per-iteration differences.
 */
(() => {
  'use strict';
  const BASE = 'https://www.wowsims.com/forever/';
  const WASM_URL = BASE + 'lib.wasm.gz', WORKER_URL = BASE + 'sim_worker.js', DB_URL = BASE + 'assets/database/db.json';
  // The fields of WoWSims' SimItem and SimEnchant (proto/db.proto): the copy of an item or enchant a request carries,
  // since the engine holds no item database. wowsims.com makes them the same way, from db.json's items and enchants.
  const SIM_ITEM = ['id', 'name', 'type', 'armorType', 'weaponType', 'handType', 'rangedWeaponType', 'qualityModifier', 'weaponSpeed',
    'setName', 'setId', 'scalingOptions', 'itemEffects', 'limitCategory', 'unique', 'pseudoStats', 'classAllowlist', 'spellSchool'];
  const SIM_ENCHANT = ['effectId', 'name', 'type', 'stats', 'enchantEffects', 'enchantType', 'extraTypes', 'pseudoStats', 'weaponDamage', 'procKind'];
  // and of ItemRandomSuffix (proto/common.proto): the "of the Owl" part of an item, with its stats
  const SIM_SUFFIX = ['id', 'name', 'stats', 'pseudoStats', 'reducedCasterDps'];
  // Items the sim reads for a party buff or a debuff (Darkspear, Armor Shatter, Puncture Armor: ui/sim/proto/buff_items.ts)
  const BUFF_ITEMS = [12802, 12798, 13204, 13286, 9485];
  const ENCHANTING = 3; // Profession.Enchanting: only an enchanter keeps ring enchants

  const post = m => parent.postMessage(Object.assign({ bb: 'simengine' }, m), '*');
  let db = null, workers = [], booting = null, seq = 0;
  const queue = [], cancelled = new Set();

  addEventListener('message', e => {
    const m = e.data;
    if (e.source !== parent || !m || m.bb !== 'bisbound') return;
    if (m.op === 'bis') {
      bis(m).catch(err => post({ op: 'error', job: m.job, message: String((err && err.message) || err) }));
    } else if (m.op === 'cancel') {
      cancel(m.job);
    }
  });

  /* ---------- the engine ---------- */
  function boot() {
    return (booting ||= (async () => {
      if (typeof WebAssembly === 'undefined' || typeof DecompressionStream === 'undefined' || typeof Worker === 'undefined') {
        throw new Error('This browser is too old for the WoWSims engine. Try a current Chrome, Edge, Firefox or Safari.');
      }
      const [module, data] = await Promise.all([loadModule(), loadDb()]);
      db = data;
      // a core left for the page; each worker holds its own copy of the engine, so fewer on a small phone
      const n = Math.max(1, Math.min(navigator.deviceMemory && navigator.deviceMemory <= 4 ? 2 : 6, (navigator.hardwareConcurrency || 2) - 1));
      const started = await Promise.allSettled(Array.from({ length: n }, () => startWorker(module)));
      workers = started.filter(s => s.status === 'fulfilled').map(s => s.value);
      if (!workers.length) throw started[0].reason;
    })().catch(err => {
      booting = null;
      throw err;
    }));
  }
  async function loadModule() {
    const r = await fetch(WASM_URL);
    if (!r.ok) throw new Error(`Couldn't load the WoWSims engine (HTTP ${r.status}).`);
    const buf = new Uint8Array(await r.arrayBuffer());
    // gzipped on wowsims.com (the raw module is over Cloudflare's file size limit); sniffed, as wowsims.com does
    const gz = buf[0] === 0x1f && buf[1] === 0x8b;
    const bytes = gz ? await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : buf;
    return WebAssembly.compile(bytes);
  }
  async function loadDb() {
    const r = await fetch(DB_URL);
    if (!r.ok) throw new Error(`Couldn't load WoWSims' item database (HTTP ${r.status}).`);
    const j = await r.json();
    const by = (list, key) => {
      const m = new Map();
      for (const x of list || []) if (x && x[key] != null && !m.has(x[key])) m.set(x[key], x);
      return m;
    };
    // One enchant effect can be listed once per item type (Stamina on boots and on shields): all of them, to see where it fits
    const kinds = new Map();
    for (const e of j.enchants || []) if (e && e.effectId != null) kinds.set(e.effectId, [...(kinds.get(e.effectId) || []), e]);
    return { items: by(j.items, 'id'), enchants: by(j.enchants, 'effectId'), enchantKinds: kinds, suffixes: by(j.randomSuffixes, 'id'),
      consumables: by(j.consumables, 'id'), effects: by(j.spellEffects, 'id'), randProp: j.itemEffectRandPropPoints || [] };
  }
  // A worker made from a blob (a page in an opaque origin can't start one from wowsims.com's URL), which loads
  // wowsims.com's worker script and is handed the compiled engine when it asks for it.
  function startWorker(module) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(new Blob([`importScripts(${JSON.stringify(WORKER_URL)});`], { type: 'text/javascript' }));
      let w;
      try {
        w = new Worker(url);
      } catch (err) {
        reject(err);
        return;
      }
      const wk = { w, job: null, dead: false };
      const timer = setTimeout(() => reject(new Error('The WoWSims engine took too long to start.')), 120000);
      w.onmessage = ({ data }) => {
        if (!data) return;
        if (data.msg === 'wasmModuleRequest') w.postMessage({ msg: 'wasmModule', module });
        else if (data.msg === 'ready') {
          clearTimeout(timer);
          URL.revokeObjectURL(url);
          resolve(wk);
        } else if (wk.job && data.id === wk.job.id) {
          const j = wk.job;
          wk.job = null;
          if (data.stopped) wk.dead = true;
          if (data.error) j.reject(new Error(data.error));
          else j.resolve(data.outputData);
          pump();
        }
      };
      w.onerror = e => {
        e.preventDefault();
        clearTimeout(timer);
        wk.dead = true;
        const msg = e.message || 'The WoWSims engine stopped.';
        if (wk.job) {
          const j = wk.job;
          wk.job = null;
          j.reject(new Error(msg));
        }
        reject(new Error(msg));
        pump();
      };
    });
  }
  // msg: the worker's function, raidSimJson or computeStatsJson
  function call(msg, json, job) {
    return new Promise((resolve, reject) => {
      queue.push({ msg, json, job, resolve, reject });
      pump();
    });
  }
  function pump() {
    const alive = workers.filter(wk => !wk.dead);
    if (!alive.length) {
      while (queue.length) queue.shift().reject(new Error('The WoWSims engine stopped. Reload the page to try again.'));
      return;
    }
    for (const wk of alive) {
      if (wk.job || !queue.length) continue;
      const q = queue.shift();
      const id = 'bisbound-' + ++seq;
      wk.job = { id, resolve: q.resolve, reject: q.reject };
      wk.w.postMessage({ msg: q.msg, id, inputData: q.json });
    }
  }
  function cancel(job) {
    cancelled.add(job);
    for (let i = queue.length - 1; i >= 0; i--) {
      if (queue[i].job !== job) continue;
      queue[i].reject(new Error('cancelled'));
      queue.splice(i, 1);
    }
  }

  /* ---------- requests ---------- */
  const pick = (o, keys) => {
    const r = {};
    for (const k of keys) if (o[k] !== undefined) r[k] = o[k];
    return r;
  };
  const ids = list => (Array.isArray(list) ? list : []).map(x => x && Number(x.id)).filter(Boolean);
  // Every number in the consumables spec that names a consumable, with the spell effects those use: what wowsims.com
  // adds to a request (ui/sim/proto/proto_migration.ts).
  function consumablesOf(spec) {
    const found = new Map(), effects = new Map();
    const add = v => {
      const c = typeof v === 'number' && db.consumables.get(v);
      if (!c || found.has(c.id)) return;
      found.set(c.id, c);
      for (const e of c.effectIds || []) if (db.effects.has(e)) effects.set(e, db.effects.get(e));
    };
    for (const v of Object.values(spec || {})) Array.isArray(v) ? v.forEach(add) : add(v);
    return { consumables: [...found.values()], spellEffects: [...effects.values()] };
  }
  function database(gear, player) {
    const all = [...gear, ...((player.itemSwap && player.itemSwap.items) || [])];
    const itemIds = new Set([...ids(gear), ...ids(player.itemSwap && player.itemSwap.items), ...BUFF_ITEMS]);
    const enchantIds = new Set(all.map(x => x && x.enchant).filter(Boolean));
    const suffixIds = new Set(all.map(x => x && Number(x.randomSuffix)).filter(Boolean));
    return Object.assign({
      items: [...itemIds].map(i => db.items.get(i)).filter(Boolean).map(it => pick(it, SIM_ITEM)),
      randomSuffixes: [...suffixIds].map(r => db.suffixes.get(r)).filter(Boolean).map(r => pick(r, SIM_SUFFIX)),
      enchants: [...enchantIds].map(e => db.enchants.get(e)).filter(Boolean).map(e => pick(e, SIM_ENCHANT)),
      itemEffectRandPropPoints: db.randProp,
    }, consumablesOf(player.consumables));
  }
  const spec = x => Object.assign({ id: x.id }, x.randomSuffix ? { randomSuffix: x.randomSuffix } : {}, x.enchant ? { enchant: x.enchant } : {});
  function raidOf(s, player, gear) {
    const p = Object.assign({}, player, { equipment: { items: gear.map(x => (x ? spec(x) : {})) } });
    p.database = database(gear, p);
    return {
      parties: [{ players: [p], buffs: s.partyBuffs || {} }],
      buffs: s.raidBuffs || {},
      debuffs: s.debuffs || {},
      tanks: s.tanks || [],
      targetDummies: s.targetDummies || 0,
    };
  }
  function request(s, player, gear, iterations, seed) {
    return JSON.stringify({
      requestId: 'bisbound-' + seq,
      type: 'SimTypeIndividual',
      raid: raidOf(s, player, gear),
      encounter: s.encounter || {},
      simOptions: { iterations, randomSeed: String(seed), saveAllValues: true },
    });
  }
  function parse(out) {
    if (!out || (out.length === 0 && typeof out !== 'string')) throw new Error("WoWSims couldn't read the request. Export your settings from WoWSims again and paste them here; if that doesn't help, WoWSims has changed and BiSbound needs an update.");
    const r = JSON.parse(typeof out === 'string' ? out : new TextDecoder().decode(out));
    if (r.error && r.error.message) throw new Error('WoWSims: ' + r.error.message);
    return r;
  }
  // The number ranked: the raid's DPS or HPS (an individual sim's raid is you and your pet), or a tank's threat.
  function metric(res, kind) {
    const rm = res.raidMetrics || {};
    const me = ((((rm.parties || [])[0] || {}).players || [])[0]) || {};
    const d = (kind === 'hps' ? rm.hps : kind === 'tps' ? me.threat : rm.dps) || {};
    const mine = (kind === 'hps' ? me.hps : kind === 'tps' ? me.threat : me.dps) || {};
    const all = d.allValues && d.allValues.length ? d.allValues : mine.allValues || [];
    return { avg: Number(d.avg) || 0, sd: Number(d.stdev) || 0, all };
  }
  // The standard error of the mean per-iteration difference between two runs of the same seed
  function paired(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 2) return null;
    let s = 0, s2 = 0;
    for (let i = 0; i < n; i++) {
      const d = b[i] - a[i];
      s += d;
      s2 += d * d;
    }
    const mean = s / n;
    return Math.sqrt(Math.max(0, (s2 - n * mean * mean) / (n - 1)) / n);
  }

  /* ---------- items, slots and enchants ---------- */
  // WoWSims' slots: 0 head … 9 feet, 10–11 rings, 12–13 trinkets, 14 main hand, 15 off hand, 16 ranged.
  const ONE_SLOT = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 16];
  // The search's items are keys: an item's ID, or for one with a random suffix ("of the Owl") suffix × 1,000,000 + ID
  const SUF = 1e6;
  const iid = k => k % SUF, sfx = k => Math.floor(k / SUF), keyOf = (id, rs) => (rs ? rs * SUF + id : id);
  const itemOf = k => db.items.get(iid(k));
  const isWeapon = it => !!it && it.type === 13 && it.weaponType !== 5 && it.weaponType !== 7; // not a shield, not held in the off hand
  const twoHand = k => { const it = k && itemOf(k); return !!it && it.handType === 4; };
  // Whether an enchant fits an item: WoWSims' own rule (enchantAppliesToItem in ui/sim/proto/items.ts), for any item type
  // the effect is listed for.
  const fits = (effectId, it) => (db.enchantKinds.get(effectId) || []).some(en => fitsKind(en, it));
  function fitsKind(en, it) {
    if (!en || !it || ![en.type, ...(en.extraTypes || [])].includes(it.type)) return false;
    const et = en.enchantType || 0; // 1 two-hand, 2 shield, 4 staff, 5 held in the off hand
    if (et === 1 && it.handType !== 4) return false;
    if (et === 4 && it.weaponType !== 8) return false;
    if (et === 2 && it.weaponType !== 7) return false;
    if ((et === 5) !== (it.weaponType === 5)) return false;
    if (it.weaponType === 7 && et !== 2) return false;
    if (en.type === 14 && ![1, 2, 3].includes(it.rangedWeaponType)) return false;
    if (it.rangedWeaponType && it.rangedWeaponType !== 5 && en.type !== 14) return false;
    return true;
  }
  // Where an item can go: its slot, either ring or trinket slot, or for a weapon 'two' (both hands), 14 and/or 15.
  function places(it, dual) {
    const t = it.type;
    if (t >= 1 && t <= 10) return [t - 1];
    if (t === 11) return [10, 11];
    if (t === 12) return [12, 13];
    if (t === 14) return [16];
    if (t !== 13) return [];
    if (it.handType === 4) return ['two'];
    if (it.handType === 1) return [14];
    if (it.handType === 3) return isWeapon(it) && !dual ? [] : [15];
    return dual ? [14, 15] : [14];
  }

  /* ---------- the best gear set ---------- */
  const PER_SLOT = 4, PER_PAIR = 5, MAX_ROUNDS = 8;
  const SUFFIXES_PER_ITEM = 3; // an item with random suffixes: the ones its stats make best, each tried as an item of its own
  // a stat's bonus when weighing it: big enough to show in the sim, small enough to stay linear
  const WEIGH = i => (i === 14 || i === 15 ? 80 : 40);
  async function bis(m) {
    const job = m.job;
    cancelled.delete(job);
    post({ op: 'progress', job, stage: 'load' });
    await boot();
    if (cancelled.has(job)) throw new Error('cancelled');
    const s = m.settings || {};
    const player = Object.assign({}, s.player || {});
    if (m.race) player.race = m.race;
    const enchanter = [player.profession1, player.profession2].some(p => p === ENCHANTING || p === 'Enchanting');

    // your gear; an item WoWSims doesn't know yet is left out (an empty slot), and said so
    const unknownWorn = [];
    const base = Array.from({ length: 17 }, (_, n) => {
      const x = (m.gear || [])[n];
      if (!x || !Number(x.id)) return null;
      if (!db.items.has(Number(x.id))) { unknownWorn.push(Number(x.id)); return null; }
      const enchant = Number(x.enchant) && db.enchants.has(Number(x.enchant)) && (enchanter || (n !== 10 && n !== 11)) ? Number(x.enchant) : 0;
      const suffix = Number(x.randomSuffix) && db.suffixes.has(Number(x.randomSuffix)) ? Number(x.randomSuffix) : 0; // "of the Owl"
      return Object.assign({ id: Number(x.id) }, suffix ? { randomSuffix: suffix } : {}, enchant ? { enchant } : {});
    });
    const B = base.map(x => (x ? x.id : 0));
    const own = new Map(base.filter(Boolean).map(x => [x.id, x]));
    // the enchants a slot can have: yours there, then the guide's for it (BiSbound sends those), each where it fits
    const ench = Array.from({ length: 17 }, (_, n) => [base[n] && base[n].enchant, ...((m.enchants || {})[n] || [])]
      .map(Number).filter(e => e && db.enchants.has(e) && (enchanter || (n !== 10 && n !== 11))));
    const piece = (n, k) => {
      if (base[n] && base[n].id === k) return base[n]; // yours, with its random suffix and enchant
      const id = iid(k), it = db.items.get(id), x = { id };
      if (sfx(k)) x.randomSuffix = sfx(k); // a drop, with the suffix being tried
      else {
        const mine = own.get(id); // yours, from the other ring or trinket slot
        if (mine && mine.randomSuffix) x.randomSuffix = mine.randomSuffix;
      }
      const e = ench[n].find(e => fits(e, it));
      if (e) x.enchant = e;
      return x;
    };
    const gearOf = ids => ids.map((id, n) => (id ? piece(n, id) : null));

    // the items to choose from
    const pool = new Map(), missing = [], random = [], rolls = new Map();
    for (const p of m.pool || []) {
      const id = Number(p && p.id);
      if (!id || id >= SUF || pool.has(id) || rolls.has(id) || own.has(id)) continue;
      const it = db.items.get(id);
      if (!it) { missing.push(id); continue; }
      if (it.factionRestriction && m.faction && it.factionRestriction !== m.faction) continue; // the other faction's
      if (it.randomSuffixOptions && it.randomSuffixOptions.length) { // its stats come with a random "of the …": below
        const options = it.randomSuffixOptions.map(Number).filter(r => db.suffixes.has(r));
        if (options.length) rolls.set(id, { it, guideSlot: p.slot || '', options });
        else random.push(id); // suffixes WoWSims doesn't know
        continue;
      }
      pool.set(id, { it, guideSlot: p.slot || '' });
    }
    // a dual wielder: a weapon in your off hand, or one on the guide's off-hand list
    const dual = isWeapon(itemOf(B[15])) || [...pool.values(), ...rolls.values()].some(p => p.guideSlot === 'offhand' && isWeapon(p.it));

    const valid = ids => {
      const seen = new Set();
      for (const k of ids) {
        if (!k) continue;
        if (itemOf(k).unique) { if (seen.has(iid(k))) return false; seen.add(iid(k)); }
      }
      const one = (a, b) => ids[a] && ids[b] && iid(ids[a]) === iid(ids[b]);
      if (one(10, 11) || one(12, 13)) return false; // two of one ring or trinket: no
      return !(twoHand(ids[14]) && ids[15]);
    };
    const apply = (ids, ch) => {
      const t = ids.slice();
      for (const [n, id] of Object.entries(ch)) t[n] = id;
      if (twoHand(t[14])) t[15] = 0;
      return t;
    };

    // sims, cached by gear and iterations; all with one seed
    const seed = Math.max(1, Math.floor(Number(m.seed) || 1));
    const itD = Math.max(100, Math.min(20000, Number(m.iterations) || 1000));
    const itS = Math.max(150, Math.round(itD / 3)), itF = Math.min(20000, itD * 3);
    const cache = new Map();
    let sims = 0, stage = { stage: 'screen', done: 0, total: 0 };
    const tick = () => { if (!cancelled.has(job)) post(Object.assign({ op: 'progress', job, workers: workers.filter(w => !w.dead).length }, stage)); };
    const sim = (ids, it) => {
      const key = ids.join(',') + '@' + it;
      if (!cache.has(key)) {
        sims++;
        cache.set(key, call('raidSimJson', request(s, player, gearOf(ids), it, seed), job).then(out => {
          if (cancelled.has(job)) throw new Error('cancelled');
          return metric(parse(out), m.metric);
        }));
      }
      return cache.get(key).finally(() => { stage.done++; tick(); });
    };
    const run = async (list, it) => Promise.all(list.map(x => sim(x.ids, it).then(v => { x.v = v; return x; }, err => {
      if (err.message === 'cancelled') throw err;
      x.error = err.message;
      return x;
    })));
    const gain = (a, b) => b.avg - a.avg;
    const beats = (x, ref) => !x.error && gain(ref, x.v) > Math.max(0.1, 2 * (paired(ref.all, x.v.all) || 0));

    // 1. what each stat is worth to you, from your gear with a little more of it: that ranks the random suffixes, the same
    // way for every item (an item's suffixes all scale with its level), and each item's best few join the items to choose from
    stage = { stage: 'screen', done: 0, total: 0 };
    if (rolls.size) {
      const used = new Set();
      for (const r of rolls.values()) for (const o of r.options) db.suffixes.get(o).stats.forEach((v, i) => v && used.add(i));
      const weigh = [...used];
      stage.total = weigh.length + 1;
      tick();
      const bonusOf = i => {
        const bs = player.bonusStats || {}, st = Array.from({ length: 40 }, (_, j) => Number((bs.stats || [])[j]) || 0);
        st[i] += WEIGH(i);
        return Object.assign({}, player, { bonusStats: Object.assign({}, bs, { stats: st }) });
      };
      const once = pl => call('raidSimJson', request(s, pl, gearOf(B), itS, seed), job).then(out => {
        stage.done++;
        tick();
        return metric(parse(out), m.metric);
      });
      const [v0, ...vs] = await Promise.all([once(player), ...weigh.map(i => once(bonusOf(i)))]);
      if (cancelled.has(job)) throw new Error('cancelled');
      const w = new Map(weigh.map((i, j) => [i, (vs[j].avg - v0.avg) / WEIGH(i)]));
      const worth = r => db.suffixes.get(r).stats.reduce((t, v, i) => t + v * (w.get(i) || 0), 0);
      for (const [id, r] of rolls) {
        for (const rs of r.options.sort((a, b) => worth(b) - worth(a) || a - b).slice(0, SUFFIXES_PER_ITEM)) {
          pool.set(keyOf(id, rs), { it: r.it, guideSlot: r.guideSlot });
        }
      }
    }

    // 2. each item in your gear on its own
    const screen = [], later = [];
    for (const [id, p] of pool) {
      for (const at of places(p.it, dual)) {
        if (at === 'two') screen.push({ id, at: 14, ids: apply(B, { 14: id, 15: 0 }) });
        else if (at === 15 && (twoHand(B[14]) || !B[14])) later.push(id); // next to a one-hander: below
        else if (at === 14 && twoHand(B[14])) screen.push({ id, at, ids: apply(B, { 14: id, 15: 0 }) }); // nothing in the off hand yet
        else if (B[at] !== id) screen.push({ id, at, ids: apply(B, { [at]: id }) });
      }
    }
    stage = { stage: 'screen', done: stage.done, total: stage.done + screen.length + 1 + later.length };
    tick();
    const [vB] = await Promise.all([sim(B, itS), run(screen, itS)]);
    if (!(vB.avg > 0)) throw new Error(`WoWSims gives your gear 0 ${String(m.metric || 'dps').toUpperCase()}. Check your WoWSims settings: rotation, talents and fight.`);
    // off hands, next to the best one-hander you could hold
    const anchor = screen.filter(x => x.at === 14 && !x.error && !twoHand(x.id)).sort((a, b) => b.v.avg - a.v.avg)[0];
    const offs = anchor ? later.filter(k => iid(k) !== iid(anchor.id) || !itemOf(k).unique).map(id => ({ id, at: 15, ids: apply(B, { 14: anchor.id, 15: id }) })) : [];
    stage.total = stage.done + offs.length;
    await run(offs, itS);
    const tried = screen.concat(offs).filter(x => !x.error);
    const failed = screen.concat(offs).filter(x => x.error);
    if (cancelled.has(job)) throw new Error('cancelled');

    // 3. the best few per slot; of one item, its two best suffixes at most
    const best = (list, k) => {
      const out = [], per = new Map();
      for (const x of list.sort((a, b) => b.v.avg - a.v.avg)) {
        if (out.length >= k) break;
        if (out.includes(x.id) || (per.get(iid(x.id)) || 0) >= 2) continue;
        out.push(x.id);
        per.set(iid(x.id), (per.get(iid(x.id)) || 0) + 1);
      }
      return out;
    };
    const lane = {};
    for (const n of ONE_SLOT) lane[n] = best(tried.filter(x => x.at === n), PER_SLOT);
    lane.rings = best(tried.filter(x => x.at === 10 || x.at === 11), PER_PAIR);
    lane.trinkets = best(tried.filter(x => x.at === 12 || x.at === 13), PER_PAIR);
    lane.two = best(tried.filter(x => x.at === 14 && twoHand(x.id)), PER_SLOT);
    lane.mh = best(tried.filter(x => x.at === 14 && !twoHand(x.id)), PER_SLOT);
    lane.oh = best(tried.filter(x => x.at === 15), PER_SLOT);
    // tier sets: their pieces, each slot's best, yours first
    const value = new Map();
    for (const x of tried) if (!value.has(x.id) || x.v.avg > value.get(x.id)) value.set(x.id, x.v.avg);
    const score = id => (own.has(id) ? 1e12 : value.has(id) ? value.get(id) : -1e12);
    const sets = new Map();
    for (const id of [...B.filter(Boolean), ...pool.keys()]) {
      const it = itemOf(id);
      if (!it.setId || !(it.type >= 1 && it.type <= 10)) continue;
      if (!own.has(id) && !value.has(id)) continue;
      const n = it.type - 1, bySlot = sets.get(it.setId) || new Map();
      const cur = bySlot.get(n);
      if (!cur || score(id) > score(cur)) bySlot.set(n, id);
      sets.set(it.setId, bySlot);
    }
    for (const bySlot of sets.values()) for (const [n, id] of bySlot) if (!own.has(id) && !lane[n].includes(id)) lane[n].push(id);

    // 4. a first set: each slot's best on its own
    let S = B.slice();
    for (const n of ONE_SLOT) {
      const x = tried.filter(y => y.at === n).sort((a, b) => b.v.avg - a.v.avg)[0];
      if (x && beats(x, vB)) S[n] = x.id;
    }
    for (const pair of [[10, 11], [12, 13]]) {
      const list = tried.filter(y => pair.includes(y.at) && beats(y, vB)).sort((a, b) => b.v.avg - a.v.avg);
      for (const x of list) {
        if (S[x.at] !== B[x.at]) continue; // that slot is taken
        const t = apply(S, { [x.at]: x.id });
        if (valid(t) && !pair.some(n => S[n] === x.id)) S = t;
      }
    }
    const weap = tried.filter(y => (y.at === 14 || y.at === 15) && beats(y, vB)).sort((a, b) => b.v.avg - a.v.avg)[0];
    if (weap) {
      S = apply(S, { 14: weap.ids[14], 15: weap.ids[15] });
      if (weap.at === 14 && !twoHand(weap.id) && !twoHand(B[14])) { // a better off hand too, with your main hand's
        const oh = tried.filter(y => y.at === 15 && beats(y, vB) && y.id !== weap.id).sort((a, b) => b.v.avg - a.v.avg)[0];
        if (oh && valid(apply(S, { 15: oh.id }))) S = apply(S, { 15: oh.id });
      }
    }
    if (!valid(S)) S = B.slice();

    // 5. every slot's few against the set so far, round after round, until no swap gains
    const moves = S0 => {
      const out = [], keys = new Set([S0.join(',')]);
      const add = (ch, kind) => {
        const ids = apply(S0, ch), key = ids.join(',');
        if (keys.has(key) || !valid(ids)) return;
        keys.add(key);
        out.push({ ch, kind, ids });
      };
      for (const n of ONE_SLOT) for (const id of [...lane[n], B[n]]) if (id) add({ [n]: id }, 'one');
      for (const [pair, ln] of [[[10, 11], lane.rings], [[12, 13], lane.trinkets]]) {
        for (const id of [...ln, ...pair.map(n => B[n])]) if (id) for (const n of pair) add({ [n]: id }, 'one');
      }
      const twos = [...lane.two, twoHand(B[14]) ? B[14] : 0].filter(Boolean);
      const mhs = [...lane.mh, !twoHand(B[14]) ? B[14] : 0].filter(Boolean);
      const ohs = [...lane.oh, B[15]].filter(Boolean);
      for (const id of twos) add({ 14: id, 15: 0 }, 'weapons');
      if (twoHand(S0[14]) || !S0[14]) {
        for (const mh of mhs.slice(0, 3)) for (const oh of [0, ...ohs.slice(0, 3)]) add({ 14: mh, 15: oh }, 'weapons');
      } else {
        for (const id of mhs) add({ 14: id }, 'weapons');
        for (const id of ohs) add({ 15: id }, 'weapons');
        for (const mh of mhs.slice(0, 2)) for (const oh of ohs.slice(0, 2)) add({ 14: mh, 15: oh }, 'weapons');
      }
      for (const bySlot of sets.values()) {
        const pieces = [...bySlot].sort(([a, x], [b, y]) => (S0[b] === y) - (S0[a] === x) || score(y) - score(x));
        for (let k = 2; k <= pieces.length; k++) add(Object.fromEntries(pieces.slice(0, k)), 'set');
      }
      return out;
    };
    // From the second round on, a swap that lost more than 2% in the round before is left out: a few changes elsewhere
    // don't turn that into a gain. Each slot's two best stay, for the next best.
    const idOf = x => Object.entries(x.ch).map(([n, id]) => `${n}:${id}`).sort().join(',');
    const spot = x => (x.kind === 'set' ? 'set' : x.kind === 'weapons' ? 'w' : Object.keys(x.ch)[0]);
    let round = 0, last = null, vS = null, before = null;
    for (;;) {
      round++;
      let list = moves(S);
      if (before) {
        const cut = -0.02 * before.v, keep = new Set();
        const bySpot = new Map();
        for (const x of list) if (before.gain.has(idOf(x))) bySpot.set(spot(x), [...(bySpot.get(spot(x)) || []), x]);
        for (const xs of bySpot.values()) xs.sort((a, b) => before.gain.get(idOf(b)) - before.gain.get(idOf(a))).slice(0, 2).forEach(x => keep.add(x));
        list = list.filter(x => keep.has(x) || !before.gain.has(idOf(x)) || before.gain.get(idOf(x)) >= cut);
      }
      stage = { stage: 'round', round, done: 0, total: list.length + 1 };
      tick();
      const [v] = await Promise.all([sim(S, itD), run(list, itD)]);
      vS = v;
      last = list;
      before = { v: vS.avg, gain: new Map(list.filter(x => !x.error).map(x => [idOf(x), gain(vS, x.v)])) };
      const up = list.filter(x => beats(x, vS)).sort((a, b) => b.v.avg - a.v.avg);
      if (!up.length || round >= MAX_ROUNDS) break;
      // the best swap, and with it every other gaining swap in other slots; kept if together they're no worse
      let comb = S.slice(), applied = 0;
      const used = new Set();
      for (const x of up) {
        const slots = Object.keys(x.ch).map(Number).map(n => (n === 14 || n === 15 ? 'w' : n));
        if (slots.some(n => used.has(n))) continue;
        const t = apply(comb, x.ch);
        if (!valid(t)) continue;
        comb = t;
        applied++;
        slots.forEach(n => used.add(n));
      }
      if (applied > 1) {
        stage.total++;
        const vC = await sim(comb, itD);
        S = gain(up[0].v, vC) >= -Math.max(0.1, 2 * (paired(up[0].v.all, vC.all) || 0)) ? comb : up[0].ids;
      } else S = up[0].ids;
    }

    // 6. the next best per slot: the best other item there against the final set (another suffix of the same item isn't)
    const runners = Array.from({ length: 17 }, () => null);
    const rsOf = k => sfx(k) || (own.get(k) || {}).randomSuffix || 0; // a drop's suffix being tried, or yours
    for (let n = 0; n < 17; n++) {
      if (!S[n]) continue;
      const alt = last.filter(x => !x.error && x.kind !== 'set' && x.ids[n] && iid(x.ids[n]) !== iid(S[n])
        && (n === 14 ? true : Object.keys(x.ch).length === 1 && Number(Object.keys(x.ch)[0]) === n && (n !== 15 || x.ids[14] === S[14])))
        .sort((a, b) => b.v.avg - a.v.avg)[0];
      if (!alt) continue;
      runners[n] = { id: iid(alt.ids[n]), rs: rsOf(alt.ids[n]), d: gain(vS, alt.v), err: paired(vS.all, alt.v.all) };
      if (n === 14 && twoHand(alt.ids[14])) runners[n].two = true; // and nothing in the off hand
      else if (n === 14 && alt.ids[15] && alt.ids[15] !== S[15]) Object.assign(runners[n], { with: iid(alt.ids[15]), withRs: rsOf(alt.ids[15]) }); // with another off hand
    }

    // 7. your gear and the set again, three times as long, and their stats
    stage = { stage: 'final', done: 0, total: 4 };
    tick();
    const stats = ids => call('computeStatsJson', JSON.stringify({ raid: raidOf(s, player, gearOf(ids)), encounter: s.encounter || {}, skipRotation: true }), job).then(out => {
      stage.done++;
      tick();
      const r = parse(out);
      if (r.errorResult) throw new Error('WoWSims: ' + r.errorResult);
      const f = ((((((r.raidStats || {}).parties || [])[0] || {}).players || [])[0]) || {}).finalStats || {};
      return { s: f.stats || [], p: f.pseudoStats || [] };
    });
    const [fB, fS, sB, sS] = await Promise.all([sim(B, itF), sim(S, itF), stats(B), stats(S)]);

    // names and icons by item ID, and the suffixes' names ("of the Owl")
    const meta = {}, suffixes = {};
    const note = (id, rs) => {
      const it = id && db.items.get(id);
      if (it && !meta[id]) meta[id] = [it.name || '', it.icon || '', Number.isInteger(it.quality) ? it.quality : 4];
      const r = rs && db.suffixes.get(rs);
      if (r && r.name) suffixes[rs] = r.name;
    };
    const set = gearOf(S);
    set.forEach(x => x && note(x.id, x.randomSuffix));
    base.forEach(x => x && note(x.id, x.randomSuffix));
    runners.forEach(r => r && (note(r.id, r.rs), note(r.with, r.withRs)));
    post({
      op: 'result', job, set, twoHand: twoHand(S[14]), runners, meta, suffixes, v0: fB.avg, v: fS.avg, err: paired(fB.all, fS.all),
      stats: { base: sB, set: sS }, rounds: round, sims, iterations: itD, final: itF,
      missing, random, unknownWorn, failed: [...new Set(failed.map(x => iid(x.id)))], noOff: [...new Set((anchor ? [] : later).map(iid))],
    });
  }

  post({ op: 'loaded' });
})();

/* BiSbound's sim engine, for the Sim tab's raid drop ranking.
 *
 * It runs WoWSims Forever's own sim (https://github.com/wowsims/forever, open source, MIT): the engine (lib.wasm.gz),
 * its worker (sim_worker.js, which carries Go's wasm_exec.js) and its item database (db.json), loaded from wowsims.com
 * the way wowsims.com loads them itself. The Sim tab puts this script in a frame of its own (srcdoc) with
 * sandbox="allow-scripts" and without allow-same-origin, so all of that runs in an opaque origin: it can't read
 * BiSbound's storage, cookies or guild login. It talks to BiSbound through postMessage only: WoWSims settings, gear and
 * candidate items in; progress and numbers out.
 *
 * For each candidate it sims the gear with that one item swapped in, all with the same seed and iterations as the gear
 * itself, so the difference to the gear is paired: its ± comes from the per-iteration differences.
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
    if (m.op === 'rank') {
      rank(m).catch(err => post({ op: 'error', job: m.job, message: String((err && err.message) || err) }));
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
    return { items: by(j.items, 'id'), enchants: by(j.enchants, 'effectId'), suffixes: by(j.randomSuffixes, 'id'),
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
  function simJson(json, job) {
    return new Promise((resolve, reject) => {
      queue.push({ json, job, resolve, reject });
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
      wk.w.postMessage({ msg: 'raidSimJson', id, inputData: q.json });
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
  function request(s, player, gear, iterations, seed) {
    const spec = x => Object.assign({ id: x.id }, x.randomSuffix ? { randomSuffix: x.randomSuffix } : {}, x.enchant ? { enchant: x.enchant } : {});
    const p = Object.assign({}, player, { equipment: { items: gear.map(x => (x ? spec(x) : {})) } });
    p.database = database(gear, p);
    return JSON.stringify({
      requestId: 'bisbound-' + seq,
      type: 'SimTypeIndividual',
      raid: {
        parties: [{ players: [p], buffs: s.partyBuffs || {} }],
        buffs: s.raidBuffs || {},
        debuffs: s.debuffs || {},
        tanks: s.tanks || [],
        targetDummies: s.targetDummies || 0,
      },
      encounter: s.encounter || {},
      simOptions: { iterations, randomSeed: String(seed), saveAllValues: true },
    });
  }
  function parse(out) {
    if (!out) throw new Error("WoWSims couldn't read the request. Export your settings from WoWSims again and paste them here; if that doesn't help, WoWSims has changed and BiSbound needs an update.");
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

  /* ---------- candidates ---------- */
  // Whether an enchant can stay on the slot when this item replaces the one there
  function keepsEnchant(oldId, it) {
    const old = db.items.get(oldId);
    if (!old || old.type !== it.type) return false;
    if (it.type === 13) return (old.handType === 4) === (it.handType === 4) && (old.weaponType === 7) === (it.weaponType === 7) && it.weaponType !== 5;
    if (it.type === 14) return [1, 2, 3].includes(old.rangedWeaponType) && [1, 2, 3].includes(it.rangedWeaponType);
    return true;
  }
  // Where a candidate goes (WoWSims' slots: 0 head … 9 feet, 10–11 rings, 12–13 trinkets, 14 main hand, 15 off hand,
  // 16 ranged): rings and trinkets in either slot, a one-hander in the off hand too for a dual wielder, a two-hander
  // in place of both hands. Each placement is the gear with only that changed.
  function placements(it, base) {
    const out = [];
    const worn = n => base[n] && base[n].id;
    const put = (n, extra = {}) => {
      const g = base.slice();
      const old = base[n];
      g[n] = old && old.enchant && keepsEnchant(old.id, it) ? { id: it.id, enchant: old.enchant } : { id: it.id };
      if (extra.clear != null) g[extra.clear] = null;
      out.push({ id: it.id, slot: n, gear: g, note: extra.note || '' });
    };
    const t = it.type;
    if (t >= 1 && t <= 10) {
      if (worn(t - 1) !== it.id) put(t - 1);
    } else if (t === 11 || t === 12) {
      const [a, b] = t === 11 ? [10, 11] : [12, 13];
      if (worn(a) !== it.id && worn(b) !== it.id) {
        put(a);
        put(b);
      }
    } else if (t === 13) {
      if (worn(14) === it.id || worn(15) === it.id) return out;
      const mh = worn(14) && db.items.get(worn(14)), oh = worn(15) && db.items.get(worn(15));
      if (it.handType === 4) put(14, { clear: 15 });
      else if (it.handType === 3) {
        if (!(mh && mh.handType === 4)) put(15);
      } else {
        put(14, mh && mh.handType === 4 ? { note: 'nooh' } : {});
        const dual = oh && oh.type === 13 && oh.weaponType !== 5 && oh.weaponType !== 7; // an off-hand weapon worn
        if (it.handType === 2 && dual) put(15);
      }
    } else if (t === 14) {
      if (worn(16) !== it.id) put(16);
    }
    return out;
  }

  /* ---------- a ranking ---------- */
  async function rank(m) {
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
      if (!db.items.has(Number(x.id))) {
        unknownWorn.push(Number(x.id));
        return null;
      }
      const enchant = Number(x.enchant) && db.enchants.has(Number(x.enchant)) && (enchanter || (n !== 10 && n !== 11)) ? Number(x.enchant) : 0;
      const suffix = Number(x.randomSuffix) && db.suffixes.has(Number(x.randomSuffix)) ? Number(x.randomSuffix) : 0; // "of the Owl"
      return Object.assign({ id: Number(x.id) }, suffix ? { randomSuffix: suffix } : {}, enchant ? { enchant } : {});
    });
    const missing = [], tries = [], worn = [], offhand = [];
    for (const id of new Set((m.candidates || []).map(Number))) {
      const it = db.items.get(id);
      if (!it) { missing.push(id); continue; }
      const p = placements(it, base);
      if (p.length) tries.push(...p);
      else if (base.some(x => x && x.id === id)) worn.push(id); // already in your gear
      else offhand.push(id); // a held-in-off-hand item or shield, next to a two-hander
    }
    const total = tries.length + 1;
    let done = 0;
    post({ op: 'progress', job, stage: 'sim', done, total, workers: workers.filter(w => !w.dead).length });
    const iterations = Math.max(100, Math.min(20000, Number(m.iterations) || 2000));
    const seed = Math.max(1, Math.floor(Number(m.seed) || 1));
    const one = gear => simJson(request(s, player, gear, iterations, seed), job).then(out => {
      if (cancelled.has(job)) throw new Error('cancelled');
      return metric(parse(out), m.metric);
    }).finally(() => {
      if (!cancelled.has(job)) post({ op: 'progress', job, stage: 'sim', done: ++done, total });
    });
    const b = await one(base);
    if (!(b.avg > 0)) {
      throw new Error(`WoWSims gives your gear 0 ${String(m.metric || 'dps').toUpperCase()}. Check your WoWSims settings: rotation, talents and fight.`);
    }
    const rows = await Promise.all(tries.map(t => one(t.gear).then(
      v => ({ id: t.id, slot: t.slot, note: t.note, v: v.avg, delta: v.avg - b.avg, err: paired(b.all, v.all) }),
      err => (err.message === 'cancelled' ? Promise.reject(err) : { id: t.id, slot: t.slot, note: t.note, error: err.message }),
    )));
    // each item at its best place (a ring in the ring slot it helps most)
    const best = new Map();
    for (const r of rows) {
      const o = best.get(r.id);
      if (!o || (r.delta ?? -Infinity) > (o.delta ?? -Infinity)) best.set(r.id, r);
    }
    post({ op: 'result', job, baseline: { v: b.avg, sd: b.sd }, rows: [...best.values()], missing, unknownWorn, worn, offhand, iterations });
  }

  post({ op: 'loaded' });
})();

/* Shadow Priest BiS Tracker — app logic (no build step, no dependencies) */
'use strict';
(() => {
  const LS_KEY = 'spbis.state.v1';
  const LS_OLD_SYNC = 'spbis.sync.v1'; // old GitHub-token sync, removed
  const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const RAID_LENGTH_MS = 3.5 * 3600e3;
  const ICON = (name, size = 'large') => `https://wow.zamimg.com/images/wow/icons/${size}/${name}.jpg`;
  const ORDER = new Map(ITEMS.map((it, i) => [String(it.id), i]));
  const SLOT_BY_KEY = Object.fromEntries(SLOTS.map(s => [s.key, s]));
  const REAL_ICON = (META.currency && META.currency[3469] && META.currency[3469].i) || 'inv_misc_coin_16';

  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  /* ================= state ================= */
  function defaultState() {
    const have = {};
    STARTING_GEAR.forEach(id => { have[id] = true; });
    return {
      v: 1, updatedAt: 0,
      charName: 'Shadow Priest',
      have, skip: {}, runs: {}, reals: 0,
      enchants: {}, raid: { day: 5, time: '20:00' },
      checklist: DEFAULT_RAID_CHECKLIST.map((t, i) => ({ id: 'd' + i, t, done: false })),
      notes: '', custom: [], showSide: false,
      rules: Object.fromEntries(RULES.map(r => [r.key, r.def])),
    };
  }
  function migrate(s) {
    const d = defaultState();
    if (!s || typeof s !== 'object') return d;
    const out = { ...d, ...s };
    for (const k of ['have', 'skip', 'runs', 'enchants']) if (!out[k] || typeof out[k] !== 'object') out[k] = {};
    if (!Array.isArray(out.custom)) out.custom = [];
    if (!Array.isArray(out.checklist)) out.checklist = d.checklist;
    if (!out.raid || typeof out.raid !== 'object') out.raid = d.raid;
    out.rules = { ...d.rules, ...(out.rules && typeof out.rules === 'object' ? out.rules : {}) };
    for (const r of RULES) out.rules[r.key] = !!out.rules[r.key];
    out.reals = Math.max(0, parseInt(out.reals, 10) || 0);
    out.updatedAt = Number(out.updatedAt) || 0;
    return out;
  }
  let S;
  try { S = migrate(JSON.parse(localStorage.getItem(LS_KEY))); } catch { S = defaultState(); }

  const UI = {
    tab: ['character', 'plan', 'raid', 'settings'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'character',
    slot: 'head',
  };

  function persist() { localStorage.setItem(LS_KEY, JSON.stringify(S)); }
  function commit({ silent = false } = {}) {
    S.updatedAt = Date.now();
    persist();
    queuePush();
    if (!silent) render();
  }

  /* ================= item helpers ================= */
  function allItems() {
    return ITEMS.concat(S.custom.map(c => ({ ...c, custom: true })));
  }
  const findItem = id => allItems().find(i => String(i.id) === String(id));
  const rankV = it => (RANKS[it.r] || RANKS.Option).v;
  const isOwned = it => !!S.have[it.id];
  const isSkipped = it => !!S.skip[it.id];
  const RULE_BY_KEY = Object.fromEntries(RULES.map(r => [r.key, r]));
  const isExcluded = it => !!(it.cat && S.rules[it.cat]);
  const isPursuable = it => !isExcluded(it) && !isSkipped(it);
  const activeRules = () => RULES.filter(r => S.rules[r.key]);
  function rulesSummary() {
    const on = activeRules().map(r => r.label.replace(/^No /, '').replace(/ quest chain$/, ''));
    return on.length ? 'No ' + on.join(', no ') : 'All sources allowed';
  }
  const quality = it => it.custom ? (it.q ?? 1) : ((META.item[it.id] || {}).q ?? 1);
  const iconOf = it => it.custom ? (it.icon || 'inv_misc_questionmark') : ((META.item[it.id] || {}).i || 'inv_misc_questionmark');
  const linkOf = it => it.custom ? (it.wh ? `${WOWHEAD}/item=${it.wh}` : null) : `${WOWHEAD}/item=${it.id}`;
  const byRank = (a, b) => rankV(b) - rankV(a) || (ORDER.get(String(a.id)) ?? 999) - (ORDER.get(String(b.id)) ?? 999);
  function instKeyOf(it) {
    if (it.custom) return 'c:' + (it.instName || 'Custom');
    if (it.boss) return BOSSES[it.boss].inst;
    return it.inst;
  }
  function instOf(key) {
    if (key.startsWith('c:')) return { name: key.slice(2), short: key.slice(2), kind: 'custom' };
    return INSTANCES[key];
  }

  function slotInfo(key) {
    const cap = SLOT_BY_KEY[key].cap;
    const items = allItems().filter(i => i.slot === key);
    const owned = items.filter(isOwned).sort(byRank);
    const equipped = owned.slice(0, cap);
    const worst = equipped.length < cap ? 0 : rankV(equipped[cap - 1]);
    const pool = items.filter(i => isOwned(i) || isPursuable(i)).sort(byRank);
    const target = pool.slice(0, cap).map(rankV);
    const posDone = [];
    for (let i = 0; i < cap; i++) {
      posDone.push(target[i] === undefined ? true : !!equipped[i] && rankV(equipped[i]) >= target[i]);
    }
    const open = items.filter(i => !isOwned(i) && isPursuable(i));
    const upgrades = open.filter(i => rankV(i) > worst).sort(byRank);
    const sidegrades = worst > 0 ? open.filter(i => rankV(i) === worst).sort(byRank) : [];
    return { key, cap, items, owned, equipped, worst, target, posDone, done: posDone.filter(Boolean).length, upgrades, sidegrades };
  }
  function allSlotInfo() { return Object.fromEntries(SLOTS.map(s => [s.key, slotInfo(s.key)])); }

  function itemStatus(it, inf) {
    if (inf.equipped.includes(it)) return ['equipped', 'Equipped'];
    if (isOwned(it)) return ['bags', 'In bags'];
    if (isExcluded(it)) return ['excluded', RULE_BY_KEY[it.cat].short];
    if (isSkipped(it)) return ['skipped', 'Skipped'];
    if (inf.upgrades.includes(it)) return ['upgrade', 'Upgrade'];
    if (inf.sidegrades.includes(it)) return ['sidegrade', 'Sidegrade'];
    return ['lower', 'Not better'];
  }

  function progress(infos = allSlotInfo()) {
    let done = 0, total = 0, ups = 0;
    for (const s of SLOTS) { done += infos[s.key].done; total += s.cap; ups += infos[s.key].upgrades.length; }
    return { done, total, ups, pct: Math.round((done / total) * 100) };
  }

  function planGroups(infos = allSlotInfo(), includeSide = S.showSide) {
    const groups = new Map();
    for (const s of SLOTS) {
      const inf = infos[s.key];
      const list = inf.upgrades.map(it => ({ it, side: false }))
        .concat(includeSide ? inf.sidegrades.map(it => ({ it, side: true })) : []);
      for (const e of list) {
        const key = instKeyOf(e.it);
        if (!groups.has(key)) groups.set(key, { key, inst: instOf(key), entries: [], ups: 0, gain: 0 });
        const g = groups.get(key);
        e.slot = s; e.replaces = inf.equipped.length >= inf.cap ? inf.equipped[inf.cap - 1] : null;
        g.entries.push(e);
        if (!e.side) { g.ups++; g.gain += rankV(e.it) - inf.worst; }
      }
    }
    return [...groups.values()];
  }
  const sortGroups = gs => gs.sort((a, b) => b.ups - a.ups || b.gain - a.gain || a.inst.name.localeCompare(b.inst.name));

  /* ================= small renderers ================= */
  function slotIcon(it, cls = '') {
    return `<span class="slot q${quality(it)} ${cls}"><img src="${ICON(iconOf(it))}" alt="" loading="lazy"></span>`;
  }
  function itemLink(it, extra = '') {
    const href = linkOf(it);
    const name = esc(it.name);
    return href
      ? `<a class="iname q${quality(it)} ${extra}" href="${href}" target="_blank" rel="noopener">${name}</a>`
      : `<span class="iname q${quality(it)} ${extra}">${name}</span>`;
  }
  const rankBadge = r => `<span class="rank ${(RANKS[r] || RANKS.Option).cls}">${esc((RANKS[r] || RANKS.Option).label)}</span>`;
  const npcLink = b => b.npc ? `<a href="${WOWHEAD}/npc=${b.npc}" target="_blank" rel="noopener">${esc(b.name)}</a>` : esc(b.name);
  const questLink = q => `<a href="${WOWHEAD}/quest=${q.id}" target="_blank" rel="noopener">${esc(q.name)}</a>`;
  const coin = n => `<span class="coin"><img src="${ICON(REAL_ICON, 'small')}" alt="">${n}</span>`;

  function sourceHTML(it, { withInst = true } = {}) {
    const bits = [];
    if (it.custom) {
      const where = [it.bossName, it.instName].filter(Boolean).map(esc).join(' · ');
      bits.push(where || 'Custom item');
      bits.push('<span class="chip">Custom</span>');
    } else if (it.boss) {
      const b = BOSSES[it.boss];
      const inst = INSTANCES[b.inst];
      if (it.cost) bits.push(`${npcLink(b)} · ${coin(it.cost)} Reals`);
      else bits.push(`${npcLink(b)}${withInst ? ' · ' + esc(inst.name) : ''}`);
      if (b.wing) bits.push(`<span class="chip wing">${esc(b.wing)} side</span>`);
      if (b.tag) bits.push(`<span class="chip rare">${esc(b.tag)}</span>`);
    } else if (it.inst) {
      bits.push(esc(INSTANCES[it.inst].name));
    }
    if (it.quest) bits.push(`<span class="chip quest">Quest: ${questLink(it.quest)}</span>`);
    if (it.note) bits.push(`<span class="chip">${esc(it.note)}</span>`);
    return bits.join(' ');
  }

  /* ================= header / tabs ================= */
  function nextRaid() {
    const [h, m] = String(S.raid.time || '20:00').split(':').map(Number);
    const now = new Date();
    const d = new Date(now);
    d.setHours(h || 0, m || 0, 0, 0);
    d.setDate(d.getDate() + ((Number(S.raid.day) - now.getDay() + 7) % 7));
    if (d.getTime() + RAID_LENGTH_MS < now.getTime()) d.setDate(d.getDate() + 7);
    return d;
  }
  function countdownParts() {
    const d = nextRaid();
    const ms = d - Date.now();
    if (ms <= 0) return { live: true, text: 'Raid is on — good luck!' };
    const days = Math.floor(ms / 864e5), hrs = Math.floor((ms % 864e5) / 36e5), mins = Math.floor((ms % 36e5) / 6e4), secs = Math.floor((ms % 6e4) / 1e3);
    return { live: false, text: `${days ? days + 'd ' : ''}${hrs}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s` };
  }
  const raidWhen = () => `${DAYS[S.raid.day]} ${esc(S.raid.time)}`;
  function raidTimerHTML() {
    const c = countdownParts();
    return `<div class="rt-label">Guild raid · ${raidWhen()}</div><div class="rt-big ${c.live ? 'live' : ''}">${esc(c.text)}</div>`;
  }

  function renderHeader(p) {
    return `
    <header class="topbar frame">
      <div class="portrait"><img src="${ICON('spell_shadow_shadowform')}" alt="Shadowform"><span class="lvl">60</span></div>
      <div class="who">
        <input class="charname" data-bind="charName" value="${esc(S.charName)}" maxlength="24" aria-label="Character name" spellcheck="false" title="Click to rename">
        <div class="sub">Level 60 Undead <span class="cls">Priest</span> · <span class="spec">Shadow</span></div>
        <div class="xp" title="Slots where you own the best item you can get under your rules">
          <div class="fill" style="width:${p.pct}%"></div>
          <div class="txt">Pre-raid BiS · ${p.done} / ${p.total} slots · ${p.pct}%</div>
        </div>
      </div>
      <div class="raid" id="raidTimer">${raidTimerHTML()}</div>
    </header>`;
  }

  function renderTabs(p) {
    const tabs = [
      ['character', 'Character', ''],
      ['plan', 'Loot Plan', p.ups ? `<span class="badge">${p.ups}</span>` : ''],
      ['raid', 'Raid Prep', ''],
      ['settings', 'Settings & Sync', ''],
    ];
    return `<nav class="tabs" role="tablist">
      ${tabs.map(([k, l, b]) => `<button class="tab ${UI.tab === k ? 'active' : ''}" role="tab" aria-selected="${UI.tab === k}" data-act="tab" data-tab="${k}">${l}${b}</button>`).join('')}
      <span class="spacer"></span>
      <button class="sync-pill ${syncUI.status}" data-act="tab" data-tab="settings" data-sync-pill title="Cloud sync">${syncPillInner()}</button>
    </nav>`;
  }

  /* ================= character view ================= */
  function dollSlot(inf, idx, side) {
    const s = SLOT_BY_KEY[inf.key];
    const it = inf.equipped[idx];
    const label = s.cap > 1 ? `${s.name.replace(/s$/, '')} ${idx + 1}` : s.name;
    const done = inf.posDone[idx];
    const pip = done ? '<i class="pip ok" title="Best you can get">✓</i>' : '<i class="pip up" title="Upgrade available">▲</i>';
    const img = it ? ICON(iconOf(it)) : ICON('inventoryslot_' + s.icon);
    return `<button class="dslot ${side} ${UI.slot === inf.key ? 'sel' : ''}" data-act="slot" data-slot="${inf.key}" aria-label="${esc(label)}">
      <span class="slot ${it ? 'q' + quality(it) : 'empty'}"><img src="${img}" alt="">${pip}</span>
      <span class="dtext"><span class="dlabel">${esc(label)}</span>
        ${it ? `<span class="dname q${quality(it)}">${esc(it.name)}</span>` : '<span class="dname none">Nothing from the list yet</span>'}
      </span>
    </button>`;
  }

  function renderCharacter(infos, p, groups) {
    const left = ['head', 'neck', 'shoulder', 'back', 'chest', 'wrist'];
    const right = ['hands', 'waist', 'legs', 'feet'];
    const top = sortGroups(groups.filter(g => g.inst.kind === 'dungeon' || g.inst.kind === 'custom'))[0];
    const realsNeed = needReals(infos);
    const wpn = infos.weapon.equipped[0];
    return `
    <div class="char-layout">
      <section class="frame">
        <div class="frame-title">${esc(S.charName)}<small>Click a slot to see your options · <a href="#settings" data-act="tab" data-tab="settings" class="rules-link">${esc(rulesSummary())}</a></small></div>
        <div class="doll">
          <div class="col left">${left.map(k => dollSlot(infos[k], 0, 'left')).join('')}</div>
          <div class="doll-center">
            <div class="stat"><b>${p.done}/${p.total}</b><span>Slots at best</span></div>
            <div class="stat"><b>${p.ups}</b><span>Upgrades to chase</span></div>
            ${S.rules.reals ? '' : `<div class="stat"><b>${realsNeed ? `${S.reals}/${realsNeed}` : '✓'}</b><span>Undermine Reals</span></div>`}
            <div class="stat next"><b>${top ? esc(top.inst.name) : 'All done!'}</b><span>${top ? `Best next run · ${plural(top.ups, 'upgrade')}` : 'Nothing left to farm'}</span></div>
            <div class="legend"><span><i class="pip ok">✓</i>Best you can get</span><span><i class="pip up">▲</i>Upgrade available</span></div>
          </div>
          <div class="col right">${right.map(k => dollSlot(infos[k], 0, 'right')).join('')}
            ${dollSlot(infos.ring, 0, 'right')}${dollSlot(infos.ring, 1, 'right')}
            ${dollSlot(infos.trinket, 0, 'right')}${dollSlot(infos.trinket, 1, 'right')}
          </div>
          <div class="doll-bottom">
            ${dollSlot(infos.weapon, 0, '')}
            <div class="dslot ghost" title="Off-hand is locked: you use a two-handed staff">
              <span class="slot ${wpn ? 'q' + quality(wpn) : 'empty'}"><img src="${wpn ? ICON(iconOf(wpn)) : ICON('inventoryslot_offhand')}" alt=""></span>
              <span class="dtext"><span class="dlabel">Off Hand</span><span class="dname none">2H staff</span></span>
            </div>
            ${dollSlot(infos.wand, 0, '')}
          </div>
        </div>
      </section>
      ${renderSlotPanel(infos[UI.slot])}
    </div>`;
  }

  function itemRow(it, inf) {
    const [st, label] = itemStatus(it, inf);
    const owned = isOwned(it);
    const skipBtn = (!isExcluded(it) && !owned)
      ? `<button class="btn dark sm" data-act="skip" data-id="${esc(it.id)}" title="${isSkipped(it) ? 'Put back on your list' : "Not going for this one (too hard, don't want it…)"}">${isSkipped(it) ? 'Unskip' : 'Skip'}</button>` : '';
    const delBtn = it.custom ? `<button class="btn dark sm" data-act="delcustom" data-id="${esc(it.id)}" title="Remove custom item">Remove</button>` : '';
    return `<div class="irow st-${st}">
      ${slotIcon(it)}
      <div>
        <div class="ititle">${itemLink(it)} ${rankBadge(it.r)} <span class="status">${esc(label)}</span></div>
        <div class="isrc">${sourceHTML(it)}</div>
      </div>
      <div class="iact">
        ${skipBtn}${delBtn}
        <button class="check ${owned ? 'on' : ''}" data-act="have" data-id="${esc(it.id)}" aria-pressed="${owned}" title="${owned ? 'I have this' : 'Mark as obtained'}">✓</button>
      </div>
    </div>`;
  }

  function renderSlotPanel(inf) {
    const s = SLOT_BY_KEY[inf.key];
    const main = inf.items.filter(i => !isExcluded(i) || isOwned(i)).sort(byRank);
    const excluded = inf.items.filter(i => isExcluded(i) && !isOwned(i)).sort(byRank);
    const catsIn = list => [...new Set(list.map(i => RULE_BY_KEY[i.cat].short))];
    const allDone = inf.done === inf.cap;
    const verdict = allDone
      ? `<span class="verdict ok">✓ Best you can get</span>`
      : `<span class="verdict up">▲ ${plural(inf.upgrades.length, 'upgrade')} to chase</span>`;
    const capNote = inf.cap > 1 ? `You wear two, so the two best items you own are equipped. ` : '';
    let hint = `${capNote}Tick ✓ when you get an item. Hover a name for the Wowhead tooltip.`;
    const betterHidden = excluded.filter(i => rankV(i) > inf.worst);
    if (allDone && betterHidden.length) {
      hint = `${capNote}Anything better here is hidden by your rules (${esc(catsIn(betterHidden).join(', '))}), so this is as good as it gets. You can change the rules under Settings.`;
    }
    return `
    <section class="frame" style="padding:0 16px 16px">
      <div class="frame-title">${esc(s.name)}<small>From the Wowhead Phase 1 guide</small></div>
      <div class="panel-head"><h2>${esc(s.name)}</h2>${verdict}</div>
      <p class="hint">${hint}</p>
      ${main.map(it => itemRow(it, inf)).join('') || '<p class="empty-note">No options on your path for this slot.</p>'}
      ${excluded.length ? `<details class="fold"><summary>Hidden by your rules: ${esc(catsIn(excluded).join(' / '))} (${excluded.length})</summary><div>
        <p class="hint">Your rules: ${esc(rulesSummary())}. Change them under Settings. If one of these comes your way anyway, tick it.</p>
        ${excluded.map(it => itemRow(it, inf)).join('')}</div></details>` : ''}
      <details class="fold"><summary>Add your own item (raid loot, etc.)</summary><div>
        <form class="addform" data-form="custom">
          <label class="full">Item name<input type="text" name="name" required maxlength="60" placeholder="e.g. Robe of Volatile Power"></label>
          <label>Wowhead item ID (optional)<input type="number" name="wh" min="1" placeholder="number in the Wowhead link"></label>
          <label>Rank<select name="r">${Object.keys(RANKS).map(r => `<option ${r === 'BiS' ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
          <label>Where (dungeon / raid)<input type="text" name="instName" maxlength="40" placeholder="e.g. Molten Core"></label>
          <label>Boss<input type="text" name="bossName" maxlength="40" placeholder="e.g. Baron Geddon"></label>
          <input type="hidden" name="slot" value="${inf.key}">
          <div class="full"><button class="btn" type="submit">Add to ${esc(s.name)}</button></div>
        </form>
      </div></details>
    </section>`;
  }

  /* ================= loot plan ================= */
  function needReals(infos) {
    let need = 0;
    for (const s of SLOTS) for (const it of infos[s.key].upgrades) if (it.cost) need += it.cost;
    return need;
  }

  function planRow(e) {
    const it = e.it;
    const canBuy = it.cost && S.reals >= it.cost;
    const quest = it.quest ? ` · <span class="chip quest">Quest: ${questLink(it.quest)}</span>` : '';
    const rep = e.replaces ? ` · <span class="rep">replaces ${esc(e.replaces.name)}</span>` : '';
    return `<div class="prow ${e.side ? 'side' : ''} ${canBuy ? 'can-buy' : ''}">
      <button class="check" data-act="have" data-id="${esc(it.id)}" title="Got it!" aria-label="Got ${esc(it.name)}">✓</button>
      ${slotIcon(it)}
      <div>${itemLink(it)}
        <div class="meta">${esc(e.slot.name)}${it.cost ? ` · ${coin(it.cost)}${canBuy ? ' <b style="color:var(--gold)">can buy now!</b>' : ''}` : ''}${quest}${e.side ? ' · sidegrade' : ''}${rep}</div>
      </div>
      ${rankBadge(it.r)}
    </div>`;
  }

  function groupCard(g) {
    const inst = g.inst;
    const byBoss = new Map();
    for (const e of g.entries) {
      const bk = e.it.custom ? (e.it.bossName || '') : (e.it.boss || '');
      if (!byBoss.has(bk)) byBoss.set(bk, []);
      byBoss.get(bk).push(e);
    }
    const bossOrder = [...byBoss.keys()].sort((a, b) => {
      const ka = Object.keys(BOSSES).indexOf(a), kb = Object.keys(BOSSES).indexOf(b);
      return (ka < 0 ? 999 : ka) - (kb < 0 ? 999 : kb);
    });
    const showRuns = inst.kind === 'dungeon' || inst.kind === 'custom';
    const runs = S.runs[g.key] || 0;
    const icon = g.key === 'pix' ? ICON(REAL_ICON, 'medium') : null;
    return `<article class="frame icard">
      <div class="frame-title"><span class="t">${icon ? `<img src="${icon}" alt="">` : ''}${esc(inst.name)}</span>
        <span class="count">${g.ups ? plural(g.ups, 'upgrade') : 'sidegrades'}</span></div>
      ${inst.note ? `<p class="inote">${esc(inst.note)}</p>` : ''}
      ${showRuns ? `<div class="runs">Runs <button class="btn dark sm" data-act="run" data-inst="${esc(g.key)}" data-d="-1" aria-label="One run less">−</button><b>${runs}</b><button class="btn dark sm" data-act="run" data-inst="${esc(g.key)}" data-d="1" aria-label="One run more">+</button></div>` : ''}
      ${g.key === 'pix' ? realsBox(g) : ''}
      ${bossOrder.map(bk => {
        const b = BOSSES[bk];
        const showBoss = bk && g.key !== 'pix';
        const head = showBoss ? `<div class="boss">${b ? npcLink(b) : esc(bk)}${b && b.wing ? ` <span class="chip wing">${esc(b.wing)} side</span>` : ''}${b && b.tag ? ` <span class="chip rare">${esc(b.tag)}</span>` : ''}</div>` : '';
        return head + byBoss.get(bk).sort((x, y) => byRank(x.it, y.it)).map(planRow).join('');
      }).join('')}
    </article>`;
  }

  function realsBox(g) {
    const need = g.entries.filter(e => !e.side).reduce((n, e) => n + (e.it.cost || 0), 0);
    const pct = need ? Math.min(100, Math.round((S.reals / need) * 100)) : 100;
    return `<div class="reals">
      <label>Reals in your bags <input type="number" min="0" max="9999" data-bind="reals" value="${S.reals}"></label>
      <div class="xp gold"><div class="fill" style="width:${pct}%"></div><div class="txt">${S.reals} / ${need} Reals for your upgrades</div></div>
    </div>`;
  }

  function renderPlan(infos, groups) {
    const sorted = sortGroups(groups.slice());
    const dungeons = sorted.filter(g => g.inst.kind === 'dungeon' || g.inst.kind === 'custom');
    const others = sorted.filter(g => !(g.inst.kind === 'dungeon' || g.inst.kind === 'custom'));
    const kindOrder = { vendor: 0, quest: 1, long: 2 };
    others.sort((a, b) => (kindOrder[a.inst.kind] ?? 9) - (kindOrder[b.inst.kind] ?? 9));
    const active = new Set(groups.map(g => g.key));
    const cleared = Object.entries(INSTANCES).filter(([k, v]) => v.kind === 'dungeon' && !active.has(k)).map(([, v]) => v.name);
    const pixDone = !active.has('pix') && !S.rules.reals;
    return `
      <div class="plan-bar">
        <p>Every upgrade still open for you, grouped by where it drops, with the best runs first. Tick ✓ when it drops and it disappears from here.<br>
          <span class="rules-line">Your rules: ${esc(rulesSummary())} · <a href="#settings" data-act="tab" data-tab="settings">change</a></span></p>
        <button class="toggle" data-act="toggleside"><span class="check ${S.showSide ? 'on' : ''}">✓</span> Show sidegrades</button>
      </div>
      ${dungeons.length ? `<div class="cards">${dungeons.map(groupCard).join('')}</div>` : '<p class="empty-note">No dungeon upgrades left. Time to raid!</p>'}
      ${others.length || pixDone ? `<h2 class="frame-title" style="margin:34px 0 18px;background:none;border:0">Quests, vendor &amp; long-term goals</h2>
        <div class="cards">${others.map(groupCard).join('')}${pixDone ? `<article class="frame icard"><div class="frame-title"><span class="t"><img src="${ICON(REAL_ICON, 'medium')}" alt="">${esc(INSTANCES.pix.name)}</span><span class="count">done</span></div><p class="inote">Nothing left to buy here. Keep farming Reals for later.</p></article>` : ''}</div>` : ''}
      ${cleared.length ? `<p class="done-list"><b>Nothing left for you in:</b> ${cleared.map(esc).join(' · ')}</p>` : ''}
    `;
  }

  /* ================= raid prep ================= */
  function renderRaid(p) {
    const c = countdownParts();
    const ench = ENCHANTS;
    const enchDone = ench.filter(e => S.enchants[e.key]).length;
    const clDone = S.checklist.filter(x => x.done).length;
    return `
    <section class="parchment">
      <h2>Guild Raid</h2>
      <div class="countdown ${c.live ? 'live' : ''}" id="bigCountdown">${esc(c.text)}</div>
      <div class="when">${raidWhen()} · change it under Settings</div>
      <div class="ready-row">
        <div><b>${p.pct}%</b><span>Pre-raid BiS</span></div>
        <div><b>${enchDone}/${ench.length}</b><span>Enchants</span></div>
        <div><b>${clDone}/${S.checklist.length}</b><span>Raid checklist</span></div>
      </div>
      <div class="pcols">
        <div>
          <h3>Raid night checklist</h3>
          <ul class="plist">
            ${S.checklist.map(x => `<li class="${x.done ? 'done' : ''}">
              <button class="check ${x.done ? 'on' : ''}" data-act="cl" data-id="${esc(x.id)}" aria-pressed="${x.done}">✓</button>
              <span class="grow">${esc(x.t)}</span>
              <button class="x" data-act="cldel" data-id="${esc(x.id)}" title="Remove" aria-label="Remove ${esc(x.t)}">×</button></li>`).join('')}
          </ul>
          <form class="addline" data-form="cl"><input type="text" name="t" maxlength="80" placeholder="Add something to bring or do…" required><button class="btn sm" type="submit">Add</button></form>
          <div style="margin-top:10px"><button class="btn dark sm" data-act="clreset">Untick all (next raid)</button></div>
        </div>
        <div>
          <h3>Enchants</h3>
          <p class="small" style="margin:0 0 6px;font-size:13px;color:#6b4a22">From the guide. You don't craft these yourself: ask a guild enchanter or leatherworker.</p>
          <ul class="plist">
            ${ench.map(e => {
              const on = !!S.enchants[e.key];
              const meta = (META[e.type] || {})[e.id] || {};
              return `<li class="${on ? 'done' : ''}">
                <button class="check ${on ? 'on' : ''}" data-act="ench" data-key="${e.key}" aria-pressed="${on}">✓</button>
                <span class="grow"><b>${esc(e.slot)}:</b> <a href="${WOWHEAD}/${e.type}=${e.id}" target="_blank" rel="noopener">${esc(meta.n || e.name)}</a><br><span class="small">${esc(e.how)}</span></span></li>`;
            }).join('')}
          </ul>
        </div>
      </div>
      <h3>Notes</h3>
      <textarea data-bind="notes" placeholder="Loot council notes, who has the Libram, what to ask the enchanter…">${esc(S.notes)}</textarea>
    </section>`;
  }

  /* ================= cloud sync (Firebase: Google sign-in + Firestore) ================= */
  const FB_VER = '13.4.0';
  const FB_URL = m => `https://www.gstatic.com/firebasejs/${FB_VER}/firebase-${m}.js`;
  const cloudReady = typeof FIREBASE_CONFIG === 'object' && !!FIREBASE_CONFIG && !!FIREBASE_CONFIG.apiKey;
  const syncUI = { status: 'off', msg: cloudReady ? 'Connecting…' : 'Cloud sync is not set up yet.', at: null, user: null, loading: cloudReady };
  let fb = null;          // { auth, db, authM, fsM }
  let unsub = null;       // Firestore listener
  let firstSnapshot = true;
  let pushTimer = null, pushing = false, again = false;

  function syncPillInner() {
    let label;
    if (!cloudReady) label = 'This browser only';
    else if (syncUI.loading) label = 'Connecting…';
    else if (!syncUI.user) label = 'Sign in to sync';
    else label = { ok: 'Synced', syncing: 'Syncing…', pending: 'Saving…', error: 'Sync error', off: 'Synced' }[syncUI.status] || 'Synced';
    return `<span class="dot"></span>${label}`;
  }
  function setSync(status, msg) {
    syncUI.status = status; syncUI.msg = msg; syncUI.at = new Date();
    document.querySelectorAll('[data-sync-pill]').forEach(el => { el.className = `sync-pill ${status}`; el.innerHTML = syncPillInner(); });
    const box = document.getElementById('syncBox');
    if (box) box.innerHTML = syncBoxInner();
  }
  function authErr(e) {
    const c = (e && e.code) || '';
    if (c === 'auth/unauthorized-domain') return 'Firebase does not allow this website yet. Add it under Authentication → Settings → Authorized domains.';
    if (c === 'auth/operation-not-allowed' || c === 'auth/configuration-not-found') return 'Google sign-in is not turned on in Firebase yet (Authentication → Sign-in method → Google).';
    if (c === 'auth/popup-blocked') return 'Your browser blocked the sign-in pop-up. Allow pop-ups for this site and try again.';
    if (c === 'auth/network-request-failed') return 'No connection to Google. Check your internet and try again.';
    return 'Sign-in failed: ' + ((e && e.message) || e);
  }
  function fsErr(e) {
    const c = (e && e.code) || '';
    if (c === 'permission-denied') return 'The database refused access. Check that the Firestore rules are published.';
    if (c === 'unavailable') return 'Offline. Your changes are saved here and sync when you are back online.';
    return 'Sync problem: ' + ((e && e.message) || e);
  }

  async function loadFirebase() {
    if (fb) return fb;
    const [appM, authM, fsM] = await Promise.all([import(FB_URL('app')), import(FB_URL('auth')), import(FB_URL('firestore'))]);
    const app = appM.initializeApp(FIREBASE_CONFIG);
    fb = { auth: authM.getAuth(app), db: fsM.getFirestore(app), authM, fsM };
    return fb;
  }
  // Layout: users/{uid}/characters/{charId}. This tracker uses one character, 'main';
  // a guild version can add more characters per account without moving any data.
  const MAIN_CHAR = 'main';
  const charDoc = uid => fb.fsM.doc(fb.db, 'users', uid, 'characters', MAIN_CHAR);

  async function initCloud() {
    if (!cloudReady) return;
    try {
      await loadFirebase();
      fb.authM.onAuthStateChanged(fb.auth, user => {
        syncUI.loading = false;
        if (unsub) { unsub(); unsub = null; }
        syncUI.user = user ? { uid: user.uid, name: user.displayName || 'you' } : null;
        if (user) {
          firstSnapshot = true;
          setSync('syncing', 'Loading your progress…');
          listen(user.uid);
        } else {
          setSync('off', 'Not signed in on this computer.');
        }
        render();
      });
    } catch (e) {
      syncUI.loading = false;
      setSync('error', 'Could not load Google sign-in: ' + ((e && e.message) || e));
    }
  }

  function applyRemote(d, msg) {
    try {
      S = migrate(JSON.parse(d.data));
      persist(); render();
      setSync('ok', msg);
    } catch { setSync('error', 'The saved cloud progress could not be read.'); }
  }

  function listen(uid) {
    unsub = fb.fsM.onSnapshot(charDoc(uid), snap => {
      if (snap.metadata.hasPendingWrites) return; // echo of our own save
      const d = snap.exists() ? snap.data() : null;
      const wasFirst = firstSnapshot;
      firstSnapshot = false;
      if (!d || typeof d.data !== 'string') { // nothing in the cloud yet: upload this computer's progress
        if (!S.updatedAt) { S.updatedAt = Date.now(); persist(); }
        push();
        return;
      }
      const remoteAt = Number(d.updatedAt) || 0;
      if (remoteAt > S.updatedAt) {
        applyRemote(d, wasFirst ? 'Loaded your progress from the cloud.' : 'Updated from your other computer.');
      } else if (remoteAt < S.updatedAt) {
        const useRemote = wasFirst && confirm(
          `You already have saved progress in the cloud (last saved ${new Date(remoteAt).toLocaleString()}).\n\n` +
          'OK = load that progress on this computer (recommended)\nCancel = replace it with this computer\'s progress');
        if (useRemote) applyRemote(d, 'Loaded your progress from the cloud.');
        else push();
      } else {
        setSync('ok', 'Up to date.');
      }
    }, e => setSync('error', fsErr(e)));
  }

  function queuePush() {
    if (!syncUI.user) return;
    clearTimeout(pushTimer);
    setSync('pending', 'Saving…');
    pushTimer = setTimeout(push, 800);
  }
  async function push() {
    if (!syncUI.user || !fb) return;
    clearTimeout(pushTimer); pushTimer = null;
    if (pushing) { again = true; return; }
    pushing = true;
    setSync('syncing', 'Saving…');
    try {
      await fb.fsM.setDoc(charDoc(syncUI.user.uid), {
        v: 1, ...CHARACTER, name: S.charName, updatedAt: S.updatedAt, data: JSON.stringify(S), savedAt: fb.fsM.serverTimestamp(),
      });
      setSync('ok', 'Saved to the cloud.');
    } catch (e) {
      setSync('error', fsErr(e));
    } finally {
      pushing = false;
      if (again) { again = false; push(); }
    }
  }

  async function signIn() {
    try {
      if (!fb) await loadFirebase();
      const provider = new fb.authM.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' }); // always let you pick which Google account
      setSync('syncing', 'Waiting for Google sign-in…');
      await fb.authM.signInWithPopup(fb.auth, provider);
    } catch (e) {
      const c = (e && e.code) || '';
      if (c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request') setSync('off', 'Sign-in cancelled.');
      else setSync('error', authErr(e));
    }
  }
  async function signOutCloud() {
    if (!fb || !confirm('Sign out on this computer? Your progress stays saved here and in the cloud.')) return;
    if (pushTimer) await push();
    await fb.authM.signOut(fb.auth);
  }

  function syncBoxInner() {
    const time = syncUI.at ? ` · ${syncUI.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    if (!cloudReady) {
      return `<div class="syncstate">${esc(syncUI.msg)}</div>
        <p>Progress is saved in this browser. Use the backup code below to move it by hand.</p>`;
    }
    if (syncUI.loading) return `<div class="syncstate">Connecting…</div>`;
    if (syncUI.user) {
      return `<div class="syncstate ${syncUI.status}">● ${esc(syncUI.msg)}${time}</div>
        <p>Signed in as <b>${esc(syncUI.user.name)}</b>. Every change is saved to the cloud straight away and shows up on your other computers, even while both are open.</p>
        <div class="row"><button class="btn" data-act="syncnow">Sync now</button><button class="btn dark" data-act="signout">Sign out</button></div>`;
    }
    return `${syncUI.status === 'error' ? `<div class="syncstate error">${esc(syncUI.msg)}</div>` : ''}
      <p>Sign in with Google on every computer you play on and your progress follows you. Nothing to copy or paste, and only you can see your data.</p>
      <div class="row"><button class="btn gbtn" data-act="signin"><span class="g">G</span> Sign in with Google</button></div>
      <p class="fineprint">Google asks which account to use. Pick the same one on every computer.</p>`;
  }

  function rulesCard() {
    return `<section class="frame">
        <div class="frame-title">Your rules<small>Which gear sources to leave out</small></div>
        ${RULES.map(r => {
          const on = !!S.rules[r.key];
          const n = ITEMS.filter(i => i.cat === r.key).length;
          return `<button class="rule" data-act="rule" data-key="${r.key}" role="switch" aria-checked="${on}">
            <span class="check ${on ? 'on' : ''}">✓</span>
            <b>${esc(r.label)}</b>
            <small>${esc(r.desc)} (${plural(n, 'item')} in the guide.)</small>
          </button>`;
        }).join('')}
        <p class="fineprint" style="margin-top:10px">Hidden items stay visible per slot, greyed out under "Hidden by your rules". Items you already own always count.</p>
      </section>`;
  }

  function renderSettings() {
    return `<div class="settings">
      ${rulesCard()}
      <section class="frame">
        <div class="frame-title">Cloud sync<small>Same progress on every computer</small></div>
        <div id="syncBox">${syncBoxInner()}</div>
      </section>
      <section class="frame">
        <div class="frame-title">Raid night<small>Used for the countdown</small></div>
        <div class="row"><label for="raidDay">Day</label>
          <select id="raidDay" data-bind="raidDay">${DAYS.map((d, i) => `<option value="${i}" ${Number(S.raid.day) === i ? 'selected' : ''}>${d}</option>`).join('')}</select>
          <label for="raidTime">Time</label><input id="raidTime" type="time" data-bind="raidTime" value="${esc(S.raid.time)}">
        </div>
        <div class="frame-title" style="margin-top:18px">Backup<small>Copy your progress by hand</small></div>
        <p>Copy this code and paste it on another computer under Import. Works without signing in.</p>
        <textarea readonly id="exportCode" aria-label="Export code">${esc(exportCode())}</textarea>
        <div class="row" style="margin-top:8px"><button class="btn dark" data-act="copyexport">Copy code</button></div>
        <form data-form="import"><textarea name="code" placeholder="Paste a backup code here…" aria-label="Import code"></textarea>
          <div class="row" style="margin-top:8px"><button class="btn" type="submit">Import</button></div></form>
      </section>
      <section class="frame">
        <div class="frame-title">About<small>Where the data comes from</small></div>
        <p>Gear list from the <a href="${GUIDE_URL}" target="_blank" rel="noopener">Wowhead Shadow Priest BiS guide for WoW: Forever</a> by Jereico (Phase 1, updated 2026/12/08).</p>
        <p>Always filtered for you: Undead (Horde) quests and reputations, and a 2H staff (no one-handers or off-hands). Your rules on top of that: ${esc(rulesSummary())}.</p>
        <p>Started with: Felcloth Shoulders and Hands of Power.</p>
        <div class="row"><button class="btn dark" data-act="reset">Reset all progress</button></div>
      </section>
    </div>`;
  }

  function exportCode() {
    return btoa(unescape(encodeURIComponent(JSON.stringify(S))));
  }

  /* ================= render ================= */
  const app = document.getElementById('app');
  function render() {
    const infos = allSlotInfo();
    const p = progress(infos);
    const groups = planGroups(infos);
    let body = '';
    if (UI.tab === 'character') body = renderCharacter(infos, p, groups);
    else if (UI.tab === 'plan') body = renderPlan(infos, groups);
    else if (UI.tab === 'raid') body = renderRaid(p);
    else body = renderSettings();

    const active = document.activeElement;
    const keepBind = active && active.dataset && active.dataset.bind;
    app.innerHTML = `
      ${renderHeader(p)}
      ${renderTabs(p)}
      <main class="frame view" role="tabpanel">${body}</main>
      <footer class="foot">Data: <a href="${GUIDE_URL}" target="_blank" rel="noopener">Wowhead · Shadow Priest BiS (WoW: Forever)</a> · Tooltips by Wowhead · Made for one very shadowy priest.</footer>`;
    if (keepBind) {
      const el = app.querySelector(`[data-bind="${keepBind}"]`);
      if (el) el.focus();
    }
    const whApi = (window.WH && window.WH.Tooltips) || window.$WowheadPower;
    if (whApi && whApi.refreshLinks) {
      try { whApi.refreshLinks(); } catch { /* ignore */ }
    }
  }

  /* ================= toast ================= */
  const toastEl = document.getElementById('toast');
  let toastTimer = null;
  function toast(html, undo) {
    toastEl.innerHTML = `<span>${html}</span>${undo ? '<button class="btn sm" data-undo>Undo</button>' : ''}`;
    toastEl.hidden = false;
    toastEl.style.animation = 'none'; void toastEl.offsetWidth; toastEl.style.animation = '';
    const b = toastEl.querySelector('[data-undo]');
    if (b) b.onclick = () => { undo(); toastEl.hidden = true; };
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { toastEl.hidden = true; }, 6000);
  }

  /* ================= events ================= */
  const actions = {
    tab(b) {
      UI.tab = b.dataset.tab;
      history.replaceState(null, '', '#' + UI.tab);
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    slot(b) {
      UI.slot = b.dataset.slot;
      render();
      if (window.innerWidth <= 1020) {
        const panel = app.querySelector('.char-layout > section:last-child');
        if (panel) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    },
    have(b) {
      const it = findItem(b.dataset.id);
      if (!it) return;
      const before = JSON.stringify({ have: S.have, skip: S.skip });
      const undo = () => { const o = JSON.parse(before); S.have = o.have; S.skip = o.skip; commit(); };
      if (S.have[it.id]) {
        delete S.have[it.id];
        commit();
        toast(`Removed <b class="q${quality(it)}">${esc(it.name)}</b>`, undo);
        return;
      }
      S.have[it.id] = true;
      delete S.skip[it.id];
      commit();
      const inf = slotInfo(it.slot);
      const slotName = SLOT_BY_KEY[it.slot].name;
      const msg = inf.done === inf.cap
        ? `<b class="q${quality(it)}">${esc(it.name)}</b>, ${esc(slotName)} is done ✓`
        : `<b class="q${quality(it)}">${esc(it.name)}</b> looted!`;
      toast(msg, undo);
    },
    skip(b) {
      const it = findItem(b.dataset.id);
      if (!it) return;
      if (S.skip[it.id]) delete S.skip[it.id]; else S.skip[it.id] = true;
      commit();
    },
    delcustom(b) {
      const it = findItem(b.dataset.id);
      if (!it || !confirm(`Remove "${it.name}"?`)) return;
      S.custom = S.custom.filter(c => String(c.id) !== String(it.id));
      delete S.have[it.id]; delete S.skip[it.id];
      commit();
    },
    run(b) {
      const k = b.dataset.inst;
      S.runs[k] = Math.max(0, (S.runs[k] || 0) + Number(b.dataset.d));
      commit();
    },
    toggleside() { S.showSide = !S.showSide; commit(); },
    rule(b) {
      const r = RULE_BY_KEY[b.dataset.key];
      if (!r) return;
      const before = progress();
      S.rules[r.key] = !S.rules[r.key];
      commit();
      const after = progress();
      const n = ITEMS.filter(i => i.cat === r.key && !isOwned(i)).length;
      const diff = after.ups - before.ups;
      const change = diff ? ` Upgrades to chase: ${before.ups} → ${after.ups}.` : '';
      toast(S.rules[r.key]
        ? `<b>${esc(r.label)}</b> is on: ${plural(n, 'item')} hidden.${change}`
        : `<b>${esc(r.label)}</b> is off: ${plural(n, 'item')} back on your list.${change}`);
    },
    cl(b) { const x = S.checklist.find(c => c.id === b.dataset.id); if (x) { x.done = !x.done; commit(); } },
    cldel(b) { S.checklist = S.checklist.filter(c => c.id !== b.dataset.id); commit(); },
    clreset() { S.checklist.forEach(c => { c.done = false; }); commit(); },
    ench(b) { const k = b.dataset.key; if (S.enchants[k]) delete S.enchants[k]; else S.enchants[k] = true; commit(); },
    syncnow() { push(); },
    signin() { signIn(); },
    signout() { signOutCloud(); },
    copyexport() {
      const ta = document.getElementById('exportCode');
      const done = () => toast('Backup code copied');
      if (navigator.clipboard) navigator.clipboard.writeText(ta.value).then(done, () => { ta.select(); document.execCommand('copy'); done(); });
      else { ta.select(); document.execCommand('copy'); done(); }
    },
    reset() {
      if (!confirm('Reset ALL progress (items, runs, checklist, notes)? This cannot be undone.')) return;
      const keepName = S.charName;
      S = defaultState(); S.charName = keepName;
      commit();
      toast('Progress reset');
    },
  };

  app.addEventListener('click', e => {
    const b = e.target.closest('[data-act]');
    if (!b || !app.contains(b)) return;
    const fn = actions[b.dataset.act];
    if (fn) { e.preventDefault(); fn(b, e); }
  });

  app.addEventListener('change', e => {
    const t = e.target;
    switch (t.dataset.bind) {
      case 'charName': S.charName = t.value.trim() || 'Shadow Priest'; commit(); break;
      case 'reals': S.reals = Math.max(0, parseInt(t.value, 10) || 0); commit(); break;
      case 'raidDay': S.raid.day = Number(t.value); commit(); break;
      case 'raidTime': if (t.value) { S.raid.time = t.value; commit(); } break;
      default: break;
    }
  });
  app.addEventListener('input', e => {
    if (e.target.dataset.bind === 'notes') { S.notes = e.target.value; commit({ silent: true }); }
  });
  app.addEventListener('keydown', e => {
    if (e.key === 'Enter' && e.target.dataset.bind === 'charName') e.target.blur();
  });

  app.addEventListener('submit', async e => {
    const f = e.target;
    const kind = f.dataset.form;
    if (!kind) return;
    e.preventDefault();
    const data = Object.fromEntries(new FormData(f).entries());
    if (kind === 'custom') {
      const wh = parseInt(data.wh, 10) || null;
      const item = {
        id: 'c' + Date.now().toString(36), name: String(data.name).trim().slice(0, 60), slot: data.slot,
        r: RANKS[data.r] ? data.r : 'BiS', wh,
        instName: String(data.instName || '').trim().slice(0, 40) || 'Custom',
        bossName: String(data.bossName || '').trim().slice(0, 40),
      };
      if (!item.name) return;
      let found = !wh;
      if (wh) {
        try {
          const res = await fetch(`https://nether.wowhead.com/forever/tooltip/item/${wh}`);
          if (res.ok) {
            const j = await res.json();
            item.q = Number(j.quality ?? 1);
            item.icon = String(j.icon || '').replace(/[^a-z0-9_-]/gi, '') || undefined;
            found = true;
          }
        } catch { /* offline or blocked: keep question-mark icon */ }
      }
      S.custom.push(item);
      commit();
      toast(found
        ? `Added <b class="q${item.q ?? 1}">${esc(item.name)}</b> to ${esc(SLOT_BY_KEY[item.slot].name)}`
        : `Added <b>${esc(item.name)}</b>. Wowhead has no WoW: Forever item #${wh} (yet), so it gets a ? icon.`);
    } else if (kind === 'cl') {
      const t = String(data.t || '').trim().slice(0, 80);
      if (!t) return;
      S.checklist.push({ id: 'u' + Date.now().toString(36), t, done: false });
      commit();
      const inp = app.querySelector('form[data-form="cl"] input');
      if (inp) inp.focus();
    } else if (kind === 'import') {
      try {
        const s = JSON.parse(decodeURIComponent(escape(atob(String(data.code || '').trim()))));
        if (!confirm('Replace your current progress with the imported one?')) return;
        S = migrate(s);
        commit();
        toast('Progress imported');
      } catch {
        alert("That code doesn't look right. Copy the whole backup code and try again.");
      }
    }
  });

  /* ================= timers & sync triggers ================= */
  setInterval(() => {
    const el = document.getElementById('raidTimer');
    if (el) el.innerHTML = raidTimerHTML();
    const big = document.getElementById('bigCountdown');
    if (big) { const c = countdownParts(); big.textContent = c.text; big.classList.toggle('live', c.live); }
  }, 1000);

  window.addEventListener('pagehide', () => { if (pushTimer) push(); });
  window.addEventListener('storage', e => {
    if (e.key === LS_KEY && e.newValue) { try { S = migrate(JSON.parse(e.newValue)); render(); } catch { /* ignore */ } }
  });

  try { localStorage.removeItem(LS_OLD_SYNC); } catch { /* ignore */ }
  render();
  initCloud();
})();

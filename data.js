/* Shadow Priest pre-raid BiS data — WoW: Forever, Phase 1 (patch 1.60.1)
 * Source: Wowhead guide by Jereico, updated 2026/12/08
 *   https://www.wowhead.com/forever/guide/classes/priest/shadow/bis-gear
 * Filtered for: Undead (Horde) priest, 2H staff (no 1H / off-hand).
 * Crafted, BoE (auction house), PvP, Tier 0.5 and Reals-vendor items carry a `cat` so the rules in
 * RULES (toggled under Settings) can hide them. Hidden items still show greyed out,
 * and you can still tick them if one falls in your lap.
 */

const GUIDE_URL = 'https://www.wowhead.com/forever/guide/classes/priest/shadow/bis-gear';
const WOWHEAD = 'https://www.wowhead.com/forever';

// Rank order (higher = better). Colours follow WoW item quality colours.
const RANKS = {
  BiS:         { v: 5, label: 'BiS',         cls: 'r-bis' },
  Great:       { v: 4, label: 'Great',       cls: 'r-great' },
  Good:        { v: 3, label: 'Good',        cls: 'r-good' },
  Option:      { v: 2, label: 'Option',      cls: 'r-option' },
  Situational: { v: 1, label: 'Situational', cls: 'r-sit' },
};

const RULES = [
  { key: 'craft', label: 'No crafting',             short: 'Crafted',             desc: 'Hide items made with Tailoring, Leatherworking, Engineering or Enchanting.', def: true },
  { key: 'boe',   label: 'No auction house',        short: 'BoE world drop (AH)', desc: 'Hide Bind-on-Equip world drops (the "of Shadow Wrath" pieces) that you would normally have to buy.', def: true },
  { key: 'pvp',   label: 'No PvP',                  short: 'PvP reputation',      desc: 'Hide PvP reputation rewards (Warsong Gulch, Arathi Basin, Alterac Valley).', def: true },
  { key: 't05',   label: 'No Tier 0.5 quest chain', short: 'Tier 0.5 chain',      desc: 'Hide the Virtuous set pieces from the long Tier 0.5 quest chain. Lord Valthalak drops stay: anyone in your group with the chain done can summon him.', def: false },
  { key: 'reals', label: 'No Undermine Reals vendor', short: 'Reals vendor', desc: 'Hide items bought from Pix Xizzix with Tarnished Undermine Reals.', def: false },
];

// Paper-doll slots. `cap` = how many of this slot you wear.
const SLOTS = [
  { key: 'head',     name: 'Head',      cap: 1, side: 'L', icon: 'head' },
  { key: 'neck',     name: 'Neck',      cap: 1, side: 'L', icon: 'neck' },
  { key: 'shoulder', name: 'Shoulders', cap: 1, side: 'L', icon: 'shoulder' },
  { key: 'back',     name: 'Back',      cap: 1, side: 'L', icon: 'chest' },
  { key: 'chest',    name: 'Chest',     cap: 1, side: 'L', icon: 'chest' },
  { key: 'wrist',    name: 'Wrist',     cap: 1, side: 'L', icon: 'wrists' },
  { key: 'hands',    name: 'Hands',     cap: 1, side: 'R', icon: 'hands' },
  { key: 'waist',    name: 'Waist',     cap: 1, side: 'R', icon: 'waist' },
  { key: 'legs',     name: 'Legs',      cap: 1, side: 'R', icon: 'legs' },
  { key: 'feet',     name: 'Feet',      cap: 1, side: 'R', icon: 'feet' },
  { key: 'ring',     name: 'Rings',     cap: 2, side: 'R', icon: 'finger' },
  { key: 'trinket',  name: 'Trinkets',  cap: 2, side: 'R', icon: 'trinket' },
  { key: 'weapon',   name: 'Staff (2H)', cap: 1, side: 'B', icon: 'mainhand' },
  { key: 'wand',     name: 'Wand',      cap: 1, side: 'B', icon: 'ranged' },
];

// Where things come from. `kind` drives grouping in the Loot Plan.
const INSTANCES = {
  brd:      { name: 'Blackrock Depths',        short: 'BRD',   kind: 'dungeon' },
  lbrs:     { name: 'Lower Blackrock Spire',   short: 'LBRS',  kind: 'dungeon' },
  ubrs:     { name: 'Upper Blackrock Spire',   short: 'UBRS',  kind: 'dungeon', note: '10-player dungeon.' },
  strat:    { name: 'Stratholme',              short: 'Strat', kind: 'dungeon' },
  scholo:   { name: 'Scholomance',             short: 'Scholo', kind: 'dungeon' },
  dmn:      { name: 'Dire Maul North',         short: 'DM N',  kind: 'dungeon' },
  dmw:      { name: 'Dire Maul West',          short: 'DM W',  kind: 'dungeon' },
  blackmaw: { name: 'Blackmaw Hold',           short: 'Blackmaw', kind: 'dungeon', note: 'New WoW: Forever dungeon.' },
  shaper:   { name: "The Shaper's Terrace",    short: 'Shaper', kind: 'dungeon', note: 'New WoW: Forever dungeon.' },
  pix:      { name: 'Undermine Trader — Pix Xizzix', short: 'Reals', kind: 'vendor',
              note: 'Stranglethorn Vale, /way 28.4 75.8. Pays in Tarnished Undermine Reals: every dungeon boss (level 52+) drops them once per day: 3 from final bosses, 1 from the others. Mini-bosses drop none.',
              link: WOWHEAD + '/npc=227853/pix-xizzix' },
  t05:      { name: 'Tier 0.5 quest chain (Virtuous)', short: 'T0.5', kind: 'long',
              note: 'Long, expensive quest chain. Also unlocks summoning Lord Valthalak in UBRS.' },
  world:    { name: 'Open-world quests',       short: 'Quests', kind: 'quest' },
  dmf:      { name: 'Darkmoon Faire',          short: 'DMF',   kind: 'long', note: 'Turn in Darkmoon Faire tickets.' },
  boe:      { name: 'World drops (BoE)',       short: 'BoE',   kind: 'other', note: 'Bind-on-Equip: a lucky world drop or the auction house.' },
  crafted:  { name: 'Crafted',                 short: 'Craft', kind: 'other', note: 'Craft it yourself or ask a guild crafter.' },
  pvp:      { name: 'PvP reputation',          short: 'PvP',   kind: 'other', note: 'PvP reputation rewards (Horde factions).' },
};

// Bosses: npc id for Wowhead links, optional tags.
const BOSSES = {
  drakkisath: { name: 'General Drakkisath',        inst: 'ubrs',  npc: 10363, end: true },
  rend:       { name: 'Warchief Rend Blackhand',   inst: 'ubrs',  npc: 10429 },
  jed:        { name: 'Jed Runewatcher',           inst: 'ubrs',  npc: 10509, tag: 'Rare spawn' },
  valthalak:  { name: 'Lord Valthalak',            inst: 'ubrs',  npc: 16042, tag: 'Summoned (T0.5)' },
  omokk:      { name: 'Highlord Omokk',            inst: 'lbrs',  npc: 9196 },
  zigris:     { name: 'Quartermaster Zigris',      inst: 'lbrs',  npc: 9736 },
  grebmar:    { name: 'Houndmaster Grebmar',       inst: 'brd',   npc: 9319 },
  plugger:    { name: 'Plugger Spazzring',         inst: 'brd',   npc: 9499 },
  okthor:     { name: "Ok'thor the Breaker",       inst: 'brd',   npc: 9030, tag: 'Rare spawn' },
  argelmach:  { name: 'Golem Lord Argelmach',      inst: 'brd',   npc: 8983 },
  emperor:    { name: 'Emperor Dagran Thaurissan', inst: 'brd',   npc: 9019, end: true },
  willey:     { name: 'Cannon Master Willey',      inst: 'strat', npc: 10997, wing: 'Live' },
  galford:    { name: 'Archivist Galford',         inst: 'strat', npc: 10811, wing: 'Live' },
  unforgiven: { name: 'The Unforgiven',            inst: 'strat', npc: 10516, wing: 'Live' },
  skul:       { name: 'Skul',                      inst: 'strat', npc: 10393, tag: 'Rare spawn' },
  dathrohan:  { name: 'Grand Crusader Dathrohan / Balnazzar', inst: 'strat', npc: 10812, wing: 'Live', end: true },
  balzaphon:  { name: 'Balzaphon',                 inst: 'strat', npc: 14684 },
  barthilas:  { name: 'Magistrate Barthilas',      inst: 'strat', npc: 10435, wing: 'Undead' },
  rivendare:  { name: 'Baron Rivendare',           inst: 'strat', npc: 10440, wing: 'Undead', end: true },
  gandling:   { name: 'Darkmaster Gandling',       inst: 'scholo', npc: 1853, end: true },
  ras:        { name: 'Ras Frostwhisper',          inst: 'scholo', npc: 10508 },
  vectus:     { name: 'Vectus',                    inst: 'scholo', npc: 10432 },
  scholotrash:{ name: 'Trash (zone drop)',         inst: 'scholo' },
  guards:     { name: "Guard Mol'dar / Guard Slip'kik", inst: 'dmn', npc: 14326 },
  slipkik:    { name: "Guard Slip'kik",            inst: 'dmn',   npc: 14323 },
  mizzle:     { name: 'Mizzle the Crafty (tribute)', inst: 'dmn', npc: 14353, end: true },
  tendris:    { name: 'Tendris Warpwood',          inst: 'dmw',   npc: 11489 },
  impaan:     { name: 'Impaan the Imprisoner',     inst: 'blackmaw', npc: 247206 },
  nanaya:     { name: 'Nanaya',                    inst: 'shaper', npc: 261809 },
  pix:        { name: 'Pix Xizzix',                inst: 'pix',   npc: 227853 },
};

/* Items, in guide order per slot.
 * id   – Wowhead item id
 * r    – rank from the guide
 * boss – key in BOSSES (dungeon drops, vendor)
 * inst – instance key when there's no boss (quests, T0.5, BoE, ...)
 * quest– { id, name } when it's a quest reward
 * cost – Tarnished Undermine Reals
 * cat  – source category that a rule in RULES can switch off (craft, boe, pvp, t05, reals)
 * note – short extra info
 */
const ITEMS = [
  // HEAD
  { id: 22267,  slot: 'head', r: 'BiS',    name: "Spellweaver's Turban", boss: 'drakkisath' },
  { id: 226957, slot: 'head', r: 'BiS',    name: 'Virtuous Cowl', inst: 't05', cat: 't05' },
  { id: 10250,  slot: 'head', r: 'Great',  name: "Master's Hat", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 10504,  slot: 'head', r: 'Good',   name: 'Green Lens', inst: 'crafted', cat: 'craft', note: 'Engineering' },
  { id: 18727,  slot: 'head', r: 'Option', name: 'Crimson Felt Hat', boss: 'barthilas' },
  { id: 276877, slot: 'head', r: 'Option', name: 'Brewmancer Nightcap', boss: 'plugger' },

  // NECK
  { id: 22403,  slot: 'neck', r: 'BiS',   name: 'Nacreous Shell Necklace', boss: 'willey' },
  { id: 19426,  slot: 'neck', r: 'Great', name: 'Orb of the Darkmoon', inst: 'dmf', quest: { id: 7940, name: '1200 Tickets - Orb of the Darkmoon' }, note: '1200 Darkmoon tickets' },
  { id: 23125,  slot: 'neck', r: 'Good',  name: 'Chains of the Lich', boss: 'balzaphon' },
  { id: 18691,  slot: 'neck', r: 'Good',  name: "Dark Advisor's Pendant", boss: 'vectus' },

  // SHOULDERS
  { id: 226955, slot: 'shoulder', r: 'BiS',    name: 'Virtuous Epaulets', inst: 't05', cat: 't05' },
  { id: 19050,  slot: 'shoulder', r: 'BiS',    name: 'Mantle of the Timbermaw', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 10253,  slot: 'shoulder', r: 'Good',   name: "Master's Mantle", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 14112,  slot: 'shoulder', r: 'Option', name: 'Felcloth Shoulders', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 18720,  slot: 'shoulder', r: 'Option', name: 'Shroud of the Nathrezim', boss: 'dathrohan' },
  { id: 18681,  slot: 'shoulder', r: 'Option', name: 'Burial Shawl', boss: 'scholotrash' },

  // BACK
  { id: 272411, slot: 'back', r: 'BiS',   name: 'Arcanoweave Cloak', boss: 'pix', cost: 75, cat: 'reals' },
  { id: 13386,  slot: 'back', r: 'Great', name: 'Archivist Cape', boss: 'galford' },
  { id: 10249,  slot: 'back', r: 'Good',  name: "Master's Cloak", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 18510,  slot: 'back', r: 'Good',  name: 'Hide of the Wild', inst: 'crafted', cat: 'craft', note: 'Leatherworking' },
  { id: 18496,  slot: 'back', r: 'Good',  name: 'Heliotrope Cloak', boss: 'guards' },
  { id: 11623,  slot: 'back', r: 'Good',  name: 'Spritecaster Cape', boss: 'grebmar' },

  // CHEST
  { id: 14136,  slot: 'chest', r: 'BiS',  name: 'Robe of Winter Night', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 280057, slot: 'chest', r: 'BiS',  name: 'Robes of Dark Summons', boss: 'impaan' },
  { id: 13314,  slot: 'chest', r: 'BiS',  name: "Alanna's Embrace", boss: 'ras', note: 'Rare drop' },
  { id: 10246,  slot: 'chest', r: 'Good', name: "Master's Vest", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },

  // WRIST
  { id: 13409,  slot: 'wrist', r: 'BiS',   name: 'Tearfall Bracers', boss: 'unforgiven', note: 'Guide shows the "of Shadow Wrath" version' },
  { id: 19596,  slot: 'wrist', r: 'Great', name: "Dryad's Wrist Bindings", inst: 'pvp', cat: 'pvp', note: 'Warsong Outriders Exalted' },
  { id: 10248,  slot: 'wrist', r: 'Great', name: "Master's Bracers", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 254067, slot: 'wrist', r: 'Good',  name: 'Netherpearl Cuffs', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 18497,  slot: 'wrist', r: 'Good',  name: 'Sublime Wristguards', boss: 'slipkik' },

  // HANDS
  { id: 14146,  slot: 'hands', r: 'BiS',    name: 'Gloves of Spell Mastery', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 18407,  slot: 'hands', r: 'Great',  name: 'Felcloth Gloves', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 10251,  slot: 'hands', r: 'Good',   name: "Master's Gloves", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 13253,  slot: 'hands', r: 'Option', name: 'Hands of Power', boss: 'zigris' },

  // WAIST
  { id: 18405,  slot: 'waist', r: 'BiS',    name: 'Belt of the Archmage', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 10255,  slot: 'waist', r: 'Great',  name: "Master's Belt", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 20163,  slot: 'waist', r: 'Great',  name: "Defiler's Cloth Girdle", inst: 'pvp', cat: 'pvp', note: 'The Defilers Honored' },
  { id: 11662,  slot: 'waist', r: 'Good',   name: "Ban'thok Sash", boss: 'okthor' },
  { id: 272393, slot: 'waist', r: 'Good',   name: "Magician's Cord", boss: 'pix', cost: 100, cat: 'reals' },
  { id: 254087, slot: 'waist', r: 'Option', name: 'Black Waistcord', inst: 'crafted', cat: 'craft', note: 'Tailoring' },

  // LEGS
  { id: 10252,  slot: 'legs', r: 'BiS',    name: "Master's Leggings", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 22342,  slot: 'legs', r: 'Great',  name: 'Leggings of Torment', boss: 'valthalak' },
  { id: 13170,  slot: 'legs', r: 'Good',   name: 'Skyshroud Leggings', boss: 'omokk' },
  { id: 226956, slot: 'legs', r: 'Option', name: 'Virtuous Leggings', inst: 't05', cat: 't05' },

  // FEET
  { id: 10247,  slot: 'feet', r: 'BiS',    name: "Master's Boots", inst: 'boe', cat: 'boe', note: 'of Shadow Wrath' },
  { id: 226959, slot: 'feet', r: 'Great',  name: 'Virtuous Slippers', inst: 't05', cat: 't05' },
  { id: 11822,  slot: 'feet', r: 'Good',   name: 'Omnicast Boots', boss: 'argelmach' },
  { id: 275606, slot: 'feet', r: 'Option', name: 'Venomspew Footpads', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 254113, slot: 'feet', r: 'Option', name: 'Black Sandals', inst: 'crafted', cat: 'craft', note: 'Tailoring' },
  { id: 18102,  slot: 'feet', r: 'Option', name: 'Dragonrider Boots', boss: 'rend' },

  // RINGS (wear 2)
  { id: 21563,  slot: 'ring', r: 'BiS',    name: "Don Rodrigo's Band", inst: 'pvp', cat: 'pvp', note: 'Frostwolf Clan Exalted' },
  { id: 12545,  slot: 'ring', r: 'BiS',    name: 'Eye of Orgrimmar', boss: 'emperor', quest: { id: 4004, name: 'The Princess Saved?' }, note: 'Horde quest reward' },
  { id: 22339,  slot: 'ring', r: 'BiS',    name: 'Rune Band of Wizardry', boss: 'valthalak' },
  { id: 22433,  slot: 'ring', r: 'Great',  name: "Don Mauricio's Band of Domination", boss: 'gandling' },
  { id: 11934,  slot: 'ring', r: 'Good',   name: "Emperor's Seal", boss: 'emperor' },
  { id: 272406, slot: 'ring', r: 'Good',   name: "Channeler's Ring", boss: 'pix', cost: 75, cat: 'reals' },
  { id: 13001,  slot: 'ring', r: 'Option', name: "Maiden's Circle", inst: 'boe', cat: 'boe' },

  // TRINKETS (wear 2)
  { id: 272438, slot: 'trinket', r: 'BiS',   name: 'Weakness Analyzer', boss: 'pix', cost: 125, cat: 'reals' },
  { id: 13968,  slot: 'trinket', r: 'BiS',   name: 'Eye of the Beast', boss: 'rend', quest: { id: 4974, name: 'For The Horde!' }, note: 'Horde quest reward' },
  { id: 12930,  slot: 'trinket', r: 'Great', name: 'Briarwood Reed', boss: 'jed' },
  { id: 270225, slot: 'trinket', r: 'Great', name: 'Jewel of the Guard Captain', inst: 'world', quest: { id: 7862, name: 'Job Opening: Guard Captain of Revantusk Village' }, note: 'The Hinterlands (Horde)' },
  { id: 249469, slot: 'trinket', r: 'Option', name: 'Frozen Heart of the Mountain', inst: 'crafted', cat: 'craft', note: 'Enchanting' },
  { id: 19812,  slot: 'trinket', r: 'Situational', name: 'Rune of the Dawn', inst: 'world', quest: { id: 5213, name: 'The Active Agent' }, note: 'Vs. Undead (Strat / Scholo)' },

  // 2H WEAPON
  { id: 20069,  slot: 'weapon', r: 'BiS',   name: 'Ironbark Staff', inst: 'pvp', cat: 'pvp', note: 'The Defilers Exalted' },
  { id: 13937,  slot: 'weapon', r: 'Great', name: "Headmaster's Charge", boss: 'gandling', note: 'Rare drop' },
  { id: 280023, slot: 'weapon', r: 'Great', name: "Nanaya's Control Spire", boss: 'nanaya' },
  { id: 18534,  slot: 'weapon', r: 'Great', name: 'Rod of the Ogre Magi', boss: 'mizzle' },
  { id: 22335,  slot: 'weapon', r: 'Great', name: "Lord Valthalak's Staff of Command", boss: 'valthalak' },
  { id: 18353,  slot: 'weapon', r: 'Good',  name: 'Stoneflower Staff', boss: 'tendris' },

  // WAND
  { id: 13396,  slot: 'wand', r: 'BiS',    name: "Skul's Ghastly Touch", boss: 'skul' },
  { id: 15283,  slot: 'wand', r: 'Great',  name: 'Lunar Wand', inst: 'boe', cat: 'boe' },
  { id: 13938,  slot: 'wand', r: 'Good',   name: 'Bonecreeper Stylus', boss: 'gandling' },
  { id: 275837, slot: 'wand', r: 'Option', name: "Felflick's Fire Flicker", inst: 'world', quest: { id: 96322, name: 'A Revenge Now Bitter' } },
  { id: 20082,  slot: 'wand', r: 'Option', name: 'Woestave', inst: 'world', quest: { id: 8257, name: 'Blood of Morphaz' } },
  { id: 22408,  slot: 'wand', r: 'Option', name: "Ritssyn's Wand of Bad Mojo", boss: 'rivendare' },
];

// Enchants from the guide. None are crafted by you; ask a guild enchanter / leatherworker.
const ENCHANTS = [
  { key: 'head',   slot: 'Head',      name: 'Arcanum of Focus',                   type: 'item',  id: 18330,   how: 'Libram of Focus quest (Dire Maul)' },
  { key: 'neck',   slot: 'Neck',      name: 'Enchant Necklace - Spell Power',     type: 'spell', id: 1249057, how: 'Enchanter' },
  { key: 'shoulder', slot: 'Shoulders', name: 'Shadow Mantle of the Dawn',        type: 'item',  id: 18173,   how: 'Argent Dawn Revered' },
  { key: 'back',   slot: 'Back',      name: 'Enchant Cloak - Greater Resistance', type: 'spell', id: 20014,   how: 'Enchanter' },
  { key: 'chest',  slot: 'Chest',     name: 'Mystic Rugged Armor Kit',            type: 'item',  id: 252487,  how: 'Leatherworker' },
  { key: 'wrist',  slot: 'Wrist',     name: 'Enchant Bracer - Greater Spellpower', type: 'spell', id: 1220624, how: 'Enchanter' },
  { key: 'hands',  slot: 'Hands',     name: 'Mystic Rugged Armor Kit',            type: 'item',  id: 252487,  how: 'Leatherworker' },
  { key: 'legs',   slot: 'Legs',      name: 'Arcanum of Focus',                   type: 'item',  id: 18330,   how: 'Libram of Focus quest (Dire Maul)' },
  { key: 'feet',   slot: 'Feet',      name: 'Mystic Rugged Armor Kit',            type: 'item',  id: 252487,  how: 'Leatherworker' },
  { key: 'weapon', slot: 'Staff',     name: 'Enchant 2H Weapon - Spellblasting',  type: 'spell', id: 1219580, how: 'Enchanter: the big one for staves' },
];

const DEFAULT_RAID_CHECKLIST = [
  'Gear repaired',
  'Sacred Candles for Prayer of Fortitude',
  'Mana potions',
  'Food & drink',
  'Enchants on gear',
  'Addons updated',
];

// What you told me you already have.
// Who this tracker is for. Stored with the character in the cloud so a guild version can list characters later.
const CHARACTER = { race: 'undead', faction: 'horde', cls: 'priest', spec: 'shadow', level: 60 };

const STARTING_GEAR = [14112 /* Felcloth Shoulders */, 13253 /* Hands of Power */];

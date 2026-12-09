# Shadow Priest BiS Tracker · WoW: Forever

A Classic-styled pre-raid Best-in-Slot tracker for an Undead Shadow Priest.

**Live:** https://digifais.github.io/shadow-priest-bis-tracker/

- **Character**: paper doll with every slot. ✓ means you own the best item you can get, ▲ means an upgrade is available. Click a slot to see all options.
- **Loot Plan**: every open upgrade grouped by dungeon and boss, with the best runs first. Also covers the Undermine Reals vendor, quests, Tier 0.5 and Darkmoon Faire.
- **Raid Prep**: countdown to raid night, a raid checklist, enchants and notes.
- **Settings & Sync**: sync progress between computers through a secret GitHub gist (needs a token with only the `gist` scope), or copy a backup code by hand.

Gear data comes from the [Wowhead Shadow Priest BiS guide for WoW: Forever](https://www.wowhead.com/forever/guide/classes/priest/shadow/bis-gear) (Phase 1, updated 2026/12/08).
It is filtered for Horde, a 2H staff (no one-handers or off-hands), no crafting, no auction house and no PvP.
Excluded items are still shown greyed out per slot.

Plain HTML/CSS/JS with no build step. `data.js` holds the gear list. `node tools/fetch-meta.mjs` refreshes the icons and item quality from Wowhead into `meta.js`.

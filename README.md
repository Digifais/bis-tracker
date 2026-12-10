# Guild BiS Tracker · WoW: Forever

A Classic-styled pre-raid Best-in-Slot tracker for every class and spec, for you and your guild.

**Live:** https://digifais.github.io/bis-tracker/

You sign in with your Battle.net account to use it. Your characters are saved to your account and follow you to every computer; signing out removes them from that computer until you sign in again.

- **Characters**: add as many as you like (any race, class and spec) and switch between them at the top. Each character has its own gear, rules, checklist and notes.
- **Dual spec**: give a character an off spec and switch between Main and Off at the top. Each spec has its own BiS list, progress, loot plan and enchants; items you own count for both. In the guild, off-spec needs are marked OS.
- **Character**: paper doll with every slot of your class (two-hander or main hand + off hand, and wand, bow, libram, totem or idol). ✓ means you own the best item you can get, ▲ means an upgrade is available. Click a slot to see all options; ★ puts an item on your wishlist.
- **Loot Plan**: every open upgrade grouped by dungeon and boss, with the best runs first. Also covers the Undermine Reals vendor, quests, vendors and reputation, Tier 0.5 and the Darkmoon Faire.
- **Raid Prep**: countdown to your guild's next raid on the calendar, a raid checklist for your class, enchants from the guide, and notes.
- **Guild**: create a guild and send the invite link; the guild leader and officers approve each request. Members see a guild calendar, a "who needs what" list per dungeon and boss (upgrades and wishlists of everyone) and a roster with everyone's progress. On the calendar the leader and officers plan raids and other events (also weekly), members sign up with a character and spec (Coming, Late, Maybe, Can't come), and officers confirm or bench people. The countdown at the top shows the next raid on the calendar. Officers also get a Manage tab for join requests, the invite link and member roles.
- **Settings & Sync**: your characters, rules (no crafting, no BoE world drops, no PvP, no Tier 0.5 chain, no Undermine Reals vendor), live sync between computers, and a backup code.

Gear lists come from the [Wowhead class guides for WoW: Forever](https://www.wowhead.com/forever/guides/classes) (Phase 1).
Quest and reputation items are filtered for your faction. Hidden items still show greyed out per slot.

## How it is built

Plain HTML/CSS/JS with no build step, hosted on GitHub Pages.

- `data.js`: races, classes, slots, dungeons and the rules.
- `gear.js` and `meta.js`: generated. `python3 -I tools/build-gear.py` downloads every spec's guide and the Wowhead tooltips (cached in `.cache/`) and writes both files.
- `firebase-config.js`: the Firebase web config (public by design). `GUILD_FOUNDERS` lists the accounts that may start a guild (for now only the site owner); keep it the same as `isFounder()` in `firestore.rules`. An account is `bnet-` plus the Battle.net account id; a non-founder sees theirs on the Guild tab.
- `tools/bnet-worker.js`: the Cloudflare Worker for Battle.net. It signs players in (Battle.net sign-in, then a Firebase custom token for `bnet-<account id>`) and reads a character's gear. Its header lists the settings it needs.
- `firestore.rules`: who may read and write what. Paste it in the Firebase console under Firestore Database → Rules and publish it after every change.

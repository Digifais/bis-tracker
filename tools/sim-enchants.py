#!/usr/bin/env python3
"""Rebuild SIM_ENCHANTS in data.js: WoWSims' enchant IDs for every enchant the guides recommend.

The Sim tab sends enchants to WoWSims by its own enchant ID (effectId), while the guides name enchants
by Wowhead item or spell ID. This looks each one up in WoWSims Forever's item database.

Usage:
  curl -L -o /some/dir/db.json https://raw.githubusercontent.com/wowsims/forever/master/assets/database/db.json
  python3 -I tools/sim-enchants.py /some/dir/db.json
Run it from the repo root after tools/build-gear.py, or whenever the guides' enchants change.
"""
import json, re, sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def wanted():
    """Every (type, id) enchant in gear.js (SPECS[*].enchants) and data.js (ENCHANTS_BY_SPEC)."""
    out = set()
    gear = (ROOT / 'gear.js').read_text()
    for block in re.findall(r'"enchants":\{(.*?)\}', gear):
        out.update((t, int(i)) for t, i in re.findall(r'\["(item|spell)",(\d+)\]', block))
    data = (ROOT / 'data.js').read_text()
    m = re.search(r'const ENCHANTS_BY_SPEC = \{(.*?)\n\};', data, re.S)
    if m:
        out.update((t, int(i)) for t, i in re.findall(r"type: '(item|spell)',\s*id: (\d+)", m.group(1)))
    return sorted(out, key=lambda x: (x[0], x[1]))


def main(db_path):
    db = json.loads(Path(db_path).read_text())
    by_item, by_spell = {}, {}
    for e in db['enchants']:
        if e.get('itemId'):
            by_item.setdefault(e['itemId'], e)
        for s in [e.get('spellId'), *(e.get('applySpellIds') or [])]:
            if s:
                by_spell.setdefault(s, e)
    found, missing = {}, []
    for t, i in wanted():
        first, second = (by_item, by_spell) if t == 'item' else (by_spell, by_item)
        e = first.get(i) or second.get(i)
        if e:
            found[f'{t}:{i}'] = e['effectId']
        else:
            missing.append(f'{t}:{i}')
    line = 'const SIM_ENCHANTS = { ' + ', '.join(f"'{k}': {v}" for k, v in found.items()) + ' };'
    p = ROOT / 'data.js'
    text = p.read_text()
    new, n = re.subn(r'^const SIM_ENCHANTS = \{.*\};$', line, text, flags=re.M)
    if n != 1:
        sys.exit('SIM_ENCHANTS line not found in data.js')
    p.write_text(new)
    print(f'{len(found)} enchants mapped' + (f'; not in WoWSims (left out): {", ".join(missing)}' if missing else ''))


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])

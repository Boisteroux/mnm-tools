// Generates mnmdb/mnm-raid/examples/nyxx.mnmraid.json and the Nyxx entry in encounters.json.
const fs = require('fs'), R = require('path').join(__dirname, '../mnmdb/mnm-raid/');
const encs = JSON.parse(fs.readFileSync(R + 'encounters.json'));
const enc = {
  id: 'nyxx', name: 'Nyxx', zone: '', type: 'raid', groups: { min: 1, recommended: 5, max: null },
  requires: [
    { role: 'tank', count: 3, why: 'One on the kill order, one on each drake' },
    { role: 'ranged', count: 2, why: 'Wizards or Rangers kite the reds with snare' },
  ],
  abilities: [
    { id: 'frontal', name: 'Drake frontal AE', shape: 'cone', cooldown: '', desc: 'Dala and Mala hit everything in front of them. Tanks turn them away; everyone else stays behind or to the side.' },
    { id: 'shield', name: 'Drake shield', shape: 'circle', cooldown: '', desc: 'Nyxx is shielded while the drakes live. Once both are dead, no new adds spawn.' },
    { id: 'manaheal', name: 'Mana heal', shape: 'circle', cooldown: '', desc: 'Nyxx heals himself with his mana. Drain or burn it so he can’t.' },
    { id: 'lock', name: 'Locked at 5%', shape: 'circle', cooldown: '', desc: 'Nyxx can’t drop below 5% while any ghost is still alive. Kill them all.' },
  ],
  arenas: [],
  template: 'examples/nyxx.mnmraid.json',
  notes: 'Kill order: Chaplain, Captain, Dala, Mala, Watchman, Nyxx. Arena not mapped yet; positions in the template are schematic.',
};
const i = encs.encounters.findIndex((e) => e.id === 'nyxx'); encs.encounters[i] = enc;
fs.writeFileSync(R + 'encounters.json', JSON.stringify(encs, null, 1) + '\n');

// Roster: G1 holds the kill order, G2 Dala (north), G3 Mala (south), G4 kites, G5 damage.
const G = [
  ['Kill order', 'MT', '#f59e0b', [['tank', 'fighter', 'TankyTank1'], ['healer', 'cleric'], ['healer', 'cleric'], ['support', 'enchanter'], ['dps', 'monk'], ['ranged', 'wizard']]],
  ['North: Dala', 'N', '#06b6d4', [['tank', 'paladin', 'TankyTank2'], ['healer', 'cleric'], ['healer', 'shaman'], ['support', 'bard'], ['dps', 'rogue'], ['ranged', 'archer']]],
  ['South: Mala', 'S', '#a3e635', [['tank', 'shadow-knight', 'TankyTank3'], ['healer', 'cleric'], ['healer', 'druid'], ['support', 'bard'], ['dps', 'rogue'], ['ranged', 'archer']]],
  ['Kiters', 'K', '#ec4899', [['ranged', 'wizard'], ['ranged', 'wizard'], ['ranged', 'ranger'], ['ranged', 'ranger'], ['healer', 'druid'], ['ranged', 'necromancer']]],
  ['Damage', 'D', '#8b5cf6', [['dps', 'spellblade'], ['dps', 'monk'], ['dps', 'beastmaster'], ['dps', 'rogue'], ['ranged', 'elementalist'], ['healer', 'shaman']]],
];
let pn = 0;
const groups = G.map(([name, short, color, slots], gi) => ({ id: 'g' + (gi + 1), name, short, color,
  slots: slots.map(([role, cls, nm]) => ({ id: 'p' + ++pn, role, class: cls, name: nm || null })) }));
const P = (g, k) => groups[g].slots[k].id; // group index, slot index
const ids = (g) => groups[g].slots.map((s) => s.id);
const objects = [
  { id: 'boss', kind: 'boss', label: 'Nyxx' },
  { id: 'dala', kind: 'add', label: 'Dala' }, { id: 'mala', kind: 'add', label: 'Mala' },
  { id: 'chap', kind: 'add', label: 'Chaplain' }, { id: 'capt', kind: 'add', label: 'Captain' }, { id: 'watch', kind: 'add', label: 'Watchman' },
  { id: 'red1', kind: 'add', label: 'Red' }, { id: 'red2', kind: 'add', label: 'Red' },
  ...groups.map((g) => ({ id: g.id, kind: 'group' })), ...groups.flatMap((g) => g.slots.map((s) => ({ id: s.id, kind: 'player' }))),
  { id: 'zsh', kind: 'zone', shape: 'circle', color: '#a855f7', opacity: 0.25, label: '' },
  { id: 'zfn', kind: 'zone', shape: 'cone', color: '#ef4444', opacity: 0.35, label: 'Frontal', arc: 70 },
  { id: 'zfs', kind: 'zone', shape: 'cone', color: '#ef4444', opacity: 0.35, label: 'Frontal', arc: 70 },
  { id: 'k1', kind: 'arrow', color: '#ec4899', width: 4, dash: true }, { id: 'k2', kind: 'arrow', color: '#ec4899', width: 4, dash: true },
  { id: 'r1', kind: 'arrow', color: '#3b82f6', width: 6 }, { id: 'r2', kind: 'arrow', color: '#3b82f6', width: 6 },
  { id: 'r3', kind: 'arrow', color: '#facc15', width: 6 },
  { id: 'mk', kind: 'marker', icon: 'skull', color: '#facc15' },
  { id: 't1', kind: 'text', text: 'Kill order: Chaplain › Captain › Dala › Mala › Watchman › Nyxx', size: 24, color: '#facc15' },
  { id: 't2', kind: 'text', text: 'Both drakes dead: no new adds', size: 24, color: '#facc15' },
];
// Places ids in rows of 3, 56 apart, centred on (cx, cy).
function cluster(st, list, cx, cy, cols = 3) {
  list.forEach((id, k) => { const c = k % cols, r = Math.floor(k / cols), rows = Math.ceil(list.length / cols);
    st[id] = { x: Math.round(cx + (c - (Math.min(cols, list.length) - 1) / 2) * 56), y: Math.round(cy + (r - (rows - 1) / 2) * 56) }; });
  return st;
}
const NPC = { boss: [560, 480], dala: [560, 230], mala: [560, 760], chap: [430, 380], capt: [430, 650], watch: [690, 480] };
const npc = (st, which) => { which.forEach((k) => (st[k] = { x: NPC[k][0], y: NPC[k][1] })); return st; };
const camp = (st, gs) => { gs.forEach((g) => cluster(st, ids(g), 130, 220 + g * 140)); return st; };
const KS = [300, 480]; // the kill spot, west of the camp of adds
const kite = (st) => Object.assign(st, {
  red1: { x: 860, y: 260 }, red2: { x: 860, y: 700 },
  k1: { points: [[860, 260], [930, 380], [820, 420], [760, 300], [860, 260]] },
  k2: { points: [[860, 700], [930, 580], [820, 540], [760, 660], [860, 700]] },
  [P(3, 0)]: { x: 930, y: 360 }, [P(3, 2)]: { x: 760, y: 330 }, [P(3, 1)]: { x: 930, y: 600 }, [P(3, 3)]: { x: 760, y: 630 },
});
const drakes = (st, dala = true, mala = true) => {
  if (dala) Object.assign(st, { dala: { x: 560, y: 230 }, [P(1, 0)]: { x: 560, y: 160 }, zfn: { x: 560, y: 230, r: 180, rot: -90 } }, cluster({}, ids(1).slice(1), 560, 340));
  if (mala) Object.assign(st, { mala: { x: 560, y: 760 }, [P(2, 0)]: { x: 560, y: 830 }, zfs: { x: 560, y: 760, r: 180, rot: 90 } }, cluster({}, ids(2).slice(1), 560, 650));
  return st;
};
// The kill-order target sits on the kill spot with the main tank west of it; melee on it, casters back.
const killSpot = (st, target) => {
  st[target] = { x: KS[0], y: KS[1] }; st[P(0, 0)] = { x: KS[0] - 60, y: KS[1] };
  cluster(st, [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3)], KS[0] + 70, KS[1] + 90, 3);
  cluster(st, [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5)], 110, KS[1], 2);
  st.mk = { x: KS[0], y: KS[1] - 45 }; return st;
};
const shield = (st) => Object.assign(st, { zsh: { x: NPC.boss[0], y: NPC.boss[1], r: 70 } });

const steps = [];
const step = (id, title, trigger, section, notes, state, duration = 1.5) => steps.push({ id, title, trigger, section, notes, duration, state });
const T = (type, value = null) => ({ type, value });

step('s1', 'Setup', T('start'), 'Setup', '', shield(npc(camp({ t1: { x: 500, y: 960 } }, [0, 1, 2, 3, 4]), ['boss', 'dala', 'mala', 'chap', 'capt', 'watch'])));
step('s2', 'Pull', T('manual'), 'Pull', '', (() => {
  const st = shield(npc(camp({}, [0, 3, 4]), ['boss', 'chap', 'capt', 'watch', 'dala', 'mala']));
  Object.assign(st, { [P(1, 0)]: { x: 470, y: 260 }, [P(2, 0)]: { x: 470, y: 730 }, [P(0, 0)]: { x: 360, y: 450 },
    r1: { points: [[150, 220], [450, 240]] }, r2: { points: [[150, 500], [450, 720]] }, r3: { points: [[170, 80], [340, 420]] } });
  cluster(st, ids(1).slice(1), 300, 300); cluster(st, ids(2).slice(1), 300, 660);
  return st;
})());
step('s3', 'Chaplain', T('manual'), 'Chaplain', '', kite(drakes(shield(killSpot(npc({}, ['boss', 'capt', 'watch']), 'chap')))));
step('s4', 'Captain', T('manual'), 'Captain', '', kite(drakes(shield(killSpot(npc({}, ['boss', 'watch']), 'capt')))));
// Drakes: the damage moves behind the drake (the side away from its frontal); the kill-order group joins.
const onDrake = (st, n) => { const y = n ? 590 : 400;
  cluster(st, [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3)], 385, y, 3);
  const back = [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5)];
  if (n) back.push(...ids(1)); // Dala is dead: the north group joins the casters
  cluster(st, back, 190, n ? 610 : 390, n ? 4 : 3);
  st[P(0, 0)] = { x: 330, y: n ? 470 : 500 }; st.mk = n ? { x: 625, y: 760 } : { x: 625, y: 230 }; return st; };
step('s5', 'Dala', T('manual'), 'Dala', '', kite(onDrake(drakes(shield(npc({}, ['boss', 'watch']))), 0)));
step('s6', 'Mala', T('manual'), 'Mala', '', kite(onDrake(drakes(shield(npc({}, ['boss', 'watch'])), false, true), 1)));
step('s7', 'Watchman', T('manual'), 'Watchman', '', (() => {
  const st = kite(npc({ t2: { x: 500, y: 960 } }, ['boss']));
  st.watch = { x: 690, y: 480 }; st[P(0, 0)] = { x: 760, y: 480 }; st.mk = { x: 690, y: 435 };
  cluster(st, [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3), P(1, 4), P(2, 4)], 680, 560, 4);
  cluster(st, [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5), P(1, 1), P(1, 2), P(1, 3), P(1, 5), P(2, 1), P(2, 2), P(2, 3), P(2, 5)], 380, 480, 4);
  st[P(1, 0)] = { x: 470, y: 340 }; st[P(2, 0)] = { x: 470, y: 620 };
  return st;
})());
const onNyxx = (st) => {
  st[P(0, 0)] = { x: 630, y: 480 }; st.mk = { x: 560, y: 435 };
  cluster(st, [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3), P(1, 4), P(2, 4)], 540, 560, 4);
  cluster(st, [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5), P(1, 1), P(1, 2), P(1, 3), P(1, 5), P(2, 1), P(2, 2), P(2, 3), P(2, 5)], 300, 480, 4);
  st[P(1, 0)] = { x: 450, y: 330 }; st[P(2, 0)] = { x: 450, y: 660 }; return st;
};
step('s8', 'Nyxx', T('manual'), 'Nyxx', '', kite(onNyxx(npc({}, ['boss']))));
step('s9', 'Ghosts at 5%', T('hp', '5'), 'At 5%', '', (() => {
  const st = onNyxx(npc({}, ['boss']));
  // Kiters bring the remaining reds in to die on the raid.
  Object.assign(st, { red1: { x: 640, y: 380 }, red2: { x: 640, y: 600 }, [P(3, 0)]: { x: 600, y: 330 }, [P(3, 2)]: { x: 680, y: 330 }, [P(3, 1)]: { x: 600, y: 650 }, [P(3, 3)]: { x: 680, y: 650 },
    k1: { points: [[860, 260], [660, 370]] }, k2: { points: [[860, 700], [660, 610]] }, mk: { x: 640, y: 335 } });
  return st;
})(), 1);

const overview = [
  '## Setup',
  'Kill order: **Chaplain, Captain, Dala, Mala, Watchman, Nyxx**. Three tanks:',
  '- **TankyTank1** (Kill order group): each target in the kill order, then Nyxx',
  '- **TankyTank2** (North group): Dala, on the left/north',
  '- **TankyTank3** (South group): Mala, on the right/south',
  '',
  'Macros:',
  '- /gu ORDER = Chaplain, Captain, DALA, MALA, Watchman, NYXX = TankyTank1',
  '- /gu Left/North = DALA = TankyTank2',
  '- /gu Right/South = MALA = TankyTank3',
  '- /target Dala · /target Mala · /target Chaplain · /target Nyxx',
  '',
  '## Pull',
  'Drake tanks pick up Dala (north) and Mala (south) and turn them so their **frontal AE** faces away. The main tank pulls the Chaplain to the kill spot. Wizards and Rangers pick up the **reds** and kite them with snare for the whole fight.',
  '',
  '## Chaplain',
  'He heals the drakes: **snare or root him** so he stays on the kill spot, and kill him first.',
  '',
  '## Captain',
  'Can’t be snared, rooted or mezzed. Killing him frees the healer who has been keeping his tank alive.',
  '',
  '## Dala',
  'The drakes **shield Nyxx**. Damage goes behind Dala, out of the frontal; dance away if it turns.',
  '',
  '## Mala',
  'Same as Dala, from the north side. Once **both** drakes are dead, no new adds spawn.',
  '',
  '## Watchman',
  'Can be snared or rooted. Kill him before Nyxx.',
  '',
  '## Nyxx',
  'He **heals himself with his mana**: drain or burn it the whole time. The main tank holds him.',
  '',
  '## At 5%',
  'Nyxx is **locked at 5%** until every remaining ghost is dead. Kiters bring their reds in and the raid kills them, then finishes Nyxx.',
].join('\n');

const plan = { v: 1, id: 'nyxx-template', title: 'Nyxx: kill order and drakes (template)', encounter: enc,
  arena: { kind: 'shape', shape: 'circle', points: null, w: 1000, h: 1000 }, overview, roster: { groups }, objects, steps,
  caption: { x: 0.02, y: 0.03, collapsed: true } };
fs.writeFileSync(R + 'examples/nyxx.mnmraid.json', JSON.stringify(plan, null, 1) + '\n');
console.log('ok', steps.length, 'steps');

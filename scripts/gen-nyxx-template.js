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
  arenas: [{ id: 'platform', label: 'Nyxx’s platform', image: 'maps/nyxx_platform.webp', width: 916, height: 784, crop: [291, 83, 251, 534], scale: 2 }],
  template: 'examples/nyxx.mnmraid.json',
  notes: 'Kill order: Chaplain, Captain, Dala, Mala, Watchman, Nyxx. The whole fight is on the stone platform, kiting included.',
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
  { id: 't1', kind: 'text', text: 'Kill order:\nChaplain › Captain › Dala › Mala › Watchman › Nyxx', size: 28, color: '#facc15' },
  { id: 't2', kind: 'text', text: 'Both drakes dead: no new adds', size: 32, color: '#facc15' },
];
// Layout below is written in 1000-unit map coordinates and multiplied by SC at the end (the map is
// shown SC times bigger so the platform has room); clusters keep tokens 56 apart after scaling.
const SC = 2, GAP = 56 / SC, X0 = 150; // X0: the sand strip west of the stone, cropped off
// Places ids in rows of 3, GAP apart, centred on (cx, cy).
function cluster(st, list, cx, cy, cols = 3) {
  list.forEach((id, k) => { const c = k % cols, r = Math.floor(k / cols), rows = Math.ceil(list.length / cols);
    st[id] = { x: Math.round(cx + (c - (Math.min(cols, list.length) - 1) / 2) * GAP), y: Math.round(cy + (r - (rows - 1) / 2) * GAP) }; });
  return st;
}
// The arena is the stone platform (maps/nyxx_platform.webp, cropped to the stone): 620 x 1000 units, the stone roughly x 175-575, y 55-955, rounded on its west side.
// It is narrow for 30 people, so every spot below was checked by eye; move anchors, not tokens.
const NPC = { boss: [480, 500], dala: [380, 190], mala: [380, 810], chap: [350, 420], capt: [440, 680], watch: [480, 330] };
const npc = (st, which) => { which.forEach((k) => (st[k] = { x: NPC[k][0], y: NPC[k][1] })); return st; };
const camp = (st, gs) => { gs.forEach((g) => cluster(st, ids(g), 250, 380 + g * 60)); return st; }; // west half of the platform
const KS = [260, 560]; // the kill spot, on the west half of the platform
const MEL = [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3)];
const BACK = [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5)];
const REST = (g) => ids(g).slice(1); // a group without its tank
// Wizards and Rangers kite the reds in loops on the west of the platform, north and south.
const kite = (st) => Object.assign(st, {
  red1: { x: 270, y: 280 }, red2: { x: 270, y: 760 },
  k1: { points: [[270, 280], [325, 330], [270, 385], [215, 330], [270, 280]] },
  k2: { points: [[270, 760], [325, 710], [270, 655], [215, 710], [270, 760]] },
  [P(3, 0)]: { x: 325, y: 345 }, [P(3, 2)]: { x: 215, y: 345 }, [P(3, 1)]: { x: 325, y: 695 }, [P(3, 3)]: { x: 215, y: 695 },
});
const drakes = (st, dala = true, mala = true) => {
  if (dala) Object.assign(st, { dala: { x: 380, y: 190 }, [P(1, 0)]: { x: 380, y: 120 }, zfn: { x: 380, y: 190, r: 110, rot: -90 } }, cluster({}, REST(1), 320, 225));
  if (mala) Object.assign(st, { mala: { x: 380, y: 810 }, [P(2, 0)]: { x: 380, y: 880 }, zfs: { x: 380, y: 810, r: 110, rot: 90 } }, cluster({}, REST(2), 320, 790));
  return st;
};
// The kill-order target sits on the kill spot with the main tank west of it; melee on it, casters north of it.
const killSpot = (st, target) => {
  st[target] = { x: KS[0], y: KS[1] }; st[P(0, 0)] = { x: KS[0] - 45, y: KS[1] };
  cluster(st, MEL, 320, 640); cluster(st, BACK, 310, 440, 4);
  st.mk = { x: 300, y: 520 }; return st;
};
const shield = (st) => Object.assign(st, { zsh: { x: NPC.boss[0], y: NPC.boss[1], r: 50 } });

const steps = [];
const step = (id, title, trigger, section, notes, state, duration = 1.5) => steps.push({ id, title, trigger, section, notes, duration, state });
const T = (type, value = null) => ({ type, value });

step('s1', 'Setup', T('start'), 'Setup', '', shield(npc(camp({ t1: { x: 385, y: 965 } }, [0, 1, 2, 3, 4]), ['boss', 'dala', 'mala', 'chap', 'capt', 'watch'])));
step('s2', 'Pull', T('manual'), 'Pull', '', (() => {
  const st = shield(npc(camp({}, [0, 3, 4]), ['boss', 'chap', 'capt', 'watch', 'dala', 'mala']));
  Object.assign(st, { [P(1, 0)]: { x: 380, y: 120 }, [P(2, 0)]: { x: 380, y: 880 }, [P(0, 0)]: { x: 305, y: 420 },
    r1: { points: [[280, 430], [365, 140]] }, r2: { points: [[280, 510], [365, 860]] }, r3: { points: [[275, 372], [298, 410]] } });
  cluster(st, REST(1), 320, 225); cluster(st, REST(2), 320, 790);
  return st;
})());
step('s3', 'Chaplain', T('manual'), 'Chaplain', '', kite(drakes(shield(killSpot(npc({}, ['boss', 'capt', 'watch']), 'chap')))));
step('s4', 'Captain', T('manual'), 'Captain', '', kite(drakes(shield(killSpot(npc({}, ['boss', 'watch']), 'capt')))));
// Drakes: the damage goes behind the drake (the side away from its frontal); the casters hold the middle.
const onDrake = (st, n) => {
  cluster(st, MEL, 410, n ? 730 : 270);
  const back = BACK.slice(); if (n) back.push(...ids(1)); // Dala is dead: the north group joins the casters
  cluster(st, back, 300, n ? 470 : 440, 4);
  st[P(0, 0)] = { x: 215, y: n ? 620 : 560 }; st.mk = n ? { x: 440, y: 810 } : { x: 440, y: 190 }; return st; };
step('s5', 'Dala', T('manual'), 'Dala', '', kite(onDrake(drakes(shield(npc({}, ['boss', 'watch']))), 0)));
step('s6', 'Mala', T('manual'), 'Mala', '', kite(onDrake(drakes(shield(npc({}, ['boss', 'watch'])), false, true), 1)));
const ALLBACK = [...BACK, ...REST(1), ...REST(2)].filter((id) => !MEL.includes(id) && id !== P(1, 4) && id !== P(2, 4));
step('s7', 'Watchman', T('manual'), 'Watchman', '', (() => {
  const st = kite(npc({ t2: { x: 385, y: 978 } }, ['boss']));
  st.watch = { x: 480, y: 330 }; st[P(0, 0)] = { x: 500, y: 262 }; st.mk = { x: 425, y: 300 };
  cluster(st, [...MEL, P(1, 4), P(2, 4)], 380, 445, 4);
  cluster(st, ALLBACK, 280, 620, 4);
  st[P(1, 0)] = { x: 215, y: 470 }; st[P(2, 0)] = { x: 300, y: 790 };
  return st;
})());
const onNyxx = (st) => {
  st[P(0, 0)] = { x: 540, y: 500 }; st.mk = { x: 480, y: 445 };
  cluster(st, [...MEL, P(1, 4), P(2, 4)], 400, 580, 4);
  cluster(st, ALLBACK, 270, 400, 4);
  st[P(1, 0)] = { x: 520, y: 380 }; st[P(2, 0)] = { x: 520, y: 640 }; return st;
};
step('s8', 'Nyxx', T('manual'), 'Nyxx', '', kite(onNyxx(npc({}, ['boss']))));
step('s9', 'Ghosts at 5%', T('hp', '5'), 'At 5%', '', (() => {
  const st = onNyxx(npc({}, ['boss']));
  // Kiters bring the remaining reds in to die on the raid.
  Object.assign(st, { red1: { x: 420, y: 250 }, red2: { x: 420, y: 760 }, [P(3, 0)]: { x: 360, y: 210 }, [P(3, 2)]: { x: 480, y: 210 }, [P(3, 1)]: { x: 360, y: 800 }, [P(3, 3)]: { x: 480, y: 800 },
    k1: { points: [[270, 280], [395, 255]] }, k2: { points: [[270, 760], [395, 760]] }, mk: { x: 420, y: 300 } });
  return st;
})(), 1);

// To map units: positions and zone sizes x SC.
steps.forEach((st) => Object.values(st.state).forEach((v) => {
  ['x', 'y', 'r'].forEach((k) => { if (v[k] != null) v[k] = Math.round((v[k] - (k === 'x' ? X0 : 0)) * SC); });
  if (v.points) v.points = v.points.map((q) => [Math.round((q[0] - X0) * SC), Math.round(q[1] * SC)]);
}));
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
  arena: { kind: 'image', src: 'maps/nyxx_platform.webp', imgW: 916, imgH: 784, crop: [291, 83, 251, 534], w: 940, h: 2000, scale: 2 }, overview, roster: { groups }, objects, steps,
  caption: { x: 0.02, y: 0.03, collapsed: true } };
fs.writeFileSync(R + 'examples/nyxx.mnmraid.json', JSON.stringify(plan, null, 1) + '\n');
console.log('ok', steps.length, 'steps');

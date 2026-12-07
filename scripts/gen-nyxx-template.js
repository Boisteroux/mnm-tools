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
    { id: 'frontal', name: 'Drake frontal AE', shape: 'cone', cooldown: '', desc: 'Dala Nar and Malen Kai hit everything in front of them. Tanks turn them away; everyone else stays behind or to the side.' },
    { id: 'shield', name: 'Drake shield', shape: 'circle', cooldown: '', desc: 'Nyxx is shielded while the drakes live. Once both are dead, no new adds spawn.' },
    { id: 'manaheal', name: 'Mana heal', shape: 'circle', cooldown: '', desc: 'Nyxx heals himself with his mana. Drain or burn it so he can’t.' },
    { id: 'lock', name: 'Locked at 5%', shape: 'circle', cooldown: '', desc: 'Nyxx can’t drop below 5% while any ghost is still alive. Kill them all.' },
  ],
  arenas: [{ id: 'platform', label: 'Nyxx’s platform', image: 'maps/nyxx_platform.webp', width: 1832, height: 1568, crop: [440, 112, 740, 1208], scale: 2 }],
  template: 'examples/nyxx.mnmraid.json',
  notes: 'Everything spawns at the start; kill order Chaplain, Captain, Dala Nar, Malen Kai, Watchman, Nyxx. The whole fight is on the stone platform: raid on the west half, reds kited along the east wall.',
};
const i = encs.encounters.findIndex((e) => e.id === 'nyxx'); encs.encounters[i] = enc;
fs.writeFileSync(R + 'encounters.json', JSON.stringify(encs, null, 1) + '\n');

// Roster: G1 holds the kill order, G2 Dala Nar (northwest), G3 Malen Kai (southwest), G4 kites, G5 damage.
const G = [
  ['Kill order', 'MT', '#f59e0b', [['tank', 'fighter', 'TankyTank1'], ['healer', 'cleric'], ['healer', 'cleric'], ['support', 'enchanter'], ['dps', 'monk'], ['ranged', 'wizard']]],
  ['NW: Dala Nar', 'N', '#06b6d4', [['tank', 'paladin', 'TankyTank2'], ['healer', 'cleric'], ['healer', 'shaman'], ['support', 'bard'], ['dps', 'rogue'], ['ranged', 'archer']]],
  ['SW: Malen Kai', 'S', '#a3e635', [['tank', 'shadow-knight', 'TankyTank3'], ['healer', 'cleric'], ['healer', 'druid'], ['support', 'bard'], ['dps', 'rogue'], ['ranged', 'archer']]],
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
  { id: 'dala', kind: 'add', label: 'Dala Nar' }, { id: 'mala', kind: 'add', label: 'Malen Kai' },
  { id: 'chap', kind: 'add', label: 'Chaplain' }, { id: 'capt', kind: 'add', label: 'Captain' }, { id: 'watch', kind: 'add', label: 'Watchman' },
  { id: 'red1', kind: 'add', label: 'Red' }, { id: 'red2', kind: 'add', label: 'Red' },
  ...groups.map((g) => ({ id: g.id, kind: 'group' })), ...groups.flatMap((g) => g.slots.map((s) => ({ id: s.id, kind: 'player' }))),
  { id: 'zsh', kind: 'zone', shape: 'circle', color: '#a855f7', opacity: 0.25, label: '' },
  { id: 'zfn', kind: 'zone', shape: 'cone', color: '#ef4444', opacity: 0.35, label: 'Frontal', arc: 70 },
  { id: 'zfs', kind: 'zone', shape: 'cone', color: '#ef4444', opacity: 0.35, label: 'Frontal', arc: 70 },
  { id: 'k1', kind: 'arrow', color: '#ec4899', width: 4, dash: true }, { id: 'k2', kind: 'arrow', color: '#ec4899', width: 4, dash: true }, // k2 only at 5%
  { id: 'r1', kind: 'arrow', color: '#3b82f6', width: 6 }, { id: 'r2', kind: 'arrow', color: '#3b82f6', width: 6 },
  { id: 'r3', kind: 'arrow', color: '#facc15', width: 6 },
  { id: 'mk', kind: 'marker', icon: 'skull', color: '#facc15' },
  { id: 't1', kind: 'text', text: 'Kill order:\nChaplain › Captain › Dala Nar › Malen Kai › Watchman › Nyxx', size: 26, color: '#facc15' },
  { id: 't2', kind: 'text', text: 'Both drakes dead: no new adds', size: 32, color: '#facc15' },
];
// Layout below is written in layout units ("u", see K below) and converted to map units at the end (the map is
// shown at scale 2 so the platform has room); clusters keep tokens 56 apart on the map.
// Layout units ("u") are the first crop's: u = (px2 - 211) * 1.873 on the 2x image, i.e. source pixel
// x = (u / 1.873 + 211) / 2, y = (u / 1.873 + 83) / 2. The arena is now the 4x redraw
// (scripts/redraw-nyxx-platform.py) cropped to source px x 110-295, y 28-330 (rim and wall included
// with a margin) at map scale 2: 2000 units over 302 source px.
const K = 2000 / 302, toX = (u) => ((u / 1.873 + 211) / 2 - 110) * K, toY = (u) => ((u / 1.873 + 83) / 2 - 28) * K;
const F = K / (2 * 1.873), GAP = 56 / F; // F: map units per layout unit; clusters stay 56 apart on the map
// Places ids in rows of 3, GAP apart, centred on (cx, cy).
function cluster(st, list, cx, cy, cols = 3) {
  list.forEach((id, k) => { const c = k % cols, r = Math.floor(k / cols), rows = Math.ceil(list.length / cols);
    st[id] = { x: Math.round(cx + (c - (Math.min(cols, list.length) - 1) / 2) * GAP), y: Math.round(cy + (r - (rows - 1) / 2) * GAP) }; });
  return st;
}
// The arena is the stone platform (maps/nyxx_platform.webp, cropped to the stone). Coordinates here
// are layout units (see K): the stone is roughly x 175-575, y 55-955,
// rounded on its west side, with a rock bulge on the east wall around y 300-450 (wall at x ~520).
// Everything spawns at the start; the steps are the kill order, not phases. The raid holds the west
// half: Nyxx middle west, Dala Nar northwest, Malen Kai southwest; the reds are kited up and down
// the east wall.
const SPAWN = { boss: [430, 500], chap: [420, 400], capt: [420, 600], watch: [480, 500], dala: [380, 200], mala: [380, 800] };
const npc = (st, which) => { which.forEach((k) => (st[k] = { x: SPAWN[k][0], y: SPAWN[k][1] })); return st; };
const camp = (st, gs) => { gs.forEach((g) => cluster(st, ids(g), 250, 380 + g * 60)); return st; }; // west half, before the pull
const MEL = [P(0, 4), P(4, 0), P(4, 1), P(4, 2), P(4, 3)];
const BACK = [P(0, 1), P(0, 2), P(0, 3), P(0, 5), P(4, 4), P(4, 5), P(3, 4), P(3, 5)];
const REST = (g) => ids(g).slice(1); // a group without its tank
// Where things are held once pulled: the main tank keeps Nyxx and the adds still waiting their turn
// together in the middle west; the current target stands just north of Nyxx.
const HOLD = { boss: [255, 525], tank: [205, 490], target: [255, 455], wait: [[210, 420], [210, 570], [300, 585]] };
const DALA = [285, 250], MALA = [285, 750];
// Reds kited in one loop up and down the east wall: south along the wall, north a little inside it.
const kite = (st) => Object.assign(st, {
  red1: { x: 505, y: 250 }, red2: { x: 490, y: 720 },
  k1: { points: [[500, 170], [510, 300], [520, 460], [565, 620], [565, 830], [495, 840], [485, 600], [475, 380], [470, 180], [500, 170]] },
  [P(3, 0)]: { x: 512, y: 320 }, [P(3, 2)]: { x: 470, y: 200 }, [P(3, 1)]: { x: 485, y: 650 }, [P(3, 3)]: { x: 560, y: 800 },
});
// Drake tanks sit on the outside (northwest / southwest corner) so each frontal points away from the raid.
const drakes = (st, dala = true, mala = true) => {
  if (dala) Object.assign(st, { dala: { x: DALA[0], y: DALA[1] }, [P(1, 0)]: { x: 255, y: 200 }, zfn: { x: DALA[0], y: DALA[1], r: 100, rot: -120 } }, cluster({}, REST(1), 345, 310));
  if (mala) Object.assign(st, { mala: { x: MALA[0], y: MALA[1] }, [P(2, 0)]: { x: 255, y: 800 }, zfs: { x: MALA[0], y: MALA[1], r: 100, rot: 120 } }, cluster({}, REST(2), 345, 690));
  return st;
};
const shield = (st) => (st.boss ? Object.assign(st, { zsh: { x: st.boss.x, y: st.boss.y, r: 45 } }) : st);
// The main tank's spot: Nyxx, the current target and whoever is still waiting.
const hold = (st, target, waiting) => {
  st.boss = { x: HOLD.boss[0], y: HOLD.boss[1] }; st[P(0, 0)] = { x: HOLD.tank[0], y: HOLD.tank[1] };
  if (target) { st[target] = { x: HOLD.target[0], y: HOLD.target[1] }; st.mk = { x: HOLD.target[0] + 35, y: HOLD.target[1] - 30 }; }
  waiting.forEach((k, j) => (st[k] = { x: HOLD.wait[j][0], y: HOLD.wait[j][1] }));
  return st;
};
// Damage on the main tank's target from the east side; casters and healers just south-east of them.
const onHold = (st, extraBack = []) => { cluster(st, MEL, 330, 455); cluster(st, BACK.concat(extraBack), 335, 560, 4); return st; };

const steps = [];
const step = (id, title, trigger, section, notes, state, duration = 1.5) => steps.push({ id, title, trigger, section, notes, duration, state });
const T = (type, value = null) => ({ type, value });

step('s1', 'Setup', T('start'), 'Setup', '', shield(npc(camp({ t1: { x: 385, y: 960 } }, [0, 1, 2, 3, 4]), ['boss', 'dala', 'mala', 'chap', 'capt', 'watch'])));
step('s2', 'Pull', T('manual'), 'Pull', '', (() => {
  const st = shield(npc(camp({}, [0, 4]), ['boss', 'chap', 'capt', 'watch', 'dala', 'mala']));
  Object.assign(st, { [P(1, 0)]: { x: 345, y: 205 }, [P(2, 0)]: { x: 345, y: 795 }, [P(0, 0)]: { x: 380, y: 500 },
    red1: { x: 520, y: 260 }, red2: { x: 520, y: 740 }, [P(3, 0)]: { x: 470, y: 300 }, [P(3, 2)]: { x: 470, y: 250 }, [P(3, 1)]: { x: 470, y: 700 }, [P(3, 3)]: { x: 470, y: 750 },
    r1: { points: [[280, 430], [335, 230]] }, r2: { points: [[280, 510], [335, 770]] }, r3: { points: [[270, 375], [360, 480]] } });
  cluster(st, REST(1), 300, 300); cluster(st, REST(2), 300, 700);
  return st;
})());
step('s3', 'Chaplain', T('manual'), 'Chaplain', '', kite(drakes(shield(onHold(hold({}, 'chap', ['capt', 'watch']))))));
step('s4', 'Captain', T('manual'), 'Captain', '', kite(drakes(shield(onHold(hold({}, 'capt', ['watch']))))));
// On a drake the damage stands on its raid side, out of the frontal; the main tank keeps Nyxx and the Watchman.
const onDrake = (st, n) => {
  cluster(st, MEL, 330, n ? 760 : 240);
  cluster(st, BACK.concat(n ? ids(1) : []), 340, n ? 560 : 440, 4); // Dala Nar is dead: the north group joins the casters
  st.mk = n ? { x: MALA[0] - 40, y: MALA[1] - 20 } : { x: DALA[0] - 40, y: DALA[1] + 20 }; return st; };
step('s5', 'Dala Nar', T('manual'), 'Dala Nar', '', kite(onDrake(drakes(shield(hold({}, null, ['watch']))), 0)));
step('s6', 'Malen Kai', T('manual'), 'Malen Kai', '', kite(onDrake(drakes(shield(hold({}, null, ['watch'])), false, true), 1)));
const DRAKE_GROUPS = [...REST(1), ...REST(2)].filter((id) => id !== P(1, 4) && id !== P(2, 4));
const free = (st) => { cluster(st, [...MEL, P(1, 4), P(2, 4)], 335, 455, 4); cluster(st, BACK.concat(DRAKE_GROUPS), 330, 600, 4);
  st[P(1, 0)] = { x: 230, y: 330 }; st[P(2, 0)] = { x: 230, y: 680 }; return st; };
step('s7', 'Watchman', T('manual'), 'Watchman', '', kite(free(hold({ t2: { x: 385, y: 960 } }, 'watch', []))));
step('s8', 'Nyxx', T('manual'), 'Nyxx', '', (() => { const st = kite(free(hold({}, null, []))); st.mk = { x: HOLD.boss[0] + 45, y: HOLD.boss[1] - 35 }; return st; })());
step('s9', 'Ghosts at 5%', T('hp', '5'), 'At 5%', '', (() => {
  const st = free(hold({}, null, []));
  // Kiters bring the remaining reds off the wall to die on the raid.
  Object.assign(st, { red1: { x: 400, y: 400 }, red2: { x: 400, y: 640 }, [P(3, 0)]: { x: 440, y: 370 }, [P(3, 2)]: { x: 450, y: 420 }, [P(3, 1)]: { x: 440, y: 670 }, [P(3, 3)]: { x: 450, y: 620 },
    k1: { points: [[505, 250], [420, 395]] }, k2: { points: [[490, 720], [420, 645]] }, mk: { x: 400, y: 360 } });
  return st;
})(), 1);

// To map units: positions through toX/toY, zone sizes x F.
steps.forEach((st) => Object.values(st.state).forEach((v) => {
  if (v.x != null) v.x = Math.round(toX(v.x)); if (v.y != null) v.y = Math.round(toY(v.y)); if (v.r != null) v.r = Math.round(v.r * F);
  if (v.points) v.points = v.points.map((q) => [Math.round(toX(q[0])), Math.round(toY(q[1]))]);
}));
const overview = [
  '## Setup',
  'Everything is up from the start: Nyxx, his two drakes **Dala Nar** and **Malen Kai**, the Chaplain, the Captain, the Watchman and the red ghosts. The steps are the **kill order**, not phases: **Chaplain, Captain, Dala Nar, Malen Kai, Watchman, Nyxx**. The raid stays on the **west half** of the platform.',
  '- **TankyTank1** (Kill order group): Nyxx and the kill order, middle west',
  '- **TankyTank2** (NW group): Dala Nar, in the northwest',
  '- **TankyTank3** (SW group): Malen Kai, in the southwest',
  '',
  'Macros:',
  '- /gu ORDER = Chaplain, Captain, DALA, MALEN, Watchman, NYXX = TankyTank1',
  '- /gu Left/North = DALA = TankyTank2',
  '- /gu Right/South = MALEN = TankyTank3',
  '- /target Dala · /target Malen · /target Chaplain · /target Nyxx',
  '',
  '## Pull',
  'The main tank takes Nyxx and the adds to the middle west. The drake tanks take Dala Nar to the northwest and Malen Kai to the southwest, turned so each **frontal AE** points away from the raid. Wizards and Rangers pick up the **reds** and kite them up and down the **east wall**, with snare, for the whole fight.',
  '',
  '## Chaplain',
  'He heals the drakes: **snare or root him** so he can’t reach them, and kill him first.',
  '',
  '## Captain',
  'Can’t be snared, rooted or mezzed. Killing him frees the healer who has been keeping his tank alive.',
  '',
  '## Dala Nar',
  'The drakes **shield Nyxx**. Damage stands on Dala Nar’s raid side, out of the frontal; dance away if it turns.',
  '',
  '## Malen Kai',
  'Same, in the southwest. Once **both** drakes are dead, no new adds spawn.',
  '',
  '## Watchman',
  'Can be snared or rooted. Kill him before Nyxx.',
  '',
  '## Nyxx',
  'He **heals himself with his mana**: drain or burn it the whole time.',
  '',
  '## At 5%',
  'Nyxx is **locked at 5%** until every remaining ghost is dead. Kiters bring their reds off the wall to the raid to die, then finish Nyxx.',
].join('\n');

const plan = { v: 1, id: 'nyxx-template', title: 'Nyxx: kill order and drakes (template)', encounter: enc,
  arena: { kind: 'image', src: 'maps/nyxx_platform.webp', imgW: 1832, imgH: 1568, crop: [440, 112, 740, 1208], w: 1225, h: 2000, scale: 2 }, overview, roster: { groups }, objects, steps,
  caption: { x: 0.02, y: 0.03, collapsed: true } };
fs.writeFileSync(R + 'examples/nyxx.mnmraid.json', JSON.stringify(plan, null, 1) + '\n');
console.log('ok', steps.length, 'steps');

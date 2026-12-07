// mnm-raid — step-based boss strategy planner. Phase 1: plans live in this browser
// (localStorage) and travel as .mnmraid.json files; accounts/sharing are Phase 2.
// Loaded on demand by app.js (openRaid) for #/raid routes; spec: docs/mnm-raid-spec.md.
// Vanilla JS + SVG, no deps: SVG gives free hit-testing/drag, stays crisp when pinch-zoomed
// on phones, and serialises to PNG later (Phase 3).
(() => {
'use strict';
const BASE = 'mnm-raid/';
const U = 1000;          // arena units on the longer side, so positions never depend on image size
const HOLD = 1.6;        // seconds playback rests on each step (÷ speed) so captions can be read
const GRID = 25;
const UNDO_MAX = 100;    // spec asks ≥50
const LS_INDEX = 'mnmraid.index', LS_PLAN = 'mnmraid.plan.', LS_LAST = 'mnmraid.last';
const EXAMPLE_ID = 'example'; // the shipped example: never stored; the first change saves a copy
// Hard caps: a group holds 6; a fight that isn't a world boss takes at most 5 groups (30 people),
// or fewer when the encounter says so (Bone Construct: 1).
const GROUP_SIZE = 6, MAX_GROUPS = 5;
const groupCap = (enc) => { const hard = enc.type === 'world' ? Infinity : MAX_GROUPS, m = enc.groups && enc.groups.max; return m != null && m !== '' ? Math.min(+m, hard) : hard; };
const GROUP_COLORS = ['#f59e0b', '#06b6d4', '#ec4899', '#84cc16', '#8b5cf6', '#f97316', '#14b8a6', '#e11d48', '#eab308', '#0ea5e9', '#d946ef', '#22c55e'];
const MARKERS = ['skull', 'star', 'x', '1', '2', '3', '4', '5', '6', '7', '8'];
const ZONE_SHAPES = [['circle', 'Circle'], ['cone', 'Cone'], ['line', 'Line'], ['rect', 'Rectangle']];
const TRIGGERS = [['start', 'Start'], ['time', 'Time'], ['hp', 'Boss HP %'], ['ability', 'After ability'], ['manual', 'On call']];
const KIND_Z = { zone: 0, arrow: 1, marker: 2, add: 3, boss: 4, group: 5, player: 6, text: 7 };
// Floating toolbar over the arena. Zone tools are one 'zone' tool with a shape; roster, NPCs and
// markers come from the left palette instead (drag or click-then-click).
const TOOLS = [ // [id, glyph, title, key, zone shape]
  ['select', '↖', 'Select and move (V)', 'v'], ['arrow', '➚', 'Arrow: drag from start to end (R)', 'r'],
  ['circle', '◯', 'Circle zone (C)', 'c', 'circle'], ['cone', '◸', 'Cone zone (O)', 'o', 'cone'], ['line', '━', 'Line zone (L)', 'l', 'line'],
  ['rect', '▭', 'Rectangle zone (B)', 'b', 'rect'], ['text', 'T', 'Text (T)', 't']];
const MARKER_GLYPH = { skull: '☠', star: '★', x: '✕' };

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const clone = (o) => JSON.parse(JSON.stringify(o));
const r1 = (n) => Math.round((+n || 0) * 10) / 10;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const lerpAng = (a, b, t) => a + ((((b - a) % 360) + 540) % 360 - 180) * t; // shortest way round
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const safeColor = (c, d) => (/^#[0-9a-f]{3,8}$/i.test(c || '') ? c : d || '#ef4444');
const uid = () => (window.crypto && crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2)).replace(/-/g, '').slice(0, 12);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'plan';
// Phones get the viewer only (spec: editing on phones is a non-goal).
const isPhone = () => matchMedia('(max-width: 760px)').matches || (matchMedia('(pointer: coarse)').matches && !matchMedia('(pointer: fine)').matches);
let UIDN = 0;

// ---- Data: classes.json + encounters.json (hand-authored), maps.json for arena images ----

let CL = null, ENC = [], DEF_ENC = '', MAPZ = [], IMGS = {}; // IMGS: image file → { width, height } (zone maps + encounter room images)
const ROLE = {}, CLS = {};
const ROLE_SHAPES = {
  shield: '<path fill="currentColor" d="M12 2l8 3v6c0 5-3.5 9-8 11-4.5-2-8-6-8-11V5z"/>',
  cross: '<path fill="currentColor" d="M9 3h6v6h6v6h-6v6H9v-6H3V9h6z"/>',
  eye: '<path fill="none" stroke="currentColor" stroke-width="2.5" d="M2 14s4-6 10-6 10 6 10 6-4 6-10 6S2 14 2 14z"/><circle fill="currentColor" cx="12" cy="14" r="3"/><path fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" d="M12 2v3M6 4l1.5 2.5M18 4l-1.5 2.5"/>',
  sword: '<path fill="currentColor" d="M18.5 2H22v3.5L11.5 16 8 12.5z"/><path fill="currentColor" d="M4.2 11.4l8.4 8.4-2 2-8.4-8.4z"/><path fill="currentColor" d="M8.4 17.6l-4.6 4.6-2-2 4.6-4.6z"/>',
  bow: '<path fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" d="M3.5 9.5Q18 5.5 14.5 20.5"/><path fill="none" stroke="currentColor" stroke-width="1.8" d="M3.5 9.5L14.5 20.5"/><path fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" d="M4.5 19.5L18 6"/><path fill="currentColor" d="M21.5 2.5l-1.4 7.1-5.7-5.7z"/>',
};
const STAR = '<path fill="currentColor" d="M12 2l2.9 6.6 7.1.6-5.4 4.7 1.6 7.1L12 17.3 5.8 21l1.6-7.1L2 9.2l7.1-.6z"/>';
const roleIcon = (r, px) => '<svg viewBox="0 0 24 24" width="' + px + '" height="' + px + '" aria-hidden="true">' + (ROLE_SHAPES[r.shape] || '') + '</svg>';
const EXTRA_DEFS =
  '<symbol id="rp-m-skull" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a8 8 0 0 0-8 8v4l2 1.5V20h12v-4.5l2-1.5v-4a8 8 0 0 0-8-8z"/><circle cx="9" cy="11" r="2" fill="#000"/><circle cx="15" cy="11" r="2" fill="#000"/></symbol>' +
  '<symbol id="rp-m-star" viewBox="0 0 24 24">' + STAR + '</symbol>' +
  '<symbol id="rp-m-x" viewBox="0 0 24 24"><path d="M5 5l14 14M19 5L5 19" stroke="currentColor" stroke-width="4" stroke-linecap="round"/></symbol>' +
  '<symbol id="rp-boss" viewBox="0 0 24 24"><path fill="currentColor" d="M3 6l4 5 5-7 5 7 4-5-2 13H5z"/></symbol>';

async function getJSON(u) { const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u + ' → ' + r.status); return r.json(); }
async function boot() {
  if (CL) return;
  const [c, e, m] = await Promise.all([getJSON(BASE + 'classes.json'), getJSON(BASE + 'encounters.json'), getJSON('maps.json').catch(() => ({ zones: [] }))]);
  ENC = e.encounters || []; DEF_ENC = e.default || '';
  MAPZ = (m.zones || []).filter((z) => z.image && !z.comingSoon && z.width && z.height);
  c.roles.forEach((r) => (ROLE[r.id] = r));
  c.classes.forEach((k) => (CLS[k.id] = k));
  MAPZ.forEach((z) => (IMGS[z.image] = { width: z.width, height: z.height, name: 'Map: ' + z.name }));
  ENC.forEach((en) => (en.arenas || []).forEach((a) => { const f = String(a.image || '').split('/').pop(); if (f && a.width && a.height) IMGS[f] = { width: a.width, height: a.height, name: a.label || en.name }; }));
  const sprite = document.createElement('div');
  sprite.innerHTML = '<svg id="rp-sprite" xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
    Object.entries(ROLE_SHAPES).map(([k, d]) => '<symbol id="rp-r-' + k + '" viewBox="0 0 24 24">' + d + '</symbol>').join('') + EXTRA_DEFS + '</defs></svg>';
  document.body.appendChild(sprite.firstChild);
  CL = c;
}

// ---- Storage: an index list + one key per plan, so the list page never parses every plan ----

let saveErr = null;
const store = {
  index() { try { return JSON.parse(localStorage.getItem(LS_INDEX)) || []; } catch { return []; } },
  get(id) { try { const p = JSON.parse(localStorage.getItem(LS_PLAN + id)); return p ? normalize(p) : null; } catch { return null; } },
  put(plan) {
    try {
      localStorage.setItem(LS_PLAN + plan.id, JSON.stringify(plan));
      const ix = store.index().filter((p) => p.id !== plan.id);
      ix.unshift({ id: plan.id, title: plan.title, enc: plan.encounter.name, groups: plan.roster.groups.length, steps: plan.steps.length, updated: Date.now() });
      localStorage.setItem(LS_INDEX, JSON.stringify(ix));
      saveErr = null; return true;
    } catch (e) { saveErr = e; return false; }
  },
  del(id) { localStorage.removeItem(LS_PLAN + id); localStorage.setItem(LS_INDEX, JSON.stringify(store.index().filter((p) => p.id !== id))); },
};

// ---- Plan document (spec §3.4) ----

function nextId(plan, prefix) {
  const used = new Set(plan.objects.map((o) => o.id).concat(plan.steps.map((s) => s.id)));
  plan.roster.groups.forEach((g) => { used.add(g.id); g.slots.forEach((s) => used.add(s.id)); });
  let i = 1; while (used.has(prefix + i)) i++;
  return prefix + i;
}
const imgFile = (src) => String(src).split('/').pop();
function mapByImage(src) { return IMGS[imgFile(src)]; }
// scale > 1 makes the map bigger in arena units while tokens keep their size, for rooms that are
// large in the game but small in the image (a 30-person platform drawn 400 px wide).
const MAP_SCALES = [1, 1.5, 2, 2.5, 3, 4];
function imageArena(src, crop, scale) {
  const z = mapByImage(src); if (!z) return shapeArena('circle');
  const c = crop && crop.length === 4 && crop[2] > 0 && crop[3] > 0 ? crop.map((n) => Math.round(+n)) : [0, 0, z.width, z.height];
  const sc = MAP_SCALES.includes(+scale) ? +scale : 1, k = (U * sc) / Math.max(c[2], c[3]);
  return Object.assign({ kind: 'image', src: 'maps/' + imgFile(src), imgW: z.width, imgH: z.height, crop: c, w: Math.round(c[2] * k), h: Math.round(c[3] * k) }, sc === 1 ? {} : { scale: sc });
}
// Moves every position and zone size by f, so the plan stays put on the map when its scale changes.
function rescalePlan(plan, f) {
  const m = (n) => r1(+n * f);
  plan.steps.forEach((st) => Object.values(st.state).forEach((v) => {
    ['x', 'y', 'r', 'w', 'h'].forEach((k) => { if (v[k] != null) v[k] = m(v[k]); });
    if (Array.isArray(v.points)) v.points = v.points.map((p) => [m(p[0]), m(p[1])]);
  }));
}
function shapeArena(shape, points) { return { kind: 'shape', shape, points: points || null, w: U, h: U }; }
function arenaFor(enc) {
  const a = (enc.arenas || [])[0];
  if (a && a.image && mapByImage(a.image)) return imageArena(a.image, a.crop, a.scale);
  const z = MAPZ.find((m) => m.name === enc.zone);
  return z ? imageArena('maps/' + z.image) : shapeArena('circle');
}
function newPlan(enc, title, nGroups, preset) {
  enc = clone(enc);
  const arena = arenaFor(enc);
  const plan = { v: 1, id: 'local-' + uid(), title: title || enc.name + ' strat', encounter: enc, arena, overview: '',
    roster: { groups: [] }, objects: [{ id: 'boss', kind: 'boss', label: enc.name }],
    steps: [{ id: 's1', title: 'Pull', trigger: { type: 'start', value: null }, notes: '', duration: 1.5, state: { boss: { x: arena.w / 2, y: arena.h / 2 } } }],
    caption: { x: 0.02, y: 0.03, collapsed: false } };
  for (let i = 0; i < nGroups; i++) addGroup(plan, preset);
  return plan;
}
function addGroup(plan, preset) {
  const n = plan.roster.groups.length;
  const g = { id: nextId(plan, 'g'), name: 'Group ' + (n + 1), short: 'G' + (n + 1), color: GROUP_COLORS[n % GROUP_COLORS.length], slots: [] };
  plan.roster.groups.push(g); plan.objects.push({ id: g.id, kind: 'group' });
  fillPreset(plan, g, preset);
  return g;
}
function addSlot(plan, g, role) { const s = { id: nextId(plan, 'p'), role: role || 'dps', class: null, name: null }; g.slots.push(s); plan.objects.push({ id: s.id, kind: 'player' }); return s; }
function removeObj(plan, id) { plan.objects = plan.objects.filter((o) => o.id !== id); plan.steps.forEach((s) => delete s.state[id]); }
function removeSlot(plan, g, sid) { g.slots = g.slots.filter((s) => s.id !== sid); removeObj(plan, sid); }
function removeGroup(plan, g) { g.slots.forEach((s) => removeObj(plan, s.id)); removeObj(plan, g.id); plan.roster.groups = plan.roster.groups.filter((x) => x !== g); }
// Presets keep existing slots (and so their positions): roles are rewritten in order,
// extra slots added or trimmed. A class that can't play the new role is cleared.
function fillPreset(plan, g, presetId) {
  const p = CL.presets.find((x) => x.id === presetId); if (!p) return;
  p.slots.forEach((role, i) => {
    const s = g.slots[i];
    if (!s) return addSlot(plan, g, role);
    s.role = role; if (s.class && !(CLS[s.class] || { roles: [] }).roles.includes(role)) s.class = null;
  });
  g.slots.slice(p.slots.length).forEach((s) => removeSlot(plan, g, s.id));
}
function index(plan) {
  const X = { slot: new Map(), group: new Map(), obj: new Map() };
  plan.roster.groups.forEach((g) => { X.group.set(g.id, g); g.slots.forEach((s) => X.slot.set(s.id, { g, s })); });
  plan.objects.forEach((o) => X.obj.set(o.id, o));
  return X;
}
// Validates and repairs anything loaded (localStorage or an imported file): we render
// these values into SVG/HTML, so colours, image paths and numbers are all constrained.
function normalize(o) {
  if (!o || typeof o !== 'object' || o.v !== 1) throw new Error('Not an mnm-raid plan (v1).');
  if (!Array.isArray(o.steps) || !o.steps.length) throw new Error('The plan has no steps.');
  o.title = String(o.title || 'Untitled plan').slice(0, 120);
  const e = o.encounter = o.encounter && typeof o.encounter === 'object' ? o.encounter : {};
  e.id = String(e.id || 'custom'); e.name = String(e.name || 'Custom encounter'); e.zone = String(e.zone || '');
  e.type = ['group', 'raid', 'world'].includes(e.type) ? e.type : 'group';
  ['abilities', 'requires', 'arenas'].forEach((k) => { if (!Array.isArray(e[k])) e[k] = []; });
  e.groups = Object.assign({ min: 1, recommended: 1, max: null }, e.groups || {});
  e.abilities.forEach((a, i) => { a.id = String(a.id || 'ab' + (i + 1)); a.name = String(a.name || ''); });
  const A = o.arena || {};
  if (A.kind === 'image' && /^maps\/[\w.-]+$/.test(A.src || '') && (!CL || mapByImage(A.src))) o.arena = CL ? imageArena(A.src, A.crop, A.scale) : A;
  else if (A.kind === 'shape' && ['circle', 'rect', 'polygon'].includes(A.shape)) o.arena = shapeArena(A.shape, Array.isArray(A.points) && A.points.length > 2 ? A.points.map((p) => [+p[0] || 0, +p[1] || 0]) : null);
  else o.arena = shapeArena('circle'); // unknown/external image sources are dropped, never fetched
  if (o.arena.shape === 'polygon' && !o.arena.points) o.arena.shape = 'circle';
  o.roster = o.roster && Array.isArray(o.roster.groups) ? o.roster : { groups: [] };
  o.roster.groups = o.roster.groups.filter((g) => g && g.id);
  o.roster.groups.forEach((g, i) => {
    g.id = String(g.id); g.name = String(g.name || 'Group ' + (i + 1)); g.short = String(g.short || 'G' + (i + 1)).slice(0, 6);
    g.color = safeColor(g.color, GROUP_COLORS[i % GROUP_COLORS.length]);
    g.slots = (Array.isArray(g.slots) ? g.slots : []).filter((s) => s && s.id);
    g.slots.forEach((s) => {
      s.id = String(s.id); if (!ROLE[s.role] && CL) s.role = 'dps'; if (s.class && CL && !CLS[s.class]) s.class = null;
      if (s.class && CL && !CLS[s.class].roles.includes(s.role)) s.role = CLS[s.class].roles[0]; // e.g. older plans: Wizard was 'dps', now 'ranged'
      s.name = s.name ? String(s.name).slice(0, 40) : null; // kept for a later phase; never shown (plans name classes/roles, not people)
    });
  });
  o.objects = (Array.isArray(o.objects) ? o.objects : []).filter((x) => x && x.id && KIND_Z[x.kind] != null);
  o.objects.forEach((x) => { x.id = String(x.id); if (x.color) x.color = safeColor(x.color); });
  const have = new Set(o.objects.map((x) => x.id));
  o.roster.groups.forEach((g) => { if (!have.has(g.id)) o.objects.push({ id: g.id, kind: 'group' }); g.slots.forEach((s) => { if (!have.has(s.id)) o.objects.push({ id: s.id, kind: 'player' }); }); });
  o.steps.forEach((s, i) => {
    s.id = String(s.id || 's' + (i + 1)); s.title = String(s.title || 'Step ' + (i + 1)).slice(0, 80);
    s.trigger = s.trigger && TRIGGERS.some((t) => t[0] === s.trigger.type) ? s.trigger : { type: 'manual', value: null };
    s.notes = String(s.notes || ''); s.duration = clamp(+s.duration >= 0 ? +s.duration : 1.5, 0, 30);
    s.state = s.state && typeof s.state === 'object' ? s.state : {};
  });
  o.overview = String(o.overview || '');
  o.caption = Object.assign({ x: 0.02, y: 0.03, collapsed: false }, o.caption || {});
  return o;
}

// ---- Text: markdown subset (headings, bold, italic, lists, links), escaped first ----

function mdInline(s) {
  return esc(s)
    .replace(/\[([^\]]+)\]\(((?:https?:\/\/|#\/)[^\s)]+)\)/g, (m, t, u) => '<a href="' + u + '"' + (u[0] === '#' ? '' : ' target="_blank" rel="noopener nofollow"') + '>' + t + '</a>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*\w])[*_]([^*_\s][^*_]*?)[*_](?![*\w])/g, '$1<i>$2</i>');
}
function md(src) {
  const out = []; let list = null, para = [];
  const flushP = () => { if (para.length) out.push('<p>' + mdInline(para.join(' ')) + '</p>'); para = []; };
  const flushL = () => { if (list) out.push('</' + list + '>'); list = null; };
  for (const line of String(src || '').replace(/\r/g, '').split('\n')) {
    let m;
    if ((m = /^(#{1,3})\s+(.*)$/.exec(line))) { flushP(); flushL(); const h = 'h' + (m[1].length + 2); out.push('<' + h + '>' + mdInline(m[2]) + '</' + h + '>'); }
    else if ((m = /^\s*(?:([-*+])|\d+[.)])\s+(.*)$/.exec(line))) {
      flushP(); const t = m[1] ? 'ul' : 'ol';
      if (list !== t) { flushL(); out.push('<' + t + '>'); list = t; }
      out.push('<li>' + mdInline(m[2]) + '</li>');
    } else if (!line.trim()) { flushP(); flushL(); }
    else { flushL(); para.push(line.trim()); }
  }
  flushP(); flushL();
  return out.join('');
}
const HEAD_RE = /^(#{1,3})\s+(.+?)\s*$/;
const headings = (src) => String(src || '').replace(/\r/g, '').split('\n').map((l) => HEAD_RE.exec(l)).filter(Boolean).map((m) => m[2]);
// A step can show an overview section instead of its own notes: written once, shown in both places.
function section(src, title) {
  const lines = String(src || '').replace(/\r/g, '').split('\n');
  const i = lines.findIndex((l) => { const m = HEAD_RE.exec(l); return m && m[2] === title; });
  if (i < 0) return null;
  const lvl = HEAD_RE.exec(lines[i])[1].length, body = [];
  for (let j = i + 1; j < lines.length; j++) { const m = HEAD_RE.exec(lines[j]); if (m && m[1].length <= lvl) break; body.push(lines[j]); }
  return body.join('\n').trim();
}
const captionOf = (plan, st) => (st.section && section(plan.overview, st.section) != null ? section(plan.overview, st.section) : st.notes);
const abilityOf = (plan, id) => plan.encounter.abilities.find((a) => a.id === id);
function trigText(plan, t) {
  if (!t) return '';
  if (t.type === 'start') return 'Start';
  if (t.type === 'time') return t.value || '0:00';
  if (t.type === 'hp') return 'Boss ' + (t.value || '?') + '%';
  if (t.type === 'ability') { const a = abilityOf(plan, t.value); return 'after ' + (a ? a.name : '?'); }
  return 'on call';
}

// ---- Animation: a fractional playhead p (2.5 = halfway into step 4) → per-object state ----

function frameAt(plan, p) {
  const n = plan.steps.length; p = clamp(p, 0, n - 1);
  const k = Math.floor(p + 1e-9), f = p - k, A = plan.steps[k].state, fr = {};
  if (f < 1e-4 || k >= n - 1) { for (const id in A) fr[id] = { s: A[id], a: 1 }; return fr; }
  const B = plan.steps[k + 1].state, e = ease(f);
  for (const id in A) fr[id] = id in B ? { s: mix(A[id], B[id], e), a: 1 } : { s: A[id], a: 1 - e }; // leaving: fade out
  for (const id in B) if (!(id in A)) fr[id] = { s: B[id], a: e }; // arriving: fade in
  return fr;
}
function mix(a, b, t) {
  const o = {};
  for (const k in b) {
    if (k === 'points') o.points = a.points && b.points && a.points.length === b.points.length ? b.points.map((p, i) => [lerp(a.points[i][0], p[0], t), lerp(a.points[i][1], p[1], t)]) : t < 0.5 ? a.points || b.points : b.points;
    else if (k === 'rot') o.rot = lerpAng(+a.rot || 0, +b.rot || 0, t);
    else if (typeof b[k] === 'number' && typeof a[k] === 'number') o[k] = lerp(a[k], b[k], t);
    else o[k] = b[k];
  }
  return o;
}
function makePlayer(getPlan, draw) {
  const P = { p: 0, playing: false, speed: 1, loop: false, hold: 0, last: 0, raf: 0 };
  const n = () => getPlan().steps.length;
  const dur = (i) => Math.max(0.05, +(getPlan().steps[i] || {}).duration || 0);
  P.cur = () => Math.ceil(P.p - 1e-6); // the step being shown or entered
  P.set = (p) => { P.p = clamp(p, 0, n() - 1); draw(); };
  P.play = () => {
    if (n() < 2) return;
    if (P.p >= n() - 1 - 1e-6) P.p = 0;
    P.playing = true; P.hold = Number.isInteger(P.p) ? HOLD * 0.4 : 0; P.last = performance.now();
    cancelAnimationFrame(P.raf); P.raf = requestAnimationFrame(tick); draw();
  };
  P.pause = () => { P.playing = false; cancelAnimationFrame(P.raf); draw(); };
  P.stop = () => { P.playing = false; cancelAnimationFrame(P.raf); };
  function tick(ts) {
    if (!P.playing) return;
    let dt = Math.min(0.1, (ts - P.last) / 1000) * P.speed; P.last = ts;
    while (dt > 0 && P.playing) {
      if (P.hold > 0) { const u = Math.min(P.hold, dt); P.hold -= u; dt -= u; continue; }
      const k = Math.floor(P.p + 1e-9);
      if (k >= n() - 1) { if (P.loop) { P.p = 0; P.hold = HOLD * 0.5; } else P.playing = false; continue; }
      const d = dur(k + 1), need = (k + 1 - P.p) * d;
      if (dt >= need) { P.p = k + 1; dt -= need; P.hold = HOLD; } else { P.p += dt / d; dt = 0; }
    }
    draw();
    if (P.playing) P.raf = requestAnimationFrame(tick);
  }
  return P;
}

// ---- SVG rendering (shared by editor, viewer and thumbnails) ----

const useIcon = (id, size, color) => '<use href="#' + id + '" x="' + -size / 2 + '" y="' + -size / 2 + '" width="' + size + '" height="' + size + '" color="' + (color || '#fff') + '"/>';
function bgMarkup(A, clipId) {
  if (A.kind === 'image') {
    const k = A.w / A.crop[2];
    return '<defs><clipPath id="' + clipId + '"><rect width="' + A.w + '" height="' + A.h + '"/></clipPath></defs>' +
      '<rect width="' + A.w + '" height="' + A.h + '" fill="#0b0d10"/>' +
      '<image href="' + esc(A.src) + '" x="' + r1(-A.crop[0] * k) + '" y="' + r1(-A.crop[1] * k) + '" width="' + r1(A.imgW * k) + '" height="' + r1(A.imgH * k) + '" preserveAspectRatio="none" clip-path="url(#' + clipId + ')"/>' +
      '<rect width="' + A.w + '" height="' + A.h + '" fill="none" stroke="#3a3f47" stroke-width="2"/>';
  }
  const floor = ' fill="#2b2822" stroke="#6b5f4b" stroke-width="6"';
  if (A.shape === 'polygon' && A.points) return '<polygon points="' + A.points.map((p) => r1(p[0]) + ',' + r1(p[1])).join(' ') + '"' + floor + '/>';
  if (A.shape === 'rect') return '<rect x="20" y="20" width="' + (A.w - 40) + '" height="' + (A.h - 40) + '" rx="8"' + floor + '/>';
  return '<circle cx="' + A.w / 2 + '" cy="' + A.h / 2 + '" r="' + (Math.min(A.w, A.h) / 2 - 20) + '"' + floor + '/>';
}
function gridMarkup(A) {
  let d = '';
  for (let x = 0; x <= A.w; x += GRID) d += 'M' + x + ' 0V' + A.h;
  for (let y = 0; y <= A.h; y += GRID) d += 'M0 ' + y + 'H' + A.w;
  return '<path d="' + d + '" stroke="rgba(255,255,255,.09)" stroke-width="1" fill="none" pointer-events="none"/>';
}
function zoneGeom(o, s) {
  const r = Math.max(1, +s.r || 0), rot = +s.rot || 0;
  if (o.shape === 'cone') {
    const a = (clamp(+o.arc || 60, 5, 359) * Math.PI) / 360;
    return { tf: 'rotate(' + r1(rot) + ')', el: '<path d="M0 0L' + r1(r * Math.cos(-a)) + ' ' + r1(r * Math.sin(-a)) + 'A' + r1(r) + ' ' + r1(r) + ' 0 ' + (a > Math.PI / 2 ? 1 : 0) + ' 1 ' + r1(r * Math.cos(a)) + ' ' + r1(r * Math.sin(a)) + 'Z"', lx: r * 0.6, ly: 0 };
  }
  if (o.shape === 'line') { const w = Math.max(2, +s.w || 40); return { tf: 'rotate(' + r1(rot) + ')', el: '<rect x="0" y="' + r1(-w / 2) + '" width="' + r1(r) + '" height="' + r1(w) + '"', lx: r / 2, ly: 0 }; }
  if (o.shape === 'rect') { const w = Math.max(2, +s.w || 100), h = Math.max(2, +s.h || 100); return { tf: 'rotate(' + r1(rot) + ')', el: '<rect x="' + r1(-w / 2) + '" y="' + r1(-h / 2) + '" width="' + r1(w) + '" height="' + r1(h) + '"', lx: 0, ly: 0 }; }
  return { tf: '', el: '<circle r="' + r1(r) + '"', lx: 0, ly: 0 };
}
function objMarkup(X, o, s, a, opt) {
  const op = a * (opt.dim && opt.dim(o) ? 0.16 : 1);
  if (op <= 0.01 || !s) return '';
  const wrap = (inner, tf) => '<g class="rp-o rp-k-' + o.kind + '" data-id="' + esc(o.id) + '" opacity="' + Math.round(op * 100) / 100 + '"' + (tf ? ' transform="' + tf + '"' : '') + '>' + inner + '</g>';
  const at = 'translate(' + r1(s.x) + ' ' + r1(s.y) + ')';
  const label = (t, y) => (opt.thumb || !t ? '' : '<text class="rp-lbl" y="' + y + '">' + esc(t) + '</text>');
  switch (o.kind) {
    case 'player': {
      const e = X.slot.get(o.id); if (!e) return '';
      // Role-coloured disc, group-coloured ring, 3-letter class code (role glyph when the slot is any class), role badge.
      const role = ROLE[e.s.role] || ROLE.dps, k = e.s.class && CLS[e.s.class];
      const badge = k ? '<g transform="translate(18 -18)"><circle r="11" fill="' + role.color + '" stroke="#0b0d10" stroke-width="2.5"/>' + useIcon('rp-r-' + role.shape, 14) + '</g>' : '';
      return wrap('<circle r="24" fill="' + role.color + '" stroke="' + e.g.color + '" stroke-width="5"/>' + (k ? '<text class="rp-code" y="1">' + esc(k.abbr) + '</text>' : useIcon('rp-r-' + role.shape, 26)) + badge, at);
    }
    case 'group': {
      const g = X.group.get(o.id); if (!g) return '';
      return wrap('<circle r="32" fill="' + g.color + '" stroke="#fff" stroke-width="3"/><text class="rp-gtx" y="1">' + esc(g.short) + '</text>' + label(g.name + ' (' + g.slots.length + ')', 48), at);
    }
    case 'boss': { const r = clamp(+o.size || 38, 12, 120); return wrap('<circle r="' + r + '" fill="#7f1d1d" stroke="#fca5a5" stroke-width="4"/>' + useIcon('rp-boss', r * 0.95, '#fecaca') + label(o.label, r + 18), at); }
    case 'add': return wrap('<circle r="22" fill="#3b0764" stroke="#d8b4fe" stroke-width="3"/>' + useIcon('rp-m-skull', 22, '#e9d5ff') + label(o.label, 39), at);
    case 'zone': {
      const c = safeColor(o.color), z = zoneGeom(o, s), op2 = clamp(o.opacity == null ? 0.35 : +o.opacity, 0.05, 1);
      return wrap('<g' + (z.tf ? ' transform="' + z.tf + '"' : '') + '>' + z.el + ' fill="' + c + '" fill-opacity="' + op2 + '" stroke="' + c + '" stroke-width="3"/></g>' +
        (opt.thumb || !o.label ? '' : '<text class="rp-lbl rp-zl" transform="rotate(' + r1(z.tf ? s.rot : 0) + ') translate(' + r1(z.lx) + ' ' + r1(z.ly) + ') rotate(' + r1(z.tf ? -s.rot : 0) + ')" y="5">' + esc(o.label) + '</text>'), at);
    }
    case 'arrow': {
      const pts = (s.points || []).filter((p) => p && isFinite(p[0]) && isFinite(p[1])); if (pts.length < 2) return '';
      const c = safeColor(o.color, '#facc15'), w = clamp(+o.width || 6, 2, 30), [p1, p2] = pts.slice(-2);
      const ang = Math.atan2(p2[1] - p1[1], p2[0] - p1[0]), hl = w * 3.2;
      const tip = (da) => r1(p2[0] - hl * Math.cos(ang + da)) + ',' + r1(p2[1] - hl * Math.sin(ang + da));
      const back = [p2[0] - hl * 0.7 * Math.cos(ang), p2[1] - hl * 0.7 * Math.sin(ang)]; // stop the shaft under the head
      const line = pts.slice(0, -1).concat([back]).map((p) => r1(p[0]) + ',' + r1(p[1])).join(' ');
      return wrap('<polyline points="' + line + '" fill="none" stroke="transparent" stroke-width="' + (w + 16) + '"/>' +
        '<polyline points="' + line + '" fill="none" stroke="' + c + '" stroke-width="' + w + '" stroke-linecap="round" stroke-linejoin="round"' + (o.dash ? ' stroke-dasharray="' + w * 2.5 + ' ' + w * 1.8 + '"' : '') + '/>' +
        '<polygon points="' + r1(p2[0]) + ',' + r1(p2[1]) + ' ' + tip(0.45) + ' ' + tip(-0.45) + '" fill="' + c + '"/>');
    }
    case 'text': {
      const size = clamp(+o.size || 28, 10, 120), lines = String(o.text || 'Text').split('\n');
      return wrap('<text class="rp-txt" font-size="' + size + '" fill="' + safeColor(o.color, '#ffffff') + '">' + lines.map((l, i) => '<tspan x="0" dy="' + (i ? size * 1.15 : -((lines.length - 1) * size * 1.15) / 2) + '">' + esc(l) + '</tspan>').join('') + '</text>', at);
    }
    case 'marker': {
      const c = safeColor(o.color, '#facc15'), ic = MARKERS.includes(o.icon) ? o.icon : 'skull';
      return wrap('<circle r="18" fill="#111" stroke="' + c + '" stroke-width="3"/>' + (/^\d$/.test(ic) ? '<text class="rp-num" fill="' + c + '" y="1">' + ic + '</text>' : useIcon('rp-m-' + ic, 22, c)), at);
    }
  }
  return '';
}
function objectsMarkup(plan, fr, opt) {
  const X = index(plan);
  return plan.objects.filter((o) => fr[o.id]).sort((a, b) => KIND_Z[a.kind] - KIND_Z[b.kind])
    .map((o) => objMarkup(X, o, fr[o.id].s, fr[o.id].a, opt)).join('');
}
function staticSVG(plan, i, cls) {
  const A = plan.arena;
  return '<svg class="' + (cls || 'rp-thumb') + '" viewBox="0 0 ' + A.w + ' ' + A.h + '" xmlns="http://www.w3.org/2000/svg">' + bgMarkup(A, 'rp-c' + ++UIDN) + objectsMarkup(plan, frameAt(plan, i), { thumb: true }) + '</svg>';
}
const dimFor = (plan, hl) => {
  if (!hl) return null;
  const X = index(plan);
  return (o) => {
    if (o.kind === 'group') return hl.type !== 'group' || o.id !== hl.id;
    if (o.kind !== 'player') return false;
    const e = X.slot.get(o.id);
    return !e || (hl.type === 'group' ? e.g.id !== hl.id : e.s.class !== hl.id);
  };
};

// The arena: an <svg> with background, grid, objects and UI layers, plus pan/zoom
// (wheel, middle/space-drag, two-finger pinch). Tools get pointer events through hooks.
function makeStage(host, getPlan, o) {
  host.insertAdjacentHTML('afterbegin', '<svg class="rp-svg" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid meet"><g></g><g></g><g></g><g></g></svg>');
  const S = { pointers: new Map(), mode: null, svg: host.querySelector('svg') };
  [S.bg, S.grid, S.objs, S.ui] = S.svg.children;
  S.setArena = (keepView) => { S.bg.innerHTML = bgMarkup(getPlan().arena, 'rp-clip' + ++UIDN); if (!keepView) S.fit(); };
  S.fit = () => { const A = getPlan().arena, pad = Math.max(A.w, A.h) * 0.03; S.view = { x: -pad, y: -pad, w: A.w + 2 * pad, h: A.h + 2 * pad }; S.apply(); };
  S.apply = () => S.svg.setAttribute('viewBox', [S.view.x, S.view.y, S.view.w, S.view.h].map(r1).join(' '));
  S.ptXY = (x, y) => { const m = S.svg.getScreenCTM(); if (!m) return { x: 0, y: 0 }; const p = new DOMPoint(x, y).matrixTransform(m.inverse()); return { x: p.x, y: p.y }; };
  S.pt = (e) => S.ptXY(e.clientX, e.clientY);
  S.upp = () => { const m = S.svg.getScreenCTM(); return m && m.a ? 1 / m.a : 1; }; // arena units per screen pixel
  S.zoomAt = (pt, f) => {
    const v = S.view, A = getPlan().arena, L = Math.max(A.w, A.h);
    f = clamp(v.w * f, L * 0.08, L * 4) / v.w;
    S.view = { x: pt.x - (pt.x - v.x) * f, y: pt.y - (pt.y - v.y) * f, w: v.w * f, h: v.h * f }; S.apply();
  };
  S.panPx = (dx, dy) => { const u = S.upp(); S.view.x -= dx * u; S.view.y -= dy * u; S.apply(); };
  S.draw = (fr, opt) => { S.objs.innerHTML = objectsMarkup(getPlan(), fr, opt || {}); };
  const sv = S.svg;
  sv.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse' && e.button === 2) return;
    try { sv.setPointerCapture(e.pointerId); } catch {}
    S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.pointers.size === 2) { if (S.mode === 'tool' && o.cancel) o.cancel(); S.mode = 'pinch'; S.pinch = null; return; }
    if (S.pointers.size > 2) return;
    if (e.button === 1 || (o.panKey && o.panKey()) || o.panOnly) { S.mode = 'pan'; S.last = { x: e.clientX, y: e.clientY }; e.preventDefault(); return; }
    S.mode = 'tool'; if (o.down) o.down(e);
  });
  sv.addEventListener('pointermove', (e) => {
    if (!S.pointers.has(e.pointerId)) { if (o.hover) o.hover(e); return; }
    S.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (S.mode === 'pinch' && S.pointers.size >= 2) {
      const [a, b] = [...S.pointers.values()], d = Math.hypot(a.x - b.x, a.y - b.y) || 1, m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      if (S.pinch) { S.zoomAt(S.ptXY(m.x, m.y), S.pinch.d / d); S.panPx(m.x - S.pinch.m.x, m.y - S.pinch.m.y); }
      S.pinch = { d, m };
    } else if (S.mode === 'pan') { S.panPx(e.clientX - S.last.x, e.clientY - S.last.y); S.last = { x: e.clientX, y: e.clientY }; }
    else if (S.mode === 'tool' && o.move) o.move(e);
  });
  const up = (e) => {
    if (!S.pointers.delete(e.pointerId)) return;
    if (S.mode === 'tool' && o.up) o.up(e);
    if (!S.pointers.size || S.mode === 'tool' || S.mode === 'pan') S.mode = S.pointers.size ? 'pinch-end' : null;
  };
  sv.addEventListener('pointerup', up); sv.addEventListener('pointercancel', up);
  sv.addEventListener('wheel', (e) => { e.preventDefault(); S.zoomAt(S.pt(e), Math.pow(1.0015, e.deltaY)); }, { passive: false });
  sv.addEventListener('contextmenu', (e) => e.preventDefault());
  S.setArena();
  return S;
}

// Caption box (step notes over the arena, draggable/collapsible) + ability banner.
function overlayMarkup() {
  return '<div class="rp-banner" id="rp-banner" hidden></div>' +
    '<div class="rp-cap" id="rp-cap" hidden><div class="rp-cap-h" id="rp-cap-h"><span id="rp-cap-t"></span><button type="button" data-act="cap-toggle" title="Collapse">–</button></div><div class="rp-cap-b md" id="rp-cap-b"></div></div>' +
    '<div class="rp-zoom"><button type="button" data-act="zoom-in" title="Zoom in">+</button><button type="button" data-act="zoom-out" title="Zoom out">−</button><button type="button" data-act="fit" title="Fit arena">⤢</button></div>';
}
function drawOverlay(plan, i, show, showBanner) {
  const st = plan.steps[i], cap = $('rp-cap'), ban = $('rp-banner'); if (!cap || !st) return;
  const text = captionOf(plan, st);
  cap.hidden = !show || !String(text || '').trim();
  if (!cap.hidden) {
    cap.style.left = clamp(plan.caption.x, 0, 0.9) * 100 + '%'; cap.style.top = clamp(plan.caption.y, 0, 0.9) * 100 + '%';
    cap.classList.toggle('rp-collapsed', !!plan.caption.collapsed);
    $('rp-cap-t').textContent = i + 1 + '. ' + st.title;
    const html = md(text); if ($('rp-cap-b').dataset.src !== html) { $('rp-cap-b').innerHTML = html; $('rp-cap-b').dataset.src = html; }
  }
  const ab = st.trigger.type === 'ability' && abilityOf(plan, st.trigger.value);
  ban.hidden = !showBanner || !ab;
  if (ab) ban.innerHTML = '<b>' + esc(ab.name) + '</b>' + (ab.desc ? ' — ' + esc(ab.desc) : '');
}
// Drag the caption by its header; positions are fractions of the arena box.
function wireCaption(host, plan, onDone) {
  const h = $('rp-cap-h'); if (!h) return;
  h.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    const cap = $('rp-cap'), r = host.getBoundingClientRect(), c = cap.getBoundingClientRect(), ox = e.clientX - c.left, oy = e.clientY - c.top;
    h.setPointerCapture(e.pointerId);
    const mv = (ev) => {
      plan.caption.x = clamp((ev.clientX - ox - r.left) / r.width, 0, 0.9); plan.caption.y = clamp((ev.clientY - oy - r.top) / r.height, 0, 0.9);
      cap.style.left = plan.caption.x * 100 + '%'; cap.style.top = plan.caption.y * 100 + '%';
    };
    const end = () => { h.removeEventListener('pointermove', mv); h.removeEventListener('pointerup', end); if (onDone) onDone(); };
    h.addEventListener('pointermove', mv); h.addEventListener('pointerup', end);
  });
}
function playbarMarkup(P) {
  return '<div class="rp-play">' +
    '<button type="button" data-act="prev" title="Previous step (←)">⏮</button>' +
    '<button type="button" class="rp-pp" data-act="play" title="Play / pause (Space)">' + (P.playing ? '⏸' : '▶') + '</button>' +
    '<button type="button" data-act="next" title="Next step (→)">⏭</button>' +
    '<input type="range" id="rp-scrub" min="0" max="1" step="0.001" value="0" aria-label="Scrub">' +
    '<select id="rp-speed" title="Speed">' + [0.5, 0.75, 1, 1.5, 2].map((s) => '<option value="' + s + '"' + (s === P.speed ? ' selected' : '') + '>' + s + '×</option>').join('') + '</select>' +
    '<label class="rp-chk" title="Loop"><input type="checkbox" id="rp-loop"' + (P.loop ? ' checked' : '') + '> Loop</label></div>';
}
function syncPlaybar(P, n) {
  const sc = $('rp-scrub'); if (!sc) return;
  sc.max = Math.max(0.001, n - 1); if (document.activeElement !== sc) sc.value = P.p;
  const pp = document.querySelector('.rp-pp'); if (pp) pp.textContent = P.playing ? '⏸' : '▶';
}
function wirePlaybar(P, n, onUser) {
  $('rp-scrub').addEventListener('input', (e) => { P.stop(); P.set(+e.target.value); onUser && onUser(); });
  $('rp-speed').addEventListener('change', (e) => { P.speed = +e.target.value; });
  $('rp-loop').addEventListener('change', (e) => { P.loop = e.target.checked; });
}
function stepCards(plan, cur, editable) {
  return plan.steps.map((s, i) => '<div class="rp-stepc' + (i === cur ? ' on' : '') + '" data-step="' + i + '"' + (editable ? ' draggable="true"' : '') + '>' +
    '<span class="rp-sn">' + (i + 1) + '</span><span class="rp-st">' + esc(s.title) + '</span><span class="rp-chip">' + esc(trigText(plan, s.trigger)) + '</span></div>').join('');
}
function download(plan) {
  const blob = new Blob([JSON.stringify(plan, null, 1)], { type: 'application/json' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = slug(plan.title) + '.mnmraid.json';
  document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function encLinks(enc) {
  if (!enc.zone) return '';
  const atlas = typeof atlasIdOf === 'function' && typeof ATLAS_URL === 'string' && atlasIdOf(enc.zone);
  return '<a href="#/zone/' + encodeURIComponent(enc.zone) + '">' + esc(enc.zone) + '</a>' +
    (MAPZ.some((z) => z.name === enc.zone) ? ' · <a href="#/map/' + encodeURIComponent(enc.zone) + '">map</a>' : '') +
    (atlas ? ' · <a href="' + ATLAS_URL + atlas + '/" target="_blank" rel="noopener">MnM Atlas ↗</a>' : '');
}

// ---- Pages: list / new ----

let ACTIVE = null; // { kind:'edit'|'view', teardown() }
function teardown() { if (ACTIVE) { ACTIVE.teardown(); ACTIVE = null; } }
const content = () => $('content');
const toast = (msg) => { let t = $('rp-toast'); if (!t) { t = document.createElement('div'); t.id = 'rp-toast'; t.className = 'rp-toast'; document.body.appendChild(t); } t.textContent = msg; t.classList.add('on'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('on'), 2600); };
const roleBall = (r, px) => '<i class="rp-ball" style="--rc:' + r.color + ';--gc:transparent;--sz:' + px + 'px">' + roleIcon(r, Math.round(px * 0.55)) + '</i>';
const capText = (e) => { const c = groupCap(e); return c === Infinity ? 'World boss · no group limit' : c === 1 ? '1 group (' + GROUP_SIZE + ' people)' : 'Up to ' + c + ' groups (' + c * GROUP_SIZE + ' people)'; };
// A fight's arena as a small cropped picture (CSS background), so fights are picked by look, not name alone.
function encThumb(e, px) {
  const a = (e.arenas || []).find((x) => IMGS[imgFile(x.image || '')]); if (!a) return '<i class="rp-ethumb rp-ethumb-none" style="--tp:' + px + 'px"></i>';
  const z = IMGS[imgFile(a.image)], c = a.crop && a.crop[2] > 0 ? a.crop : [0, 0, z.width, z.height], k = px / Math.min(c[2], c[3]);
  return '<i class="rp-ethumb" style="--tp:' + px + 'px;background-image:url(\'maps/' + esc(imgFile(a.image)) + '\');background-size:' + r1(z.width * k) + 'px ' + r1(z.height * k) + 'px;background-position:' + r1(-c[0] * k - (c[2] - Math.min(c[2], c[3])) * k / 2) + 'px ' + r1(-c[1] * k - (c[3] - Math.min(c[2], c[3])) * k / 2) + 'px"></i>';
}
const encCard = (e, on, attr) => '<button type="button" class="rp-encc' + (on ? ' on' : '') + '" ' + attr + '>' + encThumb(e, 52) + '<span><b>' + esc(e.name) + '</b><span>' + esc(e.zone) + '</span><span class="rp-capt">' + esc(capText(e)) + '</span></span></button>';
// A fight with a template (encounters.json "template") starts from that plan, not a blank one:
// its groups, steps and notes are the starting point, so the group count and preset don't apply.
async function createPlan(enc, title, n, preset) {
  let plan;
  if (enc.template && /^examples\/[\w.-]+\.json$/.test(enc.template)) {
    try { plan = normalize(await getJSON(BASE + enc.template)); } catch (e) { toast('Couldn’t load the template: ' + e.message); return; }
    Object.assign(plan, { id: 'local-' + uid(), title: title || plan.title, encounter: clone(enc) });
  } else plan = newPlan(enc, title || enc.name + ' strat', clamp(n, 0, Math.min(40, groupCap(enc))), preset);
  if (!store.put(plan)) { toast('Could not save: ' + (saveErr && saveErr.message)); return; }
  location.hash = isPhone() ? '#/raid/' + plan.id : '#/raid/' + plan.id + '/edit';
}

function renderList() {
  const ix = store.index();
  content().innerHTML = '<div class="rp-page">' +
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/raid">raid planner</a> › my plans</div><h1>My plans</h1>' +
    '<p class="sub">Plans are saved <b>in this browser</b> for now. Export a plan to back it up or send the file to someone, who can import it.</p>' +
    '<div class="rp-actions"><a class="rp-btn rp-primary" href="#/raid/new">+ New plan</a>' +
    '<label class="rp-btn">Import .mnmraid.json<input type="file" id="rp-import" accept=".json,application/json" hidden></label>' +
    '<a class="rp-btn" href="#/raid/' + EXAMPLE_ID + '">Open the example</a></div>' +
    (ix.length ? '<table class="rp-list"><thead><tr><th>Plan</th><th>Encounter</th><th>Groups</th><th>Steps</th><th>Updated</th><th></th></tr></thead><tbody>' +
      ix.map((p) => '<tr><td><a href="#/raid/' + esc(p.id) + '">' + esc(p.title) + '</a></td><td>' + esc(p.enc || '') + '</td><td>' + (p.groups || 0) + '</td><td>' + (p.steps || 0) + '</td><td>' + new Date(p.updated).toLocaleString() + '</td>' +
        '<td class="rp-rowact"><a href="#/raid/' + esc(p.id) + '/edit">Edit</a> <button type="button" data-x="export" data-id="' + esc(p.id) + '">Export</button> <button type="button" data-x="dup" data-id="' + esc(p.id) + '">Copy</button> <button type="button" data-x="del" data-id="' + esc(p.id) + '">Delete</button></td></tr>').join('') +
      '</tbody></table>' : '<p class="rp-empty">No plans yet. Start a new one, or open the example and change anything to make it yours.</p>') +
    '</div>';
  $('rp-import').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      if (f.size > 2e6) throw new Error('File is over 2 MB.');
      const plan = normalize(JSON.parse(await f.text())); plan.id = 'local-' + uid();
      if (!store.put(plan)) throw saveErr; toast('Imported as a new plan'); location.hash = '#/raid/' + plan.id;
    } catch (err) { toast('Import failed: ' + err.message); }
  });
  content().querySelector('.rp-page').addEventListener('click', (e) => {
    const b = e.target.closest('[data-x]'); if (!b) return;
    const p = store.get(b.dataset.id); if (!p) return;
    if (b.dataset.x === 'export') download(p);
    if (b.dataset.x === 'dup') { p.id = 'local-' + uid(); p.title += ' (copy)'; store.put(p); renderList(); }
    if (b.dataset.x === 'del' && confirm('Delete "' + p.title + '" from this browser? Export it first if you want to keep it.')) { store.del(p.id); if (localStorage.getItem(LS_LAST) === p.id) localStorage.removeItem(LS_LAST); renderList(); }
  });
}

function renderNew() {
  const zones = [...new Set(MAPZ.map((z) => z.name))].sort();
  const def = ENC.find((x) => x.id === DEF_ENC) || ENC[0];
  let pick = def ? def.id : 'custom', n = def ? def.groups.recommended || 1 : 1, preset = 'standard', touched = false;
  content().innerHTML = '<div class="rp-page rp-new">' +
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/raid">raid planner</a> › new</div><h1>New plan</h1>' +
    '<h3>1. Fight</h3><input type="search" id="rp-encq" placeholder="Search by boss or zone…" autocomplete="off"><div class="rp-enclist" id="rp-enclist"></div>' +
    '<div id="rp-custom" class="rp-custom" hidden>' +
      '<label class="rp-f"><span>Boss / encounter name</span><input id="rp-cname" placeholder="e.g. The Drowned King"></label>' +
      '<label class="rp-f"><span>Zone</span><input id="rp-czone" list="rp-zones" placeholder="Pick a zone (uses its map)"><datalist id="rp-zones">' + zones.map((z) => '<option value="' + esc(z) + '">').join('') + '</datalist></label>' +
      '<div class="rp-seg" id="rp-ctype">' + [['group', 'Group'], ['raid', 'Raid'], ['world', 'World boss']].map(([v, t], i) => '<button type="button" data-ct="' + v + '"' + (i ? '' : ' class="on"') + '>' + t + '</button>').join('') + '</div></div>' +
    '<p class="rp-tpl" id="rp-tpl" hidden></p><div id="rp-gsec"><h3>2. Groups</h3><div class="rp-stepper"><button type="button" data-n="-1" aria-label="Fewer groups">−</button><b id="rp-ngroups"></b><button type="button" data-n="1" aria-label="More groups">+</button><span class="rp-muted" id="rp-ncap"></span></div>' +
    '<h3>3. Fill each group with</h3><div class="rp-presets" id="rp-presets"></div>' +
    '</div><h3>4. Title</h3><input id="rp-ntitle" class="rp-ntitle">' +
    '<p class="rp-warn" id="rp-nwarn"></p><button type="button" class="rp-btn rp-primary" id="rp-create">Create plan</button></div>';
  let ctype = 'group';
  const enc = () => ENC.find((x) => x.id === pick) || { type: ctype, groups: { min: 1, recommended: 1, max: null } };
  const draw = () => {
    const q = $('rp-encq').value.trim().toLowerCase();
    $('rp-enclist').innerHTML = ENC.filter((e) => !q || (e.name + ' ' + e.zone).toLowerCase().includes(q)).map((e) => encCard(e, pick === e.id, 'data-enc="' + esc(e.id) + '"')).join('') +
      '<button type="button" class="rp-encc' + (pick === 'custom' ? ' on' : '') + '" data-enc="custom"><i class="rp-ethumb rp-ethumb-none" style="--tp:52px">+</i><span><b>Custom fight…</b><span>One that isn’t listed yet</span></span></button>';
    $('rp-custom').hidden = pick !== 'custom';
    const e = enc(), cap = Math.min(40, groupCap(e));
    n = clamp(n, 1, cap);
    $('rp-ngroups').textContent = n;
    $('rp-ncap').textContent = capText(e);
    content().querySelector('[data-n="-1"]').disabled = n <= 1; content().querySelector('[data-n="1"]').disabled = n >= cap;
    $('rp-presets').innerHTML = CL.presets.map((p) => '<button type="button" class="rp-preset' + (preset === p.id ? ' on' : '') + '" data-p="' + esc(p.id) + '"><span class="rp-mini">' + p.slots.map((r) => roleBall(ROLE[r] || ROLE.dps, 24)).join('') + '</span><b>' + esc(p.label) + '</b></button>').join('') +
      '<button type="button" class="rp-preset' + (preset === '' ? ' on' : '') + '" data-p=""><span class="rp-mini rp-muted">no slots</span><b>Empty</b></button>';
    $('rp-gsec').hidden = !!e.template; $('rp-tpl').hidden = !e.template;
    $('rp-tpl').innerHTML = e.template ? 'Starts from the <b>' + esc(e.name) + ' template</b>: its groups, kill order and steps are filled in. Change anything once it opens.' : '';
    const g = e.groups; $('rp-nwarn').textContent = g && n < (g.min || 0) ? 'Below the minimum of ' + g.min + ' groups for this fight.' : '';
  };
  const pickEnc = (id) => {
    pick = id; const e = ENC.find((x) => x.id === id);
    if (e && !touched) { $('rp-ntitle').value = e.name + ' strat'; n = e.groups.recommended || 1; }
    draw();
  };
  $('rp-encq').addEventListener('input', draw);
  $('rp-ntitle').addEventListener('input', () => (touched = true));
  content().querySelector('.rp-new').addEventListener('click', (e) => {
    const b = e.target.closest('[data-enc],[data-n],[data-p],[data-ct]'); if (!b) return;
    if (b.dataset.enc) return pickEnc(b.dataset.enc);
    if (b.dataset.n) { n += +b.dataset.n; return draw(); }
    if (b.dataset.ct) { ctype = b.dataset.ct; content().querySelectorAll('[data-ct]').forEach((x) => x.classList.toggle('on', x === b)); return draw(); }
    if (b.dataset.p != null) { preset = b.dataset.p; return draw(); }
  });
  $('rp-create').addEventListener('click', () => {
    let e = ENC.find((x) => x.id === pick);
    if (!e) {
      const name = $('rp-cname').value.trim(); if (!name) return toast('Name the encounter first.');
      e = { id: 'custom-' + slug(name), name, zone: $('rp-czone').value.trim(), type: ctype, custom: true, groups: { min: 1, recommended: 1, max: null }, requires: [], abilities: [], arenas: [], notes: '' };
    }
    createPlan(e, $('rp-ntitle').value.trim(), n, preset);
  });
  pickEnc(pick);
}

// ---- Viewer (all devices; the only mode on phones) ----

function renderViewer(plan, editBlocked) {
  const V = { plan, hl: null };
  if (isPhone()) plan.caption.collapsed = true; // phones show the notes under the arena; the caption would cover it (viewer never saves)
  const enc = plan.encounter;
  const chips = [['', 'Everyone']].concat(plan.roster.groups.map((g) => ['group:' + g.id, g.name]),
    [...new Set(plan.roster.groups.flatMap((g) => g.slots.map((s) => s.class)).filter(Boolean))].map((c) => ['class:' + c, CLS[c] ? CLS[c].label : c]));
  content().innerHTML = '<div class="rp-view" id="rp-viewer">' +
    '<div class="rp-vhead"><div><div class="crumb"><a href="#/">MnMdb</a> › <a href="#/raid">raid planner</a></div><h1>' + esc(plan.title) + '</h1>' +
    '<div class="sub">' + esc(enc.name) + (enc.zone ? ' · ' + encLinks(enc) : '') + ' · ' + plan.roster.groups.length + ' groups · ' + plan.steps.length + ' steps</div></div>' +
    '<div class="rp-actions"><span class="rp-beta">Beta</span><a href="#" class="feedback-link rp-fb">Feedback</a><a class="rp-btn" href="#/raid/plans">My plans</a><a class="rp-btn" href="#/raid/new">+ New plan</a>' + (isPhone() ? '' : '<a class="rp-btn" href="#/raid/' + esc(plan.id) + '/edit">Edit</a>') + '<button type="button" class="rp-btn" data-act="export">Export</button></div></div>' +
    (plan.id === EXAMPLE_ID ? '<p class="rp-note">This is the example plan. ' + (isPhone() ? 'Plans are made on a desktop browser.' : 'Edit it and your first change saves your own copy.') + '</p>' : '') +
    (editBlocked ? '<p class="rp-note">Editing needs a desktop browser. Here is the plan in view mode.</p>' : '') +
    '<div class="rp-vmain"><div class="rp-stagewrap" id="rp-stage">' + overlayMarkup() + '</div>' +
    '<aside class="rp-vside"><div class="rp-hl" id="rp-hl"><span class="rp-muted">Highlight:</span>' + chips.map(([v, t]) => '<button type="button" data-hl="' + esc(v) + '" class="' + (v ? '' : 'on') + '">' + esc(t) + '</button>').join('') + '</div>' +
    '<div class="rp-vnotes md" id="rp-vnotes"></div></aside></div>' +
    '<div id="rp-pbar"></div><div class="rp-strip" id="rp-steps"></div>' +
    '<details class="rp-ov"' + (isPhone() ? '' : ' open') + '><summary>Strategy overview</summary><div class="md">' + (plan.overview.trim() ? md(plan.overview) : '<p class="rp-muted">No overview written yet.</p>') + '</div>' +
    '<h3>Step by step</h3><ol class="rp-walk">' + plan.steps.map((s, i) => '<li data-step="' + i + '">' + staticSVG(plan, i) + '<div><b>' + esc(s.title) + '</b> <span class="rp-chip">' + esc(trigText(plan, s.trigger)) + '</span><div class="md">' + md(captionOf(plan, s)) + '</div></div></li>').join('') + '</ol></details>' +
    '</div>';
  const host = $('rp-stage');
  const P = V.P = makePlayer(() => plan, draw);
  V.stage = makeStage(host, () => plan, { panOnly: true });
  $('rp-pbar').innerHTML = playbarMarkup(P);
  let lastCur = -1;
  function draw() {
    if (!document.body.contains(host)) return P.stop();
    const cur = P.cur();
    V.stage.draw(frameAt(plan, P.p), { dim: dimFor(plan, V.hl) });
    drawOverlay(plan, cur, true, true);
    syncPlaybar(P, plan.steps.length);
    if (cur !== lastCur) {
      lastCur = cur;
      $('rp-steps').innerHTML = stepCards(plan, cur, false);
      const st = plan.steps[cur], ab = st.trigger.type === 'ability' && abilityOf(plan, st.trigger.value);
      $('rp-vnotes').innerHTML = '<h3>' + (cur + 1) + '. ' + esc(st.title) + ' <span class="rp-chip">' + esc(trigText(plan, st.trigger)) + '</span></h3>' +
        (ab ? '<p class="rp-ab"><b>' + esc(ab.name) + '</b>' + (ab.desc ? ': ' + esc(ab.desc) : '') + '</p>' : '') + (md(captionOf(plan, st)) || '<p class="rp-muted">No notes for this step.</p>');
    }
  }
  wirePlaybar(P, plan.steps.length);
  wireCaption(host, plan);
  const root = $('rp-viewer');
  root.addEventListener('click', (e) => {
    const a = e.target.closest('[data-act]'), sc = e.target.closest('[data-step]'), h = e.target.closest('[data-hl]');
    if (a) viewAct(a.dataset.act);
    else if (sc) { P.stop(); P.set(+sc.dataset.step); if (sc.closest('.rp-walk')) host.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
    else if (h) {
      const [type, id] = h.dataset.hl.split(':'); V.hl = id ? { type, id } : null;
      root.querySelectorAll('[data-hl]').forEach((b) => b.classList.toggle('on', b === h)); draw();
    }
  });
  function viewAct(a) {
    if (a === 'play') P.playing ? P.pause() : P.play();
    else if (a === 'prev') { P.stop(); P.set(Math.max(0, Math.ceil(P.p - 1e-6) - 1)); } // mid-move: back to where it came from
    else if (a === 'next') { P.stop(); P.set(Math.min(plan.steps.length - 1, Math.floor(P.p + 1e-6) + 1)); }
    else if (a === 'fit') V.stage.fit();
    else if (a === 'zoom-in' || a === 'zoom-out') { const v = V.stage.view; V.stage.zoomAt({ x: v.x + v.w / 2, y: v.y + v.h / 2 }, a === 'zoom-in' ? 0.8 : 1.25); }
    else if (a === 'cap-toggle') { plan.caption.collapsed = !plan.caption.collapsed; draw(); }
    else if (a === 'export') download(plan);
  }
  V.key = (e) => {
    if (e.target.closest('input,textarea,select')) return;
    if (e.key === ' ') { e.preventDefault(); viewAct('play'); }
    else if (e.key === 'ArrowLeft') viewAct('prev');
    else if (e.key === 'ArrowRight') viewAct('next');
  };
  document.addEventListener('keydown', V.key);
  ACTIVE = { kind: 'view', teardown: () => { P.stop(); document.removeEventListener('keydown', V.key); } };
  draw();
}

// ---- Editor (desktop) ----
// Layout follows raidplan-style tools: palette on the left (drag things onto the arena), step tabs
// and a floating toolbar over the arena, properties on the right with a layers list under it.

// A roster slot as an HTML disc (palette chips, assignments): same look as the arena token.
function ballHTML(s, g, px) {
  const role = ROLE[s.role] || ROLE.dps, k = s.class && CLS[s.class];
  return '<span class="rp-ball" style="--rc:' + role.color + ';--gc:' + g.color + ';--sz:' + px + 'px">' + (k ? esc(k.abbr) : roleIcon(role, Math.round(px * 0.55))) +
    (k ? '<i class="rp-badge">' + roleIcon(role, Math.max(8, Math.round(px * 0.32))) + '</i>' : '') + '</span>';
}
const slotLabel = (s) => (s.class && CLS[s.class] ? CLS[s.class].label : 'Any ' + (ROLE[s.role] || ROLE.dps).label);

function renderEditor(plan) {
  const E = { plan, step: 0, sel: new Set(), tool: 'select', snap: false, ltab: 'roster', rtab: 'props', undo: [], redo: [], drag: null, before: null, pending: null, poly: null, crop: null, space: false, showCap: true, showAssign: false, layersOpen: true, encOpen: false };
  const P0 = () => E.plan, cur = () => E.plan.steps[E.step];
  const tabBtns = (attr, list) => list.map(([k, t]) => '<button type="button" ' + attr + '="' + k + '">' + t + '</button>').join('');
  content().innerHTML = '<div class="rp-ed" id="rp-edit">' +
    '<header class="rp-top"><span class="rp-beta" title="Testing in public: plans stay in this browser, and things may change">Beta</span><a href="#/raid/plans" class="rp-btn" title="All your plans">My plans</a><a href="#/raid/new" class="rp-btn">+ New plan</a>' +
      '<div class="rp-fightw"><button type="button" class="rp-fight" data-act="fights" title="Plan a different fight (starts a new plan)"><span id="rp-encthumb"></span><b id="rp-encname"></b><span>▾</span></button><div class="rp-fights" id="rp-fights" hidden></div></div>' +
      (plan.id === EXAMPLE_ID ? '<span class="rp-exnote" id="rp-exnote" title="Your first change saves it as your own plan; the example stays as it is">Example · edits save a copy</span>' : '') + '<span class="rp-spacer"></span>' +
      '<label class="rp-titlef"><input class="rp-title-in" data-b="plan.title" value="' + esc(plan.title) + '" aria-label="Plan title"></label>' +
      '<span class="rp-muted" id="rp-saved"></span><a href="#" class="feedback-link rp-fb" title="Opens the site’s feedback form">Feedback</a><a class="rp-btn" id="rp-viewlink" href="#/raid/' + esc(plan.id) + '">View</a><button type="button" class="rp-btn rp-primary" data-act="export">Export</button></header>' +
    '<aside class="rp-left"><div class="rp-ptabs">' + tabBtns('data-ltab', [['roster', 'Roster'], ['enc', 'Encounter'], ['marks', 'Markers']]) + '</div><div class="rp-lbody" id="rp-left"></div></aside>' +
    '<main class="rp-mid"><div class="rp-stepbar"><div class="rp-steptabs" id="rp-steps"></div><button type="button" class="rp-stepplus" data-act="step-dup" title="Add a step (copies this one)">+</button>' +
        '<span class="rp-spacer"></span><button type="button" class="rp-icon" data-act="undo" title="Undo (Ctrl+Z)">↶</button><button type="button" class="rp-icon" data-act="redo" title="Redo (Ctrl+Shift+Z)">↷</button></div>' +
      '<div class="rp-toolrow"><span class="rp-spacer"></span><div class="rp-toolbar" id="rp-tools">' + TOOLS.map(([id, g, t]) => '<button type="button" data-tool="' + id + '" title="' + esc(t) + '" aria-label="' + esc(t) + '">' + g + '</button>').join('') + '</div>' +
        '<span class="rp-spacer rp-ovbtns"><button type="button" data-act="assign">Assignments</button><button type="button" data-act="notes" title="Show the step notes over the arena">Notes</button></span></div>' +
      '<div class="rp-stagewrap" id="rp-stage">' + overlayMarkup() + '<div class="rp-assign" id="rp-assign" hidden></div><div class="rp-hint" id="rp-hint" hidden></div></div>' +
      '<div id="rp-pbar"></div></main>' +
    '<aside class="rp-right"><div class="rp-ptabs">' + tabBtns('data-rtab', [['props', 'Properties'], ['bg', 'Background'], ['ov', 'Overview']]) + '</div><div class="rp-panel" id="rp-panel"></div><div class="rp-layers" id="rp-layers"></div></aside></div>';
  const root = $('rp-edit'), host = $('rp-stage');
  const P = E.P = makePlayer(P0, () => { if (!document.body.contains(host)) return P.stop(); drawArena(); syncPlaybar(P, P0().steps.length); if (!P.playing && P.cur() !== E.step && Number.isInteger(P.p)) { E.step = P.p; drawSteps(); drawPanel(); drawLeft(); drawLayers(); } });
  $('rp-pbar').innerHTML = playbarMarkup(P);
  wirePlaybar(P, 0, () => { E.step = P.cur(); drawSteps(); drawLeft(); drawLayers(); if (!E.sel.size) drawPanel(); });
  const S = E.stage = makeStage(host, P0, { down, move, up, cancel: () => { E.drag = null; }, panKey: () => E.space });
  wireCaption(host, plan, () => mutate(() => {}, true));

  // -- history & saving --
  const snap = () => JSON.stringify(E.plan);
  let saveT = 0;
  const saveSoon = () => { $('rp-saved').textContent = 'Saving…'; clearTimeout(saveT); saveT = setTimeout(saveNow, 300); };
  // The example becomes your own plan on its first save; the shipped file is never touched.
  function forkExample() {
    if (E.plan.id !== EXAMPLE_ID) return;
    E.plan.id = 'local-' + uid();
    history.replaceState(null, '', '#/raid/' + E.plan.id + '/edit'); // no hashchange, so the editor (and its undo) stays
    localStorage.setItem(LS_LAST, E.plan.id);
    $('rp-viewlink').href = '#/raid/' + E.plan.id; if ($('rp-exnote')) $('rp-exnote').remove();
    toast('Saved as your own plan. The example is unchanged.');
  }
  const saveNow = () => { clearTimeout(saveT); saveT = 0; forkExample(); $('rp-saved').textContent = store.put(E.plan) ? 'Saved in this browser' : '⚠ Not saved: ' + (saveErr && saveErr.name === 'QuotaExceededError' ? 'browser storage is full. Export the plan.' : saveErr && saveErr.message); };
  function commit(before) { if (before != null && before !== snap()) { E.undo.push(before); if (E.undo.length > UNDO_MAX) E.undo.shift(); E.redo = []; } saveSoon(); }
  function mutate(fn, quiet) { const b = snap(); fn(); commit(b); if (!quiet) refresh(); }
  function restore(json) {
    const id = E.plan.id; E.plan = normalize(JSON.parse(json)); E.plan.id = id; // undo past the fork keeps the copy's id
    E.step = clamp(E.step, 0, E.plan.steps.length - 1); P.p = E.step;
    const ids = new Set(E.plan.objects.map((o) => o.id));
    E.sel.forEach((id) => { if (!ids.has(id)) E.sel.delete(id); });
    S.setArena(true); refresh(); saveSoon();
  }
  const undo = () => { if (!E.undo.length) return toast('Nothing to undo'); E.redo.push(snap()); restore(E.undo.pop()); };
  const redo = () => { if (!E.redo.length) return; E.undo.push(snap()); restore(E.redo.pop()); };

  // -- geometry helpers --
  const sn = (v) => (E.snap ? Math.round(v / GRID) * GRID : r1(v));
  const ptS = (e) => { const p = S.pt(e); return { x: sn(p.x), y: sn(p.y) }; };
  const objOf = (id) => E.plan.objects.find((o) => o.id === id);
  const toolShape = (t) => (TOOLS.find((x) => x[0] === t) || [])[4];
  function zoneDefaults(shape) { return shape === 'cone' ? { r: 220, rot: -90 } : shape === 'line' ? { r: 320, w: 50, rot: 0 } : shape === 'rect' ? { w: 220, h: 140, rot: 0 } : { r: 90 }; }
  function createAt(kind, pt, opt) {
    opt = opt || {};
    const pl = E.plan, st = cur().state;
    const prefix = { boss: 'b', add: 'a', zone: 'z', text: 't', marker: 'm', arrow: 'r' }[kind]; if (!prefix) return null;
    const id = nextId(pl, prefix), o = { id, kind };
    if (kind === 'boss') o.label = pl.encounter.name;
    if (kind === 'add') o.label = 'Add';
    const shape = ZONE_SHAPES.some((z) => z[0] === opt.shape) ? opt.shape : 'circle';
    if (kind === 'zone') Object.assign(o, { shape, color: '#ef4444', opacity: 0.35, label: opt.label || '' }, shape === 'cone' ? { arc: 60 } : {});
    if (kind === 'text') Object.assign(o, { text: 'Text', size: 28, color: '#ffffff' });
    if (kind === 'marker') Object.assign(o, { icon: MARKERS.includes(opt.icon) ? opt.icon : 'skull', color: '#facc15' });
    if (kind === 'arrow') Object.assign(o, { color: '#facc15', width: 6 });
    pl.objects.push(o);
    st[id] = kind === 'arrow' ? { points: [[pt.x, pt.y], [pt.x, pt.y]] } : kind === 'zone' ? Object.assign({ x: pt.x, y: pt.y }, zoneDefaults(shape)) : { x: pt.x, y: pt.y };
    return id;
  }
  // Roster entries with no position in this step. A group shown as one token hides its players.
  function unplaced() {
    const st = cur().state, out = [];
    E.plan.roster.groups.forEach((g) => { if (!st[g.id]) g.slots.forEach((s) => { if (!st[s.id]) out.push({ id: s.id, g, s }); }); });
    return out;
  }
  // Palette ids: a slot/group/NPC id moves that thing here; 'new:<kind>', 'mk:<icon>' and 'ab:<index>' create one.
  function place(id, pt) {
    const st = cur().state, X = index(E.plan);
    if (id.startsWith('new:')) return createAt(id.slice(4), pt);
    if (id.startsWith('mk:')) return createAt('marker', pt, { icon: id.slice(3) });
    if (id.startsWith('ab:')) { const a = E.plan.encounter.abilities[+id.slice(3)]; return a ? createAt('zone', pt, { shape: a.shape, label: a.name }) : null; }
    if (!objOf(id)) return null;
    const e = X.slot.get(id), g = X.group.get(id);
    if (e && st[e.g.id]) delete st[e.g.id]; // placing a player expands the group token
    if (g) g.slots.forEach((s) => delete st[s.id]); // the group token stands in for its players
    st[id] = { x: pt.x, y: pt.y };
    return id;
  }
  const isNew = (id) => /^(new|mk|ab):/.test(id);
  function placeAll() {
    const A = E.plan.arena, st = cur().state;
    E.plan.roster.groups.forEach((g, gi) => {
      if (st[g.id]) return;
      const todo = g.slots.filter((s) => !st[s.id]);
      const y = A.h * 0.88 - gi * 76, x0 = A.w / 2 - ((todo.length - 1) * 76) / 2;
      todo.forEach((s, i) => { st[s.id] = { x: sn(x0 + i * 76), y: sn(Math.max(40, y)) }; });
    });
  }
  // Large raids: a group as one token. Collapsing puts it at its players' centre; expanding fans them out round it.
  function setGroupMode(stepI, g, asGroup) {
    const st = E.plan.steps[stepI].state;
    if (asGroup) {
      const ps = g.slots.map((s) => st[s.id]).filter(Boolean);
      if (!ps.length && !st[g.id]) return;
      if (ps.length) st[g.id] = { x: r1(ps.reduce((a, p) => a + p.x, 0) / ps.length), y: r1(ps.reduce((a, p) => a + p.y, 0) / ps.length) };
      g.slots.forEach((s) => delete st[s.id]);
    } else {
      const c = st[g.id]; if (!c) return;
      delete st[g.id];
      g.slots.forEach((s, i) => { const a = (i / Math.max(1, g.slots.length)) * Math.PI * 2; st[s.id] = { x: r1(c.x + 44 * Math.cos(a)), y: r1(c.y + 44 * Math.sin(a)) }; });
    }
  }
  function delSel(allSteps) {
    E.sel.forEach((id) => {
      const o = objOf(id); if (!o) return;
      if (allSteps && o.kind !== 'player' && o.kind !== 'group') return removeObj(E.plan, id);
      if (allSteps) E.plan.steps.forEach((s) => delete s.state[id]); else delete cur().state[id];
      if (o.kind !== 'player' && o.kind !== 'group' && !E.plan.steps.some((s) => s.state[id])) removeObj(E.plan, id); // orphan
    });
    E.sel.clear();
  }
  function dupSel() {
    const st = cur().state, fresh = new Set();
    E.sel.forEach((id) => {
      const o = objOf(id); if (!o || !st[id] || o.kind === 'player' || o.kind === 'group') return;
      const n = clone(o); n.id = nextId(E.plan, id.replace(/\d+$/, '')); E.plan.objects.push(n);
      const s = clone(st[id]); if (s.points) s.points = s.points.map((p) => [p[0] + 25, p[1] + 25]); else { s.x += 25; s.y += 25; }
      st[n.id] = s; fresh.add(n.id);
    });
    if (fresh.size) E.sel = fresh;
  }
  function nudge(dx, dy) {
    const st = cur().state;
    E.sel.forEach((id) => { const s = st[id]; if (!s) return; if (s.points) s.points = s.points.map((p) => [p[0] + dx, p[1] + dy]); else { s.x += dx; s.y += dy; } });
  }

  // -- pointer tools --
  function down(e) {
    if (P.playing) P.pause();
    const pt = ptS(e), raw = S.pt(e), t = e.target, h = t.closest('[data-h]'), oEl = t.closest('.rp-o');
    if (E.crop) { E.drag = { kind: 'crop', a: raw }; E.crop.rect = [raw.x, raw.y, 0, 0]; return drawCrop(); }
    if (E.poly) { E.poly.push([pt.x, pt.y]); return drawUI(); }
    if (E.pending) { const id = E.pending; E.pending = null; mutate(() => { const n = place(id, pt); E.sel = new Set(n ? [n] : []); E.rtab = 'props'; }); return; }
    if (h) { E.drag = { kind: 'handle', id: h.dataset.id, h: h.dataset.h, i: +h.dataset.i || 0, before: snap() }; return; }
    if (E.tool === 'select') {
      if (oEl) {
        const id = oEl.dataset.id;
        if (e.shiftKey) { E.sel.has(id) ? E.sel.delete(id) : E.sel.add(id); }
        else if (!E.sel.has(id)) E.sel = new Set([id]);
        const st = cur().state, orig = {};
        E.sel.forEach((k) => { if (st[k]) orig[k] = clone(st[k]); });
        E.drag = { kind: 'move', start: raw, orig, before: snap() };
      } else {
        if (!e.shiftKey) E.sel.clear();
        E.drag = { kind: 'box', a: raw, b: raw };
      }
      E.rtab = 'props'; drawTabs(); drawPanel(); drawLeft(); drawLayers();
      return drawArena();
    }
    const before = snap(), shape = toolShape(E.tool), id = shape ? createAt('zone', pt, { shape }) : createAt(E.tool, pt);
    E.sel = new Set([id]); E.rtab = 'props';
    if (E.tool === 'arrow') { E.drag = { kind: 'handle', id, h: 'pt', i: 1, before, created: true }; drawArena(); return; }
    commit(before);
    if (!e.shiftKey) setTool('select');
    refresh();
  }
  function move(e) {
    const d = E.drag; if (!d) return;
    const raw = S.pt(e), pt = ptS(e), st = cur().state;
    if (d.kind === 'crop') { E.crop.rect = [Math.min(d.a.x, raw.x), Math.min(d.a.y, raw.y), Math.abs(raw.x - d.a.x), Math.abs(raw.y - d.a.y)]; return drawCrop(); }
    if (d.kind === 'box') { d.b = raw; return drawUI(); }
    if (d.kind === 'move') {
      const dx = raw.x - d.start.x, dy = raw.y - d.start.y;
      for (const id in d.orig) {
        const o = d.orig[id];
        if (o.points) { const p0 = o.points[0], sx = sn(p0[0] + dx) - p0[0], sy = sn(p0[1] + dy) - p0[1]; st[id].points = o.points.map((p) => [r1(p[0] + sx), r1(p[1] + sy)]); }
        else { st[id].x = sn(o.x + dx); st[id].y = sn(o.y + dy); }
      }
      return drawArena();
    }
    if (d.kind === 'handle') {
      const s = st[d.id], o = objOf(d.id); if (!s || !o) return;
      const dx = raw.x - s.x, dy = raw.y - s.y;
      if (d.h === 'pt') s.points[d.i] = [pt.x, pt.y];
      else if (d.h === 'r') s.r = Math.max(5, r1(Math.hypot(dx, dy)));
      else if (d.h === 'tip') { s.r = Math.max(5, r1(Math.hypot(dx, dy))); s.rot = r1((Math.atan2(dy, dx) * 180) / Math.PI); }
      else if (d.h === 'rot') s.rot = r1((Math.atan2(dy, dx) * 180) / Math.PI + 90);
      else if (d.h === 'corner') { const a = (-(+s.rot || 0) * Math.PI) / 180, lx = dx * Math.cos(a) - dy * Math.sin(a), ly = dx * Math.sin(a) + dy * Math.cos(a); s.w = Math.max(10, r1(Math.abs(lx) * 2)); s.h = Math.max(10, r1(Math.abs(ly) * 2)); }
      return drawArena();
    }
  }
  function up() {
    const d = E.drag; E.drag = null; if (!d) return;
    if (d.kind === 'crop') return drawCrop();
    if (d.kind === 'box') {
      const x0 = Math.min(d.a.x, d.b.x), x1 = Math.max(d.a.x, d.b.x), y0 = Math.min(d.a.y, d.b.y), y1 = Math.max(d.a.y, d.b.y);
      if (x1 - x0 > 4 || y1 - y0 > 4) {
        const st = cur().state, inBox = (p) => p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
        for (const id in st) { const s = st[id]; if (s.points ? s.points.some(inBox) : inBox([s.x, s.y])) E.sel.add(id); }
      }
      return refresh();
    }
    if (d.kind === 'handle' && d.created) { const s = cur().state[d.id], p = s.points; if (Math.hypot(p[1][0] - p[0][0], p[1][1] - p[0][1]) < 8) { p[1] = [p[0][0] + 120, p[0][1]]; } setTool('select'); }
    commit(d.before); refresh();
  }

  // -- drawing: arena --
  function selRing(s, o) {
    if (s.points) return '<polyline points="' + s.points.map((p) => r1(p[0]) + ',' + r1(p[1])).join(' ') + '" class="rp-selr" fill="none"/>';
    const r = o.kind === 'zone' ? (o.shape === 'circle' ? (+s.r || 0) + 6 : 0) : o.kind === 'boss' ? (+o.size || 38) + 8 : o.kind === 'group' ? 40 : o.kind === 'text' ? 0 : 32;
    return '<circle cx="' + r1(s.x) + '" cy="' + r1(s.y) + '" r="' + r1(r || 6) + '" class="rp-selr" fill="none"/>';
  }
  function handles(id, o, s, hr) {
    const H = (x, y, h, i) => '<circle class="rp-h" data-id="' + esc(id) + '" data-h="' + h + '"' + (i != null ? ' data-i="' + i + '"' : '') + ' cx="' + r1(x) + '" cy="' + r1(y) + '" r="' + r1(hr) + '"/>';
    if (s.points) return s.points.map((p, i) => H(p[0], p[1], 'pt', i)).join('');
    if (o.kind !== 'zone') return '';
    const rot = ((+s.rot || 0) * Math.PI) / 180, c = Math.cos(rot), sn2 = Math.sin(rot);
    if (o.shape === 'circle') return H(s.x + (+s.r || 0), s.y, 'r');
    if (o.shape === 'cone' || o.shape === 'line') return H(s.x + (+s.r || 0) * c, s.y + (+s.r || 0) * sn2, 'tip');
    const w = (+s.w || 0) / 2, h = (+s.h || 0) / 2;
    return H(s.x + w * c - h * sn2, s.y + w * sn2 + h * c, 'corner') + H(s.x + (h + 30) * sn2, s.y - (h + 30) * c, 'rot');
  }
  function drawUI() {
    const hr = 7 * S.upp(); let ui = '';
    if (E.poly) {
      ui += '<polyline points="' + E.poly.map((p) => p.join(',')).join(' ') + '" class="rp-draft"/>' + E.poly.map((p) => '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="' + r1(hr) + '" class="rp-draftp"/>').join('');
    } else if (!P.playing) {
      const st = cur().state;
      E.sel.forEach((id) => { const s = st[id], o = objOf(id); if (s && o) ui += selRing(s, o); });
      if (E.sel.size === 1) { const id = [...E.sel][0], s = st[id], o = objOf(id); if (s && o) ui += handles(id, o, s, hr); }
      if (E.drag && E.drag.kind === 'box') { const a = E.drag.a, b = E.drag.b; ui += '<rect class="rp-box" x="' + r1(Math.min(a.x, b.x)) + '" y="' + r1(Math.min(a.y, b.y)) + '" width="' + r1(Math.abs(b.x - a.x)) + '" height="' + r1(Math.abs(b.y - a.y)) + '"/>'; }
    }
    S.ui.innerHTML = ui;
  }
  function drawArena() {
    if (E.crop) return drawCrop();
    const playing = P.playing || P.p !== E.step;
    S.draw(frameAt(E.plan, playing ? P.p : E.step), {});
    S.grid.innerHTML = E.snap ? gridMarkup(E.plan.arena) : '';
    drawUI();
    const i = playing ? P.cur() : E.step;
    drawOverlay(E.plan, i, P.playing || E.showCap, P.playing);
  }
  // Crop mode: the whole map in image pixels; drag a rectangle round the room.
  function drawCrop() {
    const A = E.plan.arena, c = E.crop;
    S.svg.setAttribute('viewBox', '0 0 ' + A.imgW + ' ' + A.imgH);
    S.bg.innerHTML = '<image href="' + esc(A.src) + '" width="' + A.imgW + '" height="' + A.imgH + '"/>';
    S.objs.innerHTML = ''; S.grid.innerHTML = '';
    const r = c.rect;
    S.ui.innerHTML = r ? '<path fill="rgba(0,0,0,.55)" fill-rule="evenodd" d="M0 0H' + A.imgW + 'V' + A.imgH + 'H0Z M' + r1(r[0]) + ' ' + r1(r[1]) + 'h' + r1(r[2]) + 'v' + r1(r[3]) + 'h' + r1(-r[2]) + 'Z"/><rect class="rp-box" x="' + r1(r[0]) + '" y="' + r1(r[1]) + '" width="' + r1(r[2]) + '" height="' + r1(r[3]) + '"/>' : '';
  }
  function pendingName(id) {
    if (id.startsWith('new:')) return { boss: 'a new boss', add: 'a new add', text: 'a text label' }[id.slice(4)] || 'it';
    if (id.startsWith('mk:')) return 'the marker';
    if (id.startsWith('ab:')) { const a = E.plan.encounter.abilities[+id.slice(3)]; return a ? esc(a.name) : 'it'; }
    const X = index(E.plan), e = X.slot.get(id), g = X.group.get(id), o = objOf(id);
    return esc(e ? slotLabel(e.s) + ' (' + e.g.short + ')' : g ? g.name : (o && o.label) || 'it');
  }
  function drawTools() {
    root.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('on', b.dataset.tool === E.tool));
    const hint = $('rp-hint');
    hint.innerHTML = E.poly ? 'Click to add corners · <b>Enter</b> or <button type="button" data-act="poly-done">Finish</button> · Esc cancels'
      : E.crop ? 'Drag a rectangle round the room · <button type="button" data-act="crop-done">Apply</button> <button type="button" data-act="crop-cancel">Cancel</button>'
      : E.pending ? 'Click the arena to place ' + pendingName(E.pending) + ' · Esc cancels'
      : E.tool === 'arrow' ? 'Drag from where the arrow starts to where it ends'
      : E.tool !== 'select' ? 'Click the arena to place it · hold Shift to keep the tool' : '';
    hint.hidden = !hint.innerHTML;
    host.classList.toggle('rp-placing', E.tool !== 'select' || !!E.pending || !!E.poly);
  }
  function setTool(t) { E.tool = t; E.pending = null; drawTools(); }

  // -- drawing: step tabs, palette, panels, layers, assignments --
  function drawSteps() {
    $('rp-steps').innerHTML = E.plan.steps.map((s, i) => '<button type="button" class="rp-stab' + (i === E.step ? ' on' : '') + '" data-step="' + i + '" draggable="true" title="' + esc(trigText(E.plan, s.trigger)) + ' · drag to reorder"><b>' + (i + 1) + '</b> ' + esc(s.title) + '</button>').join('');
  }
  function drawTabs() {
    root.querySelectorAll('[data-ltab]').forEach((b) => b.classList.toggle('on', b.dataset.ltab === E.ltab));
    root.querySelectorAll('[data-rtab]').forEach((b) => b.classList.toggle('on', b.dataset.rtab === E.rtab));
    root.querySelector('[data-act="notes"]').classList.toggle('on', E.showCap);
    root.querySelector('[data-act="assign"]').classList.toggle('on', E.showAssign);
  }
  const fld = (label, inner, cls) => '<label class="rp-f' + (cls ? ' ' + cls : '') + '"><span>' + label + '</span>' + inner + '</label>';
  const inp = (b, val, extra) => '<input data-b="' + b + '" value="' + esc(val == null ? '' : val) + '" ' + (extra || '') + '>';
  const num = (b, val, extra) => inp(b, val == null ? '' : r1(val), 'type="number" ' + (extra || ''));
  const sel = (b, opts, val, extra) => '<select data-b="' + b + '" ' + (extra || '') + '>' + opts.map(([v, t]) => '<option value="' + esc(v) + '"' + (String(v) === String(val == null ? '' : val) ? ' selected' : '') + '>' + esc(t) + '</option>').join('') + '</select>';
  const ta = (b, val, extra) => '<textarea data-b="' + b + '" ' + (extra || '') + '>' + esc(val) + '</textarea>';
  // Icon pickers instead of dropdowns: roles as their discs; classes as code discs, the ones that
  // can play the slot's role first (picking another switches the role to fit).
  const rolePicker = (s, id) => '<h5>Role</h5><div class="rp-pick">' + CL.roles.map((r) => '<button type="button" class="rp-pk' + (r.id === s.role ? ' on' : '') + '" data-set="role" data-v="' + r.id + '" data-id="' + esc(id) + '" title="' + esc(r.label) + '">' + roleBall(r, 32) + '<span>' + esc(r.label) + '</span></button>').join('') + '</div>';
  function classPicker(s, id) {
    const fits = CL.classes.filter((k) => k.roles.includes(s.role)), rest = CL.classes.filter((k) => !k.roles.includes(s.role));
    const btn = (k, ok) => { const r = ROLE[ok ? s.role : k.roles[0]]; return '<button type="button" class="rp-pk' + (k.id === s.class ? ' on' : '') + (ok ? '' : ' off') + '" data-set="class" data-v="' + k.id + '" data-id="' + esc(id) + '" title="' + esc(k.label + ' · ' + k.roles.map((x) => ROLE[x].label).join(' or ')) + '"><i class="rp-ball" style="--rc:' + r.color + ';--gc:transparent;--sz:32px">' + esc(k.abbr) + '</i><span>' + esc(k.label) + '</span></button>'; };
    return '<h5>Class</h5><div class="rp-pick">' + '<button type="button" class="rp-pk' + (s.class ? '' : ' on') + '" data-set="class" data-v="" data-id="' + esc(id) + '" title="Any class that can play the role">' + roleBall(ROLE[s.role] || ROLE.dps, 32) + '<span>Any</span></button>' +
      fits.map((k) => btn(k, true)).join('') + '</div>' + (rest.length ? '<details class="rp-more"><summary>Other classes (switches the role)</summary><div class="rp-pick">' + rest.map((k) => btn(k, false)).join('') + '</div></details>' : '');
  }
  const chipCls = (id, placed) => (placed ? ' placed' : '') + (E.sel.has(id) ? ' on' : '') + (E.pending === id ? ' armed' : '');

  function leftRoster() {
    const pl = E.plan, eg = pl.encounter.groups, n = pl.roster.groups.length, st = cur().state, cap = groupCap(pl.encounter);
    const warn = n < (eg.min || 0) ? 'Below the minimum of ' + eg.min + ' groups for this fight.' : n > cap ? 'Over the limit: this fight allows ' + capText(pl.encounter).toLowerCase() + '.' : '';
    const reqs = pl.encounter.requires.map((r) => {
      const have = pl.roster.groups.reduce((a, g) => a + g.slots.filter((s) => (r.class ? s.class === r.class : s.role === r.role)).length, 0), need = +r.count || 1;
      const what = r.class ? (CLS[r.class] ? CLS[r.class].label : r.class) : ROLE[r.role] ? ROLE[r.role].label : r.role;
      return '<li class="' + (have >= need ? 'ok' : 'bad') + '">' + (have >= need ? '✓' : '✗') + ' Needs ' + need + ' ' + esc(what) + (have >= need ? '' : ' (have ' + have + ')') + (r.why ? ' <span class="rp-muted">· ' + esc(r.why) + '</span>' : '') + '</li>';
    }).join('');
    const left = unplaced().length;
    return '<p class="rp-muted rp-tip">Drag onto the arena, or click then click the arena. Click a group’s name to edit it. ' + esc(capText(pl.encounter)) + '.</p>' +
      (warn ? '<p class="rp-warn">' + warn + '</p>' : '') + (reqs ? '<ul class="rp-reqs">' + reqs + '</ul>' : '') +
      pl.roster.groups.map((g) => {
        const asTok = !!st[g.id], placedN = g.slots.filter((s) => st[s.id]).length;
        return '<section class="rp-lgrp" style="--gc:' + g.color + '"><div class="rp-lgh">' +
          '<button type="button" class="rp-gball' + chipCls(g.id, asTok) + '" data-tray="' + esc(g.id) + '" title="Drag to show ' + esc(g.name) + ' as one token">' + esc(g.short) + '</button>' +
          '<button type="button" class="rp-lgname" data-pick="' + esc(g.id) + '" title="Edit this group">' + esc(g.name) + '</button>' +
          '<span class="rp-muted">' + (asTok ? 'one token' : placedN + '/' + g.slots.length + ' placed') + '</span></div>' +
          '<div class="rp-chips">' + g.slots.map((s) => '<button type="button" class="rp-chip3' + chipCls(s.id, asTok || st[s.id]) + '" data-tray="' + esc(s.id) + '" title="' + esc(slotLabel(s)) + '">' + ballHTML(s, g, 30) + '<span>' + esc(s.class && CLS[s.class] ? CLS[s.class].label : (ROLE[s.role] || ROLE.dps).label) + '</span></button>').join('') +
          (g.slots.length < GROUP_SIZE ? '<button type="button" class="rp-chip3 rp-chipadd" data-act="slot-add" data-g="' + esc(g.id) + '" title="Add a slot to ' + esc(g.name) + '">+</button>' : '') + '</div></section>';
      }).join('') +
      '<div class="rp-btns"><button type="button" data-act="group-add"' + (n >= cap ? ' disabled title="This fight allows ' + esc(capText(pl.encounter).toLowerCase()) + '"' : '') + '>+ Add group</button>' + (left ? '<button type="button" data-act="place-all">Place the ' + left + ' not placed</button>' : '') + '</div>' +
      '<h5>Roles</h5><div class="rp-legend">' + CL.roles.map((r) => '<span title="' + esc(r.label) + '"><i class="rp-ball" style="--rc:' + r.color + ';--gc:transparent;--sz:28px">' + roleIcon(r, 16) + '</i>' + esc(r.label) + '</span>').join('') + '</div>';
  }
  function leftEnc() {
    const pl = E.plan, e = pl.encounter, st = cur().state, npcs = pl.objects.filter((o) => o.kind === 'boss' || o.kind === 'add');
    const abShape = (a) => (ZONE_SHAPES.find((z) => z[0] === a.shape) || ZONE_SHAPES[0])[1].toLowerCase();
    return '<h5>NPCs</h5><div class="rp-npcs">' + npcs.map((o) => '<button type="button" class="rp-npc' + chipCls(o.id, st[o.id]) + '" data-tray="' + esc(o.id) + '"><i class="rp-nb rp-nb-' + o.kind + '">' + (o.kind === 'boss' ? 'BOSS' : 'ADD') + '</i>' + esc(o.label || (o.kind === 'boss' ? 'Boss' : 'Add')) + '</button>').join('') +
        '<button type="button" class="rp-npc' + chipCls('new:boss') + '" data-tray="new:boss">+ Boss</button><button type="button" class="rp-npc' + chipCls('new:add') + '" data-tray="new:add">+ Add</button></div>' +
      '<h5>Abilities <span class="rp-muted">· drop one to draw its area</span></h5>' +
      (e.abilities.length ? e.abilities.map((a, i) => '<button type="button" class="rp-abc rp-ab-' + (a.shape || 'circle') + chipCls('ab:' + i) + '" data-tray="ab:' + i + '"><span><b>' + esc(a.name || 'Unnamed') + '</b><em>' + esc(a.cooldown || '') + '</em></span>' + (a.desc ? '<small>' + esc(a.desc) + '</small>' : '') + '<small class="rp-muted">' + abShape(a) + '</small></button>').join('')
        : '<p class="rp-muted">No abilities yet. Add them under “Edit encounter”.</p>') +
      '<details class="rp-encedit"' + (E.encOpen ? ' open' : '') + '><summary>Edit encounter</summary>' + encForm() + '</details>';
  }
  function leftMarks() {
    return '<h5>Markers</h5><div class="rp-marks">' + MARKERS.map((k) => '<button type="button" class="rp-mk' + chipCls('mk:' + k) + '" data-tray="mk:' + k + '" title="Marker ' + k + '">' + (MARKER_GLYPH[k] || k) + '</button>').join('') + '</div>' +
      '<h5>Text</h5><button type="button" class="rp-npc' + chipCls('new:text') + '" data-tray="new:text"><i class="rp-nb">T</i>Text label</button>' +
      '<p class="rp-muted">Arrows and AoE zones are in the toolbar above the arena. Markers and text belong to the step you place them in; copy a step to keep them.</p>';
  }
  function drawLeft() {
    const el = $('rp-left'), top = el.scrollTop;
    el.innerHTML = { roster: leftRoster, enc: leftEnc, marks: leftMarks }[E.ltab]();
    el.scrollTop = top;
  }
  function encForm() {
    const e = E.plan.encounter;
    const reqOpts = CL.roles.map((r) => ['role:' + r.id, 'Role: ' + r.label]).concat(CL.classes.map((k) => ['class:' + k.id, k.label]));
    return '<p class="rp-muted">This plan keeps its own copy of the encounter, so edits here only change this plan.</p>' +
      fld('Name', inp('enc.name', e.name)) + fld('Zone', inp('enc.zone', e.zone)) +
      fld('Type', sel('enc.type', [['group', 'Group'], ['raid', 'Raid'], ['world', 'World boss']], e.type)) + '<div class="rp-row">' + fld('Min groups', num('enc.min', e.groups.min, 'min="0"')) + fld('Rec.', num('enc.rec', e.groups.recommended, 'min="0"')) + fld('Max', inp('enc.max', e.groups.max == null ? '' : e.groups.max, 'type="number" min="0" placeholder="∞"')) + '</div>' +
      '<h5>Abilities</h5>' + e.abilities.map((a, i) => '<div class="rp-abrow"><div class="rp-row">' + fld('Name', inp('ab.name', a.name, 'data-i="' + i + '"')) + fld('Cooldown', inp('ab.cd', a.cooldown, 'data-i="' + i + '" placeholder="~45s"'), 'rp-narrow') + '<button type="button" data-act="ab-del" data-i="' + i + '" title="Remove">×</button></div>' +
        '<div class="rp-row">' + fld('Area', sel('ab.shape', ZONE_SHAPES, a.shape || 'circle', 'data-i="' + i + '"'), 'rp-narrow2') + fld('What it does / what to do', inp('ab.desc', a.desc, 'data-i="' + i + '"')) + '</div></div>').join('') +
      '<div class="rp-btns"><button type="button" data-act="ab-add">+ Ability</button></div>' +
      '<h5>Requirements</h5>' + e.requires.map((r, i) => '<div class="rp-row">' + fld('Needs', sel('rq.what', reqOpts, r.class ? 'class:' + r.class : 'role:' + r.role, 'data-i="' + i + '"')) + fld('Count', num('rq.count', r.count || 1, 'data-i="' + i + '" min="1"'), 'rp-narrow') + '<button type="button" data-act="rq-del" data-i="' + i + '" title="Remove">×</button></div>' + fld('Why', inp('rq.why', r.why, 'data-i="' + i + '"'))).join('') +
      '<div class="rp-btns"><button type="button" data-act="rq-add">+ Requirement</button></div>' +
      fld('Notes', ta('enc.notes', e.notes || '', 'rows="3"'));
  }
  function panelStep() {
    const s = cur(), pl = E.plan, t = s.trigger, abs = pl.encounter.abilities, hs = headings(pl.overview);
    const tval = t.type === 'time' ? fld('At (m:ss)', inp('st.tval', t.value, 'placeholder="1:30"'))
      : t.type === 'hp' ? fld('Boss HP %', inp('st.tval', t.value, 'type="number" min="0" max="100"'))
      : t.type === 'ability' ? (abs.length ? fld('Ability', sel('st.tval', abs.map((a) => [a.id, a.name]), t.value)) : '<p class="rp-muted">This encounter has no abilities yet. Add them in the Encounter tab.</p>') : '';
    return '<h4>Step ' + (E.step + 1) + ' <span class="rp-muted">of ' + pl.steps.length + '</span></h4>' + fld('Title', inp('st.title', s.title)) +
      '<div class="rp-row">' + fld('Trigger', sel('st.ttype', TRIGGERS, t.type)) + tval + '</div>' +
      fld('Animate in (seconds)', num('st.dur', s.duration, 'min="0" max="30" step="0.25"')) +
      fld('Caption shows', sel('st.section', [['', 'This step’s notes']].concat(hs.map((h) => [h, 'Overview: ' + h])), s.section || '')) +
      (s.section ? '<div class="rp-prev md">' + md(section(pl.overview, s.section)) + '</div>' : '') +
      fld('Notes (markdown)', ta('st.notes', s.notes, 'rows="6" placeholder="What happens now? Who moves where?"')) +
      '<div class="rp-btns"><button type="button" data-act="step-left">◀ Move</button><button type="button" data-act="step-right">Move ▶</button><button type="button" data-act="step-dup">Copy</button><button type="button" data-act="step-blank">+ Blank after</button><button type="button" data-act="step-del" class="rp-danger">Delete</button></div>' +
      '<p class="rp-muted">Nothing selected, so these are the step’s settings. Click a token to edit it.</p>';
  }
  function panelSel() {
    const st = cur().state, ids = [...E.sel].filter((id) => objOf(id));
    const del = '<div class="rp-btns"><button type="button" data-act="del-step">Remove from this step</button><button type="button" data-act="del-all" class="rp-danger">Remove from all steps</button></div>';
    if (ids.length > 1) return '<h4>' + ids.length + ' selected</h4><p class="rp-muted">Drag any of them to move them all. Delete removes them from this step · Ctrl+D copies · arrow keys nudge (Shift ×10).</p>' + del;
    const id = ids[0], o = objOf(id), s = st[id], X = index(E.plan), A = 'data-id="' + esc(id) + '"';
    const shown = E.plan.steps.map((x, i) => (x.state[id] ? i + 1 : 0)).filter(Boolean);
    const where = '<p class="rp-muted">' + (shown.length ? 'Shown in step' + (shown.length > 1 ? 's ' : ' ') + shown.join(', ') : 'Not placed in any step') + (s ? '' : ' · not in this one: drag its chip onto the arena') + '</p>';
    let h = '';
    if (o.kind === 'player') {
      const e = X.slot.get(id);
      h = '<div class="rp-selh">' + ballHTML(e.s, e.g, 34) + '<div><h4>' + esc(slotLabel(e.s)) + '</h4><span class="rp-muted">' + esc(e.g.name) + ' · ' + esc((ROLE[e.s.role] || ROLE.dps).label) + '</span></div></div>' +
        rolePicker(e.s, id) + classPicker(e.s, id) + where +
        '<div class="rp-btns"><button type="button" data-act="as-group" data-g="' + esc(e.g.id) + '">Show ' + esc(e.g.name) + ' as one token here</button><button type="button" data-act="slot-del" data-id="' + esc(id) + '" class="rp-danger">Remove slot</button></div>';
      return h + (s ? '<div class="rp-btns"><button type="button" data-act="del-step">Remove from this step</button><button type="button" data-act="del-all">Remove from all steps</button></div>' : '');
    }
    if (o.kind === 'group') {
      const g = X.group.get(id), asTok = !!st[id];
      return '<h4>' + esc(g.name) + ' <span class="rp-muted">· ' + g.slots.length + ' slots</span></h4>' + fld('Name', inp('g.name', g.name, A)) +
        '<div class="rp-row">' + fld('Short label', inp('g.short', g.short, A + ' maxlength="6"'), 'rp-narrow2') + '</div>' +
        '<h5>Colour</h5><div class="rp-swatches">' + GROUP_COLORS.map((c) => '<button type="button" data-gcolor="' + c + '" data-id="' + esc(id) + '" style="background:' + c + '"' + (c === g.color ? ' class="on"' : '') + ' aria-label="Colour ' + c + '"></button>').join('') + '</div>' +
        '<h5>Fill with <span class="rp-muted">· keeps placed tokens</span></h5><div class="rp-presets rp-presets-sm">' + CL.presets.map((p) => '<button type="button" class="rp-preset" data-act="preset" data-p="' + esc(p.id) + '" data-g="' + esc(id) + '"><span class="rp-mini">' + p.slots.map((r) => roleBall(ROLE[r] || ROLE.dps, 18)).join('') + '</span><b>' + esc(p.label) + '</b></button>').join('') + '</div>' +
        (g.slots.length < GROUP_SIZE ? '<div class="rp-btns"><button type="button" data-act="slot-add" data-g="' + esc(id) + '">+ Slot (' + g.slots.length + '/' + GROUP_SIZE + ')</button></div>' : '<p class="rp-muted">Full: ' + GROUP_SIZE + ' of ' + GROUP_SIZE + '.</p>') +
        '<h5>On the arena</h5><div class="rp-btns"><button type="button" data-act="' + (asTok ? 'as-players' : 'as-group') + '" data-g="' + esc(id) + '">' + (asTok ? 'Show players in this step' : 'One token in this step') + '</button>' +
        '<button type="button" data-act="all-group" data-g="' + esc(id) + '">One token in all steps</button><button type="button" data-act="all-players" data-g="' + esc(id) + '">Players in all steps</button>' +
        '<button type="button" data-act="sel-group" data-g="' + esc(id) + '">Select its tokens</button></div>' +
        '<div class="rp-btns"><button type="button" data-act="group-del" data-g="' + esc(id) + '" class="rp-danger">Remove group</button></div>';
    }
    if (o.kind === 'boss' || o.kind === 'add') {
      h = '<h4>' + (o.kind === 'boss' ? 'Boss' : 'Add') + '</h4>' + fld('Label', inp('o.label', o.label, A)) + (o.kind === 'boss' ? fld('Size', num('o.size', o.size || 38, A + ' min="12" max="120"')) : '');
    } else if (o.kind === 'zone') {
      h = '<h4>Zone</h4>' + fld('Label', inp('o.label', o.label, A + ' placeholder="e.g. Fear AoE"')) +
        '<div class="rp-row">' + fld('Shape', sel('o.shape', ZONE_SHAPES, o.shape, A)) + fld('Colour', inp('o.color', safeColor(o.color), A + ' type="color"')) + '</div>' +
        fld('Opacity', inp('o.opacity', o.opacity == null ? 0.35 : o.opacity, A + ' type="range" min="0.05" max="1" step="0.05"')) +
        (s ? '<div class="rp-row">' + (o.shape === 'rect' ? fld('Width', num('s.w', s.w, A)) + fld('Height', num('s.h', s.h, A)) : fld(o.shape === 'circle' ? 'Radius' : 'Length', num('s.r', s.r, A))) +
          (o.shape === 'line' ? fld('Width', num('s.w', s.w, A)) : '') + (o.shape !== 'circle' ? fld('Angle°', num('s.rot', s.rot, A)) : '') + (o.shape === 'cone' ? fld('Arc°', num('o.arc', o.arc || 60, A + ' min="5" max="359"')) : '') + '</div><p class="rp-muted">Size and angle are per step, so they animate.</p>' : '');
    } else if (o.kind === 'arrow') {
      h = '<h4>Arrow</h4><div class="rp-row">' + fld('Colour', inp('o.color', safeColor(o.color, '#facc15'), A + ' type="color"')) + fld('Width', num('o.width', o.width || 6, A + ' min="2" max="30"')) + '</div>' +
        '<label class="rp-chk"><input type="checkbox" data-b="o.dash" ' + A + (o.dash ? ' checked' : '') + '> Dashed</label>';
    } else if (o.kind === 'text') {
      h = '<h4>Text</h4>' + fld('Text', ta('o.text', o.text || '', A + ' rows="3"')) + '<div class="rp-row">' + fld('Size', num('o.size', o.size || 28, A + ' min="10" max="120"')) + fld('Colour', inp('o.color', safeColor(o.color, '#ffffff'), A + ' type="color"')) + '</div>';
    } else if (o.kind === 'marker') {
      h = '<h4>Marker</h4><div class="rp-row">' + fld('Icon', sel('o.icon', MARKERS.map((k) => [k, (MARKER_GLYPH[k] || '') + ' ' + k]), o.icon, A)) + fld('Colour', inp('o.color', safeColor(o.color, '#facc15'), A + ' type="color"')) + '</div>';
    }
    return h + where + del;
  }
  function panelBg() {
    const A = E.plan.arena, bg = A.kind === 'image' ? 'map:' + imgFile(A.src) : 'shape:' + A.shape;
    const encImgs = (E.plan.encounter.arenas || []).map((a) => imgFile(a.image || '')).filter((f) => IMGS[f]);
    const files = [...new Set(encImgs.concat(Object.keys(IMGS).sort((a, b) => IMGS[a].name.localeCompare(IMGS[b].name))))];
    const bgOpts = files.map((f) => ['map:' + f, IMGS[f].name]).concat([['shape:circle', 'Shape: circle'], ['shape:rect', 'Shape: rectangle'], ['shape:polygon', 'Shape: custom outline']]);
    return '<h4>Background</h4>' + fld('Arena', sel('ar.bg', bgOpts, bg)) +
      (A.kind === 'image' ? '<div class="rp-row">' + ['x', 'y', 'w', 'h'].map((k, i) => fld('Crop ' + k, num('ar.crop', A.crop[i], 'data-i="' + i + '" min="0"'), 'rp-narrow')).join('') + '</div>' +
        fld('Map scale', sel('ar.scale', MAP_SCALES.map((n) => [String(n), n + '×' + (n === 1 ? ' (normal)' : '')]), String(A.scale || 1))) + '<p class="rp-muted">A bigger map makes tokens smaller next to it; everything placed stays where it is on the map.</p>' +
        '<div class="rp-btns"><button type="button" data-act="crop">Crop the map to the room</button><button type="button" data-act="crop-full">Whole image</button></div><p class="rp-muted">Positions are kept in arena units, so tokens don’t follow a new crop. Crop first, then place.</p>' : '') +
      (A.kind === 'shape' && A.shape === 'polygon' ? '<div class="rp-btns"><button type="button" data-act="poly">Draw outline</button></div>' : '') +
      '<label class="rp-chk"><input type="checkbox" id="rp-snap"' + (E.snap ? ' checked' : '') + '> Snap to grid</label>' +
      (E.plan.encounter.zone ? '<p class="rp-links">' + encLinks(E.plan.encounter) + '</p>' : '') +
      '<p class="rp-muted">Atlas artwork can’t be used as a background until its maintainer agrees.</p>';
  }
  function panelOv() {
    const hs = headings(E.plan.overview);
    return '<h4>Strategy overview</h4><p class="rp-muted">Markdown: # headings, **bold**, *italic*, - lists, [links](https://…). A step can show any heading’s section as its caption.</p>' +
      ta('ov', E.plan.overview, 'rows="14" class="rp-ovta" placeholder="## Setup\n- Group 1 tanks at the north door\n\n## Fear\nEveryone runs to the wall…"') +
      (hs.length ? '<p class="rp-muted">Sections: ' + hs.map(esc).join(' · ') + '</p>' : '') + '<h5>Preview</h5><div class="md rp-prev" id="rp-ovprev">' + md(E.plan.overview) + '</div>';
  }
  function drawPanel() {
    const f = E.rtab === 'bg' ? panelBg : E.rtab === 'ov' ? panelOv : [...E.sel].some((id) => objOf(id)) ? panelSel : panelStep;
    $('rp-panel').innerHTML = f();
  }
  function describe(o, X) {
    if (o.kind === 'player') { const e = X.slot.get(o.id); return e ? [slotLabel(e.s), e.g.short, (ROLE[e.s.role] || ROLE.dps).color] : ['?', '', '#888']; }
    if (o.kind === 'group') { const g = X.group.get(o.id); return [g ? g.name : '?', 'group', g ? g.color : '#888']; }
    if (o.kind === 'boss') return [o.label || 'Boss', 'boss', '#b91c1c'];
    if (o.kind === 'add') return [o.label || 'Add', 'add', '#7c3aed'];
    if (o.kind === 'zone') return [o.label || 'Zone', o.shape, safeColor(o.color)];
    if (o.kind === 'arrow') return ['Arrow', 'arrow', safeColor(o.color, '#facc15')];
    if (o.kind === 'text') return [String(o.text || 'Text').split('\n')[0], 'text', safeColor(o.color, '#ffffff')];
    return ['Marker ' + (MARKER_GLYPH[o.icon] || o.icon), 'marker', safeColor(o.color, '#facc15')];
  }
  function drawLayers() {
    const st = cur().state, X = index(E.plan), objs = E.plan.objects.filter((o) => st[o.id]).sort((a, b) => KIND_Z[b.kind] - KIND_Z[a.kind]);
    $('rp-layers').innerHTML = '<button type="button" class="rp-layh" data-act="layers">Layers (' + objs.length + ')<span>' + (E.layersOpen ? '▾' : '▸') + '</span></button>' +
      (E.layersOpen ? '<div class="rp-layl">' + (objs.map((o) => { const [n, k, c] = describe(o, X); return '<button type="button" class="rp-layr' + (E.sel.has(o.id) ? ' on' : '') + '" data-pick="' + esc(o.id) + '"><i style="background:' + c + '"></i><span>' + esc(n) + '</span><em>' + esc(k) + '</em></button>'; }).join('') || '<p class="rp-muted">Nothing in this step yet.</p>') + '</div>' : '');
  }
  function drawAssign() {
    const el = $('rp-assign'); el.hidden = !E.showAssign; if (el.hidden) return;
    const pl = E.plan;
    el.innerHTML = '<div class="rp-asgh"><b>Assignments</b><button type="button" data-act="assign" title="Close">×</button></div><p class="rp-muted">Every slot, and the steps it is on the arena.</p>' +
      (pl.roster.groups.map((g) => '<h5 style="color:' + g.color + '">' + esc(g.name) + '</h5>' + g.slots.map((s) => {
        const on = pl.steps.map((x, i) => (x.state[s.id] || x.state[g.id] ? i + 1 : 0)).filter(Boolean);
        return '<button type="button" class="rp-asgr" data-pick="' + esc(s.id) + '">' + ballHTML(s, g, 24) + '<span>' + esc(slotLabel(s)) + '</span><em>' + (on.length === pl.steps.length ? 'all steps' : on.length ? 'step ' + on.join(', ') : 'not placed') + '</em></button>';
      }).join('')).join('') || '<p class="rp-muted">No groups yet.</p>');
  }
  function drawEnc() {
    const e = E.plan.encounter;
    $('rp-encname').textContent = e.name; $('rp-encthumb').innerHTML = encThumb(ENC.find((x) => x.id === e.id) || e, 24);
  }
  function drawFights() {
    const el = $('rp-fights'); el.hidden = !E.fightsOpen; if (el.hidden) return;
    el.innerHTML = '<p class="rp-muted">Start a new plan for:</p>' + ENC.map((e) => encCard(e, e.id === E.plan.encounter.id, 'data-newfight="' + esc(e.id) + '"')).join('') +
      '<a class="rp-btn" href="#/raid/new">Custom fight or more options…</a>';
  }
  function refresh() { drawArena(); drawLeft(); drawSteps(); drawTabs(); drawPanel(); drawLayers(); drawAssign(); drawTools(); drawEnc(); drawFights(); syncPlaybar(P, E.plan.steps.length); }

  // -- panel bindings: data-b="<key>" (+ data-id / data-i) → setter. 'panel' = redraw the panel after --
  const encGroups = (k, v) => { E.plan.encounter.groups[k] = v === '' || v == null ? (k === 'max' ? null : 0) : Math.max(0, Math.round(+v || 0)); return 'roster'; };
  const slotE = (id) => index(E.plan).slot.get(id).s;
  const grp = (id) => E.plan.roster.groups.find((g) => g.id === id);
  const setS = (k) => (v, id) => { const s = cur().state[id]; if (s) s[k] = +v || 0; };
  const ab = (el) => E.plan.encounter.abilities[+el.dataset.i];
  const B = {
    'plan.title': (v) => { E.plan.title = v.slice(0, 120); },
    'st.title': (v) => { cur().title = v.slice(0, 80); },
    'st.ttype': (v) => { const abs = E.plan.encounter.abilities; cur().trigger = { type: v, value: v === 'ability' ? (abs[0] ? abs[0].id : null) : v === 'time' ? '0:00' : v === 'hp' ? '50' : null }; return 'panel'; },
    'st.tval': (v) => { cur().trigger.value = v || null; },
    'st.dur': (v) => { cur().duration = clamp(+v || 0, 0, 30); },
    'st.notes': (v) => { cur().notes = v; },
    'st.section': (v) => { if (v) cur().section = v; else delete cur().section; return 'panel'; },
    'o.label': (v, id) => { objOf(id).label = v.slice(0, 60); },
    'o.text': (v, id) => { objOf(id).text = v.slice(0, 300); },
    'o.color': (v, id) => { objOf(id).color = safeColor(v); },
    'o.opacity': (v, id) => { objOf(id).opacity = clamp(+v, 0.05, 1); },
    'o.arc': (v, id) => { objOf(id).arc = clamp(+v || 60, 5, 359); },
    'o.size': (v, id) => { objOf(id).size = clamp(+v || 28, 10, 120); },
    'o.width': (v, id) => { objOf(id).width = clamp(+v || 6, 2, 30); },
    'o.dash': (v, id, el) => { objOf(id).dash = el.checked; },
    'o.icon': (v, id) => { objOf(id).icon = v; },
    'o.shape': (v, id) => { const o = objOf(id); o.shape = v; if (v === 'cone' && !o.arc) o.arc = 60; E.plan.steps.forEach((s) => { const z = s.state[id]; if (z) Object.keys(zoneDefaults(v)).forEach((k) => { if (z[k] == null) z[k] = zoneDefaults(v)[k]; }); }); return 'panel'; },
    's.r': setS('r'), 's.w': setS('w'), 's.h': setS('h'), 's.rot': setS('rot'),
    'slot.role': (v, id) => { const s = slotE(id); s.role = v; if (s.class && !CLS[s.class].roles.includes(v)) s.class = null; return 'panel'; },
    'slot.class': (v, id) => { const s = slotE(id); s.class = v || null; if (v && !CLS[v].roles.includes(s.role)) s.role = CLS[v].roles[0]; return 'panel'; },
    'g.name': (v, id) => { grp(id).name = v.slice(0, 40); },
    'g.short': (v, id) => { grp(id).short = v.slice(0, 6); },
    'g.color': (v, id) => { grp(id).color = safeColor(v, grp(id).color); },
    'enc.name': (v) => { E.plan.encounter.name = v.slice(0, 80); drawEnc(); },
    'enc.zone': (v) => { E.plan.encounter.zone = v.slice(0, 80); drawEnc(); },
    'enc.type': (v) => { E.plan.encounter.type = v; },
    'enc.notes': (v) => { E.plan.encounter.notes = v; },
    'enc.min': (v) => encGroups('min', v), 'enc.rec': (v) => encGroups('recommended', v), 'enc.max': (v) => encGroups('max', v),
    'ab.name': (v, id, el) => { ab(el).name = v.slice(0, 60); },
    'ab.desc': (v, id, el) => { ab(el).desc = v.slice(0, 300); },
    'ab.cd': (v, id, el) => { ab(el).cooldown = v.slice(0, 20); },
    'ab.shape': (v, id, el) => { ab(el).shape = v; },
    'rq.what': (v, id, el) => { const r = E.plan.encounter.requires[+el.dataset.i], [t, k] = v.split(':'); delete r.class; delete r.role; r[t] = k; },
    'rq.count': (v, id, el) => { E.plan.encounter.requires[+el.dataset.i].count = Math.max(1, Math.round(+v || 1)); },
    'rq.why': (v, id, el) => { E.plan.encounter.requires[+el.dataset.i].why = v.slice(0, 120); },
    'ar.bg': (v) => {
      const [t, k] = v.split(':');
      E.plan.arena = t === 'map' ? imageArena('maps/' + k) : shapeArena(k === 'polygon' ? 'polygon' : k, k === 'polygon' ? [[500, 60], [940, 500], [500, 940], [60, 500]] : null);
      S.setArena(); return 'panel';
    },
    'ar.crop': (v, id, el) => { const A = E.plan.arena, c = A.crop.slice(); c[+el.dataset.i] = Math.max(0, +v || 0); if (c[2] > 0 && c[3] > 0) { E.plan.arena = imageArena(A.src, c, A.scale); S.setArena(); } },
    'ar.scale': (v) => { const A = E.plan.arena, f = +v / (A.scale || 1); if (!MAP_SCALES.includes(+v) || f === 1) return; rescalePlan(E.plan, f); E.plan.arena = imageArena(A.src, A.crop, +v); S.setArena(); return 'panel'; },
    'ov': (v) => { E.plan.overview = v; const p = $('rp-ovprev'); if (p) p.innerHTML = md(v); },
  };
  function applyBind(el) {
    const f = B[el.dataset.b]; if (!f) return;
    const v = el.type === 'checkbox' ? el.checked : el.value;
    return f(v, el.dataset.id, el);
  }
  const inLeft = (el) => $('rp-left').contains(el);
  root.addEventListener('focusin', (e) => { if (e.target.dataset && e.target.dataset.b) E.before = snap(); });
  root.addEventListener('input', (e) => {
    const el = e.target; if (!el.dataset.b || el.tagName === 'SELECT' || el.type === 'checkbox') return;
    if (E.before == null) E.before = snap();
    applyBind(el); drawArena(); drawSteps(); drawLayers(); if (!inLeft(el)) drawLeft(); saveSoon(); // never redraw the field being typed in
  });
  root.addEventListener('change', (e) => {
    const el = e.target;
    if (el.id === 'rp-snap') { E.snap = el.checked; return drawArena(); }
    if (!el.dataset.b) return;
    const before = E.before != null ? E.before : snap();
    const r = el.tagName === 'SELECT' || el.type === 'checkbox' ? applyBind(el) : undefined;
    commit(before); E.before = null;
    drawArena(); drawSteps(); drawLayers(); drawAssign();
    if (!inLeft(el) || el.tagName === 'SELECT') drawLeft();
    if (r === 'panel' || r === 'roster') drawPanel();
    if (el.dataset.b === 'ar.bg' && E.plan.arena.shape === 'polygon') { E.poly = []; drawTools(); drawUI(); }
  });
  root.addEventListener('focusout', (e) => {
    const el = e.target; if (!el.dataset || !el.dataset.b || el.tagName === 'SELECT') return;
    commit(E.before); E.before = null;
    if (el.dataset.b === 'ov' && E.rtab === 'ov') drawPanel();
    if (inLeft(el)) setTimeout(() => { if (!inLeft(document.activeElement)) drawLeft(); }); // e.g. a renamed ability: refresh its chip once typing is done
  });
  root.addEventListener('toggle', (e) => { if (e.target.classList && e.target.classList.contains('rp-encedit')) E.encOpen = e.target.open; }, true);

  // -- buttons --
  root.addEventListener('click', (e) => {
    if (E.fightsOpen && !e.target.closest('.rp-fightw')) { E.fightsOpen = false; drawFights(); }
    const t = e.target.closest('[data-tool],[data-ltab],[data-rtab],[data-act],[data-step],[data-tray],[data-pick],[data-newfight],[data-set],[data-gcolor]'); if (!t) return;
    if (t.dataset.newfight) { const en = ENC.find((x) => x.id === t.dataset.newfight); return createPlan(en, en.name + ' strat', en.groups.recommended || 1, 'standard'); }
    if (t.dataset.set) return mutate(() => B['slot.' + t.dataset.set](t.dataset.v, t.dataset.id)); // icon pickers: role / class
    if (t.dataset.gcolor) return mutate(() => { grp(t.dataset.id).color = t.dataset.gcolor; });
    if (t.dataset.tool) return setTool(t.dataset.tool);
    if (t.dataset.ltab) { E.ltab = t.dataset.ltab; drawTabs(); return drawLeft(); }
    if (t.dataset.rtab) { E.rtab = t.dataset.rtab; drawTabs(); return drawPanel(); }
    if (t.dataset.tray) return; // handled by pointer drag below
    if (t.dataset.pick) { E.sel = new Set([t.dataset.pick]); E.rtab = 'props'; E.pending = null; return refresh(); }
    if (t.dataset.step != null && !t.dataset.act) { P.stop(); E.step = +t.dataset.step; P.p = E.step; E.sel.clear(); E.rtab = 'props'; return refresh(); }
    act(t.dataset.act, t);
  });
  function act(a, t) {
    const pl = E.plan, g = t && t.dataset.g && grp(t.dataset.g);
    const newStep = () => { E.step++; P.p = E.step; E.sel.clear(); E.rtab = 'props'; };
    switch (a) {
      case 'undo': return undo();
      case 'redo': return redo();
      case 'export': saveNow(); return download(pl);
      case 'fights': E.fightsOpen = !E.fightsOpen; return drawFights();
      case 'preset': return mutate(() => fillPreset(pl, g, t.dataset.p));
      case 'notes': E.showCap = !E.showCap; drawTabs(); return drawArena();
      case 'assign': E.showAssign = !E.showAssign; drawTabs(); return drawAssign();
      case 'layers': E.layersOpen = !E.layersOpen; return drawLayers();
      case 'play': if (P.playing) { P.pause(); E.step = P.cur(); P.p = E.step; return refresh(); } P.p = E.step; return P.play();
      case 'prev': P.stop(); E.step = Math.max(0, E.step - 1); P.p = E.step; return refresh();
      case 'next': P.stop(); E.step = Math.min(pl.steps.length - 1, E.step + 1); P.p = E.step; return refresh();
      case 'fit': return S.fit();
      case 'zoom-in': case 'zoom-out': { const v = S.view; S.zoomAt({ x: v.x + v.w / 2, y: v.y + v.h / 2 }, a === 'zoom-in' ? 0.8 : 1.25); return drawUI(); }
      case 'cap-toggle': return mutate(() => { pl.caption.collapsed = !pl.caption.collapsed; });
      case 'step-dup': return mutate(() => { const s = clone(cur()); s.id = nextId(pl, 's'); s.title = 'Step ' + (E.step + 2); s.trigger = { type: 'manual', value: null }; s.notes = ''; delete s.section; pl.steps.splice(E.step + 1, 0, s); newStep(); });
      case 'step-blank': return mutate(() => { pl.steps.splice(E.step + 1, 0, { id: nextId(pl, 's'), title: 'Step ' + (E.step + 2), trigger: { type: 'manual', value: null }, notes: '', duration: 1.5, state: {} }); newStep(); });
      case 'step-del': if (pl.steps.length < 2) return toast('A plan needs at least one step.'); return mutate(() => { pl.steps.splice(E.step, 1); E.step = Math.min(E.step, pl.steps.length - 1); P.p = E.step; });
      case 'step-left': case 'step-right': { const j = E.step + (a === 'step-left' ? -1 : 1); if (j < 0 || j >= pl.steps.length) return; return mutate(() => { const [s] = pl.steps.splice(E.step, 1); pl.steps.splice(j, 0, s); E.step = j; P.p = j; }); }
      case 'del-step': return mutate(() => delSel(false));
      case 'del-all': return mutate(() => delSel(true));
      case 'place-all': return mutate(placeAll);
      case 'sel-group': { const st = cur().state; E.sel = new Set([g.id].concat(g.slots.map((s) => s.id)).filter((id) => st[id])); if (!E.sel.size) toast(g.name + ' isn’t placed in this step.'); return refresh(); }
      case 'as-group': return mutate(() => { setGroupMode(E.step, g, true); E.sel = new Set(cur().state[g.id] ? [g.id] : []); });
      case 'as-players': return mutate(() => { setGroupMode(E.step, g, false); E.sel = new Set(g.slots.map((s) => s.id).filter((id) => cur().state[id])); });
      case 'all-group': return mutate(() => pl.steps.forEach((s, i) => setGroupMode(i, g, true)));
      case 'all-players': return mutate(() => pl.steps.forEach((s, i) => setGroupMode(i, g, false)));
      case 'slot-add': if (g.slots.length >= GROUP_SIZE) return toast('A group holds ' + GROUP_SIZE + '.'); return mutate(() => { const s = addSlot(pl, g, 'dps'); E.sel = new Set([s.id]); E.rtab = 'props'; });
      case 'slot-del': { const e = index(pl).slot.get(t.dataset.id); return mutate(() => { removeSlot(pl, e.g, e.s.id); E.sel.delete(e.s.id); }); }
      case 'group-add': if (pl.roster.groups.length >= groupCap(pl.encounter)) return toast('This fight allows ' + capText(pl.encounter).toLowerCase() + '.'); return mutate(() => { const ng = addGroup(pl, 'standard'); E.sel = new Set([ng.id]); E.rtab = 'props'; });
      case 'group-del': if (!confirm('Remove ' + g.name + ' and its players from every step?')) return; return mutate(() => { removeGroup(pl, g); E.sel.clear(); });
      case 'ab-add': return mutate(() => pl.encounter.abilities.push({ id: nextAb(), name: 'New ability', desc: '', cooldown: '', shape: 'circle' }));
      case 'ab-del': return mutate(() => pl.encounter.abilities.splice(+t.dataset.i, 1));
      case 'rq-add': return mutate(() => pl.encounter.requires.push({ role: 'tank', count: 1, why: '' }));
      case 'rq-del': return mutate(() => pl.encounter.requires.splice(+t.dataset.i, 1));
      case 'crop': E.crop = { rect: pl.arena.crop.slice() }; S.svg.classList.add('rp-cropping'); drawTools(); return drawCrop();
      case 'crop-done': { const r = E.crop.rect; endCrop(); if (r && r[2] > 20 && r[3] > 20) return mutate(() => { pl.arena = imageArena(pl.arena.src, r, pl.arena.scale); S.setArena(); }); return refresh(); }
      case 'crop-cancel': endCrop(); return refresh();
      case 'crop-full': return mutate(() => { pl.arena = imageArena(pl.arena.src, null, pl.arena.scale); S.setArena(); });
      case 'poly': E.poly = []; drawTools(); return drawUI();
      case 'poly-done': return finishPoly();
    }
  }
  const nextAb = () => { let i = 1; while (E.plan.encounter.abilities.some((x) => x.id === 'ab' + i)) i++; return 'ab' + i; };
  function endCrop() { E.crop = null; S.svg.classList.remove('rp-cropping'); S.setArena(true); S.apply(); drawTools(); }
  function finishPoly() {
    const pts = E.poly; E.poly = null; drawTools();
    if (!pts || pts.length < 3) { toast('An outline needs at least 3 corners.'); return drawUI(); }
    mutate(() => { E.plan.arena = shapeArena('polygon', pts); S.setArena(true); });
  }

  // -- palette: drag a chip onto the arena, or click it then click the arena. Clicking a chip
  //    also selects what it stands for, so its properties show on the right. --
  root.addEventListener('pointerdown', (e) => {
    const chip = e.target.closest('[data-tray]'); if (!chip || e.button) return;
    e.preventDefault();
    const id = chip.dataset.tray, sx = e.clientX, sy = e.clientY;
    let ghost = null;
    const mv = (ev) => {
      if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 6) { ghost = chip.cloneNode(true); ghost.className += ' rp-ghost'; document.body.appendChild(ghost); }
      if (ghost) { ghost.style.left = ev.clientX + 'px'; ghost.style.top = ev.clientY + 'px'; }
    };
    const end = (ev) => {
      document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', end);
      if (!ghost) { // a click: select it, and arm placement unless it is already on the arena
        const onArena = !isNew(id) && cur().state[id];
        E.pending = onArena || E.pending === id ? null : id;
        if (!isNew(id)) { E.sel = new Set([id]); E.rtab = 'props'; }
        return refresh();
      }
      ghost.remove();
      const r = S.svg.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) { const pt = ptS(ev); mutate(() => { const n = place(id, pt); E.sel = new Set(n ? [n] : []); E.pending = null; E.rtab = 'props'; }); }
    };
    document.addEventListener('pointermove', mv); document.addEventListener('pointerup', end);
  });

  // -- step tabs: drag to reorder --
  const stepEl = (t) => t.closest && t.closest('#rp-steps [data-step]');
  root.addEventListener('dragstart', (e) => { const c = stepEl(e.target); if (c) { E.dragStep = +c.dataset.step; e.dataTransfer.effectAllowed = 'move'; } });
  root.addEventListener('dragover', (e) => { if (E.dragStep != null && stepEl(e.target)) e.preventDefault(); });
  root.addEventListener('drop', (e) => {
    const c = stepEl(e.target); if (!c || E.dragStep == null) return; e.preventDefault();
    const i = E.dragStep, j = +c.dataset.step; E.dragStep = null; if (i === j) return;
    mutate(() => { const [s] = E.plan.steps.splice(i, 1); E.plan.steps.splice(j, 0, s); E.step = j; P.p = j; });
  });

  // -- keyboard --
  const key = (e) => {
    if (e.target.closest('input,textarea,select')) return;
    const k = e.key, mod = e.ctrlKey || e.metaKey;
    if (k === ' ') { e.preventDefault(); if (!E.space) { E.space = true; host.classList.add('rp-pan'); } return; }
    if (mod && k.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (mod && k.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
    if (mod && k.toLowerCase() === 'd') { e.preventDefault(); return mutate(dupSel); }
    if (mod) return;
    if (k === 'Escape' && E.fightsOpen) { E.fightsOpen = false; return drawFights(); }
    if (k === 'Escape') { if (E.poly) { E.poly = null; drawTools(); return drawUI(); } if (E.crop) { endCrop(); return refresh(); } E.pending = null; E.sel.clear(); setTool('select'); return refresh(); }
    if (k === 'Enter' && E.poly) return finishPoly();
    if ((k === 'Delete' || k === 'Backspace') && E.sel.size) { e.preventDefault(); return mutate(() => delSel(false)); }
    if (k.startsWith('Arrow') && E.sel.size) {
      e.preventDefault(); const d = e.shiftKey ? 10 : 1;
      const b = E.nudgeBefore || snap(); E.nudgeBefore = b;
      nudge(k === 'ArrowLeft' ? -d : k === 'ArrowRight' ? d : 0, k === 'ArrowUp' ? -d : k === 'ArrowDown' ? d : 0);
      clearTimeout(E.nudgeT); E.nudgeT = setTimeout(() => { commit(E.nudgeBefore); E.nudgeBefore = null; }, 400); // one undo per burst
      return drawArena();
    }
    if (k === 'PageUp' || k === ',') return act('prev');
    if (k === 'PageDown' || k === '.') return act('next');
    const tool = TOOLS.find((x) => x[3] === k.toLowerCase()); if (tool) setTool(tool[0]);
  };
  const keyUp = (e) => { if (e.key === ' ') { E.space = false; host.classList.remove('rp-pan'); } };
  const flush = () => { if (saveT) saveNow(); };
  document.addEventListener('keydown', key); document.addEventListener('keyup', keyUp); window.addEventListener('beforeunload', flush);
  ACTIVE = { kind: 'edit', teardown: () => { P.stop(); flush(); document.removeEventListener('keydown', key); document.removeEventListener('keyup', keyUp); window.removeEventListener('beforeunload', flush); } };
  root.addEventListener('dblclick', (e) => { if (E.poly && e.target.closest('svg')) finishPoly(); });
  $('rp-saved').textContent = plan.id === EXAMPLE_ID ? 'Example (not saved)' : 'Saved in this browser';
  refresh();
}

// ---- Router entry (called by app.js) ----

// The example is the default fight's template (encounters.json "default"), else Gaduuz.
const exampleFile = () => { const e = ENC.find((x) => x.id === DEF_ENC); return e && /^examples\/[\w.-]+\.json$/.test(e.template || '') ? e.template : 'examples/gaduuz.mnmraid.json'; };
async function openExample(mode) {
  let plan;
  try { plan = normalize(await getJSON(BASE + exampleFile())); } catch (e) { content().innerHTML = '<p class="loading">Couldn’t load the example: ' + esc(e.message) + '</p>'; return; }
  plan.id = EXAMPLE_ID;
  openPlan(plan, mode);
}
function openPlan(plan, mode) {
  if (plan.id !== EXAMPLE_ID) localStorage.setItem(LS_LAST, plan.id);
  document.title = plan.title + ' · Raid Planner · MnMdb';
  if (mode === 'edit' && !isPhone()) return renderEditor(plan);
  return renderViewer(plan, mode === 'edit' && plan.id !== EXAMPLE_ID);
}
async function route(h) {
  teardown();
  try { await boot(); } catch (e) { content().innerHTML = '<p class="loading">Couldn’t load the raid planner data: ' + esc(e.message) + '</p>'; return; }
  const parts = h.split('/');
  document.title = 'Raid Planner · MnMdb';
  // Landing: your last plan, or the example on a first visit (desktop opens straight into the editor).
  if (!parts[1]) { const last = store.get(localStorage.getItem(LS_LAST) || ''); return last ? openPlan(last, isPhone() ? '' : 'edit') : openExample('edit'); }
  if (parts[1] === 'plans') return renderList();
  if (parts[1] === 'new') return renderNew();
  if (parts[1] === EXAMPLE_ID) return openExample(parts[2]);
  const plan = store.get(parts[1]);
  if (!plan) {
    content().innerHTML = '<div class="rp-page"><div class="crumb"><a href="#/">MnMdb</a> › <a href="#/raid">raid planner</a></div><h1>Plan not found</h1>' +
      '<p>This plan isn’t saved in this browser. Plans live in the browser that made them until accounts arrive; ask its owner to export it and import the file.</p><p><a href="#/raid/plans">My plans</a> · <a href="#/raid/new">New plan</a></p></div>';
    return;
  }
  return openPlan(plan, parts[2]);
}
window.addEventListener('hashchange', () => { if (!/^#\/raid(\/|$)/.test(location.hash)) teardown(); });
window.MnmRaid = { route, _test: { normalize, md, section, frameAt, mix } };
})();

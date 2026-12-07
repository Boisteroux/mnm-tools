// ---------------------------------------------------------------
// mnmdb — static front-end for the Monsters & Memories drop/vendor
// dataset produced by the mnm-tools collector. Vanilla JS, no build.
// ---------------------------------------------------------------

let DATA = null;
let nameToId = {};   // item name -> item id (for linking mob drops to item pages)
let itemByName = {}; // item name -> full item record (for vendor-price lookups)
let NODES = {};      // gathering nodes (Copper Vein, …) from the wiki
let DROP_LEVELS = {}; // lowercase mob name -> wiki level, for every item dropper (mob-levels-wiki.json)
let VENDORS = [];    // wiki Merchant pages: { name, zone, sells[], buys[] } (vendors.json)
let vendorsSelling = {}; // item name -> [vendor] that stock it (inverted from sells)
let HARVEST_NODES = []; // node-type yield rates from clustered harvests (data.json)
let RECIPE_OBS = null;  // recipe-observations.json — trivials reverse-engineered in-game
let resNodes = {};      // resource name -> [{ node, pulls, count, rate }]
let NODE_RICH = new Set(); // node base-names that have a "Rich" tier (for the node note)
let nodeDrops = {};        // collapsed node name -> Set of items the wiki says drop there
let harvestWikiNodes = {}; // harvest-cluster name -> Set of wiki node names it represents
let TRADES = {};     // item name (lowercased) -> [{price, side, date}] player trade prices
let RECIPES = [];    // crafting recipes from the wiki tradeskill pages
let recipesByResult = {}; // item name (lowercased) -> [recipe] that produce it
let MAPS = { zones: [], categories: [] }; // curated zone maps for the read-only viewer

// Community-submitted markers, from the mnmdb submission API (api/ — a Cloudflare
// Worker + D1). Loaded lazily on the first map view and grouped by zone. The API only
// ever serves APPROVED markers, so nothing pending leaks onto the map.
const API_BASE = 'https://mnmdb-api.boisteroux.workers.dev';
// Cloudflare Turnstile site key (public — it lives in the page HTML, safe to commit).
// The matching secret is set on the Worker as TURNSTILE_SECRET, which verifies the token.
const TURNSTILE_SITE_KEY = '0x4AAAAAADsBgp1uszsr9gUW';

// ---- Login session (the Discord OAuth callback redirects to mnm-db.com/?login=<token>) ----
let SESSION = null;
(function initSession() {
  try {
    const q = new URLSearchParams(location.search);
    const incoming = q.get('login');
    if (incoming) localStorage.setItem('mnmdb-session', incoming);
    if (incoming || q.get('login_error')) history.replaceState({}, '', location.pathname + location.hash);
  } catch {}
  // Moderation is Discord-only now; forget any moderator password an older version saved.
  try { localStorage.removeItem('mnmdb-admin'); } catch {}
  let saved; try { saved = localStorage.getItem('mnmdb-session'); } catch {}
  if (!saved) return;
  try {
    const bin = atob(saved.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'));
    const p = JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
    if (p.exp && p.exp > Date.now()) {
      SESSION = { token: saved, id: String(p.id), name: String(p.name || ''), admin: false, trusted: false, owner: false };
      // hydrate cached powers so admin tools show without a flash; refreshMe() confirms them
      try { const m = JSON.parse(localStorage.getItem('mnmdb-me') || 'null'); if (m && m.id === SESSION.id) { SESSION.admin = !!m.admin; SESSION.trusted = !!m.trusted; SESSION.owner = !!m.owner; } } catch {}
    } else localStorage.removeItem('mnmdb-session');
  } catch { try { localStorage.removeItem('mnmdb-session'); } catch {} }
})();
function signOut() { try { localStorage.removeItem('mnmdb-session'); localStorage.removeItem('mnmdb-me'); } catch {} SESSION = null; }
// Ask the API what this session can do (admin / trusted), cache it, and re-render if it
// changed from the cached guess — so a Discord admin's tools appear on their own browser.
async function refreshMe() {
  if (!SESSION) return;
  try {
    const r = await fetch(API_BASE + '/me', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ session: SESSION.token }) });
    if (r.status === 401) { signOut(); route(); return; }
    if (!r.ok) return;
    const me = await r.json();
    const before = SESSION.admin + '|' + SESSION.owner;
    SESSION.admin = !!me.admin; SESSION.trusted = !!me.trusted; SESSION.owner = !!me.owner;
    try { localStorage.setItem('mnmdb-me', JSON.stringify({ id: SESSION.id, admin: SESSION.admin, trusted: SESSION.trusted, owner: SESSION.owner })); } catch {}
    if (SESSION.admin + '|' + SESSION.owner !== before) route();
  } catch {}
}
// The identity block in the Add-a-Marker modal: signed-in users see their verified name
// (no free-text name, no bot check); everyone else gets the optional name + a sign-in button.
function identityBlock() {
  if (SESSION) {
    return '<div class="sp-row sp-identity"><span>Signed in as <b>' + esc(SESSION.name) + '</b></span>' +
      '<button type="button" id="sp-signout" class="linklike">sign out</button></div>';
  }
  return '<div class="sp-row"><label for="sp-name">Your name <span class="muted">(optional — for credit)</span></label><input id="sp-name" maxlength="40" /></div>' +
    '<div class="sp-signin"><button type="button" id="sp-discord" class="btn-discord">Sign in with Discord</button>' +
    '<span class="muted">verifies your name · skips the bot check</span></div>';
}
let COMMUNITY = null;
async function loadCommunity() {
  if (COMMUNITY) return COMMUNITY;
  COMMUNITY = {};
  try {
    const j = await (await fetch(API_BASE + '/markers?t=' + Date.now())).json();
    for (const m of (j.markers || [])) (COMMUNITY[m.zone] = COMMUNITY[m.zone] || []).push(m);
  } catch {}
  return COMMUNITY;
}
// Approved community maps, grouped by zone. Each: { id (string), label, submitter, src }.
let ZONEMAPS = null;
async function loadMaps() {
  if (ZONEMAPS) return ZONEMAPS;
  ZONEMAPS = {};
  try {
    const j = await (await fetch(API_BASE + '/maps?t=' + Date.now())).json();
    for (const m of (j.maps || [])) {
      (ZONEMAPS[m.zone] = ZONEMAPS[m.zone] || []).push({ id: String(m.id), label: m.label || 'Community map', submitter: m.submitter, src: API_BASE + m.url });
    }
  } catch {}
  return ZONEMAPS;
}
// Downscale (to maxSide) + re-encode a submitted map to WebP in the browser, so every
// community map is compressed BEFORE it's stored (the Cloudflare edge can't run an image
// library). Returns { blob, width, height, ext } or null if the browser can't do it.
async function compressMapImage(file, maxSide, quality) {
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('decode')); i.src = url; });
    const long = Math.max(img.naturalWidth, img.naturalHeight) || 1;
    const scale = long > maxSide ? maxSide / long : 1;
    const w = Math.max(1, Math.round(img.naturalWidth * scale)), h = Math.max(1, Math.round(img.naturalHeight * scale));
    const canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
    canvas.getContext('2d').drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/webp', quality));
    if (!blob) return null;
    return { blob, width: w, height: h, ext: blob.type === 'image/webp' ? 'webp' : 'png' };
  } catch { return null; }
}
let QUESTS = []; // dev quests for the Database Quest Board (quests.json)

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Escape text, then turn any bare http(s) URLs in it into clickable links.
const linkify = (s) => esc(s).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>');
// auctions.json publishes every 6 hours (00:00/06:00/12:00/18:00 Pacific), so cache-bust
// by the Pacific date + 6-hour block instead of Date.now() — the URL is stable within a
// block (browser caches it) and only changes when a fresh snapshot lands. Blocks start
// 15 min after each publish so the Pages deploy has landed before the URL changes.
// Early Access (2026-10-09) replaced beta's PvP/PvE pair with a new set of servers. The
// LiveMNM stream shows one of them — Trem, the busiest — so that is the only live market.
// Beta prices survive as a labelled reference (auctions-beta.json) while Trem's own
// history builds: shown per item until it has BETA_REF_MIN_LIVE live sales, and for
// nobody after BETA_REF_UNTIL. Beta never feeds the live averages or the market read.
const AUC_SERVER = 'Trem';
const BETA_REF_UNTIL = Date.parse('2026-11-15T00:00:00Z');
const BETA_REF_MIN_LIVE = 5;
let BETA = {}; // item name (lowercased) -> { name, PvP: { n, low, high, mid, avg }, PvE: {…} }
const aucCacheV = () => {
  const t = new Date(Date.now() - 15 * 60000);
  try {
    const hour = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' }).format(t);
    return t.toLocaleDateString('en-CA', { timeZone: 'America/Los_Angeles' }) + '-' + Math.floor(hour / 6);
  } catch { return t.toISOString().slice(0, 13); }
};
const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
// Cache-buster for curated map images: keyed to the maps' publish time, so browsers
// re-fetch a map only when it's actually republished (same filename, changed contents).
const mapVer = () => (typeof MAPS !== 'undefined' && MAPS && MAPS.generatedAt ? '?v=' + String(MAPS.generatedAt).replace(/\D/g, '').slice(0, 14) : '');

function coin(c) {
  c = Math.round(c);
  if (c < 0) return '-' + coin(-c); // render a minus so negatives don't rely on colour alone
  // M&M coin is base-100: 100c = 1s, 100s = 1g, 100g = 1p
  const p = Math.floor(c / 1000000); c %= 1000000;
  const g = Math.floor(c / 10000); c %= 10000;
  const s = Math.floor(c / 100); const cp = c % 100;
  return [p && p + 'p', g && g + 'g', s && s + 's', cp && cp + 'c'].filter(Boolean).join(' ') || '0c';
}

const pct = (r) => (r == null ? '—' : Math.round(r * 100) + '%');

// Drop/harvest data comes in two sets. DATA (data.json) is the frozen closed-beta set;
// EA (data-ea.json) is what players have logged since Early Access began on 2026-10-09.
// Pages show them as separate, labelled blocks — an Early Access block that fills in as
// logs are published, and the beta block as the reference underneath.
let EA = { items: [], mobs: {}, events: 0 };
let EA_ITEMS = {}; // item name -> its Early Access record
const eraHead = (era) => era === 'ea'
  ? '<h3 class="era-h">Early Access <span class="tag good" title="Logged on Early Access servers, since Oct 9 2026">live servers</span></h3>'
  : '<h3 class="era-h">Beta <span class="tag warn" title="Logged during closed beta, before Early Access began on Oct 9 2026">before Early Access</span></h3>';
const EA_EMPTY = '<p class="sub era-empty">No Early Access drops logged for this yet — it fills in as players publish logs from the new servers.</p>';

function rateCell(rate, drops, total) {
  if (rate == null) return '<span class="sample">' + drops + ' seen</span>';
  const w = Math.min(100, Math.round(rate * 100));
  // Fade rates from thin samples so they read as rough rather than precise.
  const rough = total && total < 10;
  return '<span class="rate' + (rough ? ' rough' : '') + '"' +
    (rough ? ' title="Only ' + total + ' corpses — rough estimate"' : '') + '>' +
    '<span class="bar"><span class="fill" style="width:' + w + '%"></span></span>' +
    '<span class="pct">' + pct(rate) + (rough ? ' ~' : '') + '</span></span> <span class="sample">' + drops + '/' + total + '</span>';
}

const WIKI_BASE = 'https://monstersandmemories.miraheze.org/wiki/';
const wikiUrl = (name) => WIKI_BASE + encodeURIComponent(String(name).replace(/ /g, '_'));
// monstersandmemories.wiki (a separate fan wiki). Linking is welcome there; copying isn't, so we only link.
const NW_BASE = 'https://monstersandmemories.wiki/';
const nwUrl = (kind, name) => NW_BASE + kind + '/' + String(name).toLowerCase().replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const nwLink = (kind, name) => '<a href="' + nwUrl(kind, name) + '" target="_blank" rel="noopener">See it on monstersandmemories.wiki ↗</a>';
const wikiLinks = (oldHref, kind, name) => '<p class="sub">' + (oldHref ? '<a href="' + oldHref + '" target="_blank" rel="noopener">View &amp; Update on the Wiki ↗</a> · ' : '') + nwLink(kind, name) + '</p>';

const itemLink = (id, name) => '<a href="#/item/' + encodeURIComponent(id) + '">' + esc(name) + '</a>';
const mobLink = (name) => '<a href="#/mob/' + encodeURIComponent(name) + '">' + esc(name) + '</a>';
const zoneLink = (name) => '<a href="#/zone/' + encodeURIComponent(name) + '">' + esc(name) + '</a>';
const nodeLink = (name) => '<a href="#/node/' + encodeURIComponent(name) + '">' + esc(name) + '</a>';
// A gathering node (vein / pile / deposit …) as opposed to a mob or other source.
const isNodeName = (s) => /\b(vein|pile|deposit|node|outcrop|bush|patch)\b/i.test(s);
// Rich and regular tiers are indistinguishable in the log and share a loot table,
// so we collapse "Rich Copper Vein" -> "Copper Vein" everywhere.
const collapseNode = (name) => name.replace(/^Rich\s+/i, '');
// Ore-node tiers, derived from the marker's label ("Copper", "Iron/Gold",
// "Rich Copper Vein" …) — the label IS the tier data, so classifying a node is just
// naming it, and nothing changes in the app, the export, or the API. Rares don't get
// their own color: they spawn on a base tier's node group, so the label pairs them
// (Tin/Silver, Iron/Gold, Coal/Platinum) and the ring takes the BASE tier's color —
// a lone "Gold"/"Silver"/"Platinum" label resolves to its base tier too.
const ORE_TIERS = [
  { id: 'copper',    name: 'Copper',    color: '#b25f2e', re: /\bcopper\b/i },
  { id: 'limestone', name: 'Limestone', color: '#cbb05f', re: /\blimestone\b/i },
  { id: 'tin',       name: 'Tin',       color: '#97a1ad', re: /\b(?:tin|silver)\b/i },
  { id: 'iron',      name: 'Iron',      color: '#4e5d6c', re: /\b(?:iron|gold)\b/i },
  { id: 'coal',      name: 'Coal',      color: '#29261f', re: /\b(?:coal|platinum)\b/i },
];
// Zones whose ore spawns are all one tier — unlabeled ore inherits the zone's
// default, so classifying a whole zone is one line here; a tier named in a
// marker's label still wins, for the odd exception. Multi-ore zones (Scarwood,
// Sungreet Strand, …) don't get a default: their nodes are labeled per-marker.
const ZONE_ORE_DEFAULT = {
  'Evershade Weald': 'copper',
  'Night Harbor': 'copper',
};
// Herbs get the same ring treatment as ore tiers, with a thematic color per
// plant. (The wiki has no per-herb art — most herbs share two generic sprites —
// so color is the at-a-glance identifier; the hover label gives the name.)
const HERB_TYPES = [
  { name: "Dragon's Vigil",  color: '#9c4a5e' },
  { name: 'Duneleaf',        color: '#c9a266' },
  { name: 'Ethtongue',       color: '#8a5fc0' },
  { name: 'Flamestalk',      color: '#d13a1e' },
  { name: 'Gadolvine',       color: '#3e7a45' },
  { name: 'Ghost Poppy',     color: '#cf9fb4' },
  { name: 'Ironroot',        color: '#8b4a2e' },
  { name: 'Last Breath',     color: '#9fb6c2' },
  { name: 'Lionleaf',        color: '#d4a017' },
  { name: 'Magebloom',       color: '#4a7fd4' },
  { name: 'Moonveil',        color: '#a8a4d0' },
  { name: "Nomad's Grace",   color: '#3f9088' },
  { name: 'Phoenix Flower',  color: '#e0562a' },
  { name: 'Selstie Kelp',    color: '#2e8b6e' },
  { name: 'Shadeshroom',     color: '#6b5b73' },
  { name: 'Stranglevine',    color: '#5a6b2f' },
  { name: 'Stygian Moss',    color: '#2f4a38' },
  { name: 'Sylvine',         color: '#6fae3f' },
  { name: 'Whispering Sage', color: '#8fa88a' },
  { name: 'Witherweed',      color: '#7d6e55' },
];
const herbType = (m) => (m && m.category === 'herb' && m.label)
  ? (HERB_TYPES.find((h) => m.label.toLowerCase().includes(h.name.toLowerCase())) || null) : null;
// Wood types, most specific first — plain "Wood" is a substring of all the
// others, so it matches last, and only exactly ("Wood", "Wood Pile"): a generic
// label like "Wood 1" doesn't say which pile it is, so it stays unclassified.
const WOOD_TYPES = [
  { name: 'Fine Wood',        color: '#c08a3e' },
  { name: 'Ironbark Wood',    color: '#55524c' },
  { name: 'Golden Palm Wood', color: '#d4b02a' },
  { name: 'Whisperpine Wood', color: '#5e7d5a' },
  { name: 'Wood',             color: '#8a5f38', re: /^(rich\s+)?wood(\s+pile)?$/i },
];
const woodType = (m) => (m && m.category === 'wood' && m.label)
  ? (WOOD_TYPES.find((w) => w.re ? w.re.test(m.label.trim()) : m.label.toLowerCase().includes(w.name.toLowerCase())) || null) : null;
// Any classified gatherable (ore tier, herb, wood type) — drives ring + legend.
const gatherType = (m) => oreTier(m) || herbType(m) || woodType(m);
// Recolor the disc icon to greyscale (keeps the emoji's own shading so a pickaxe
// still reads as a pickaxe) then shift it light on dark discs / dark on light ones
// so it stays legible on any tier/type color.
const tierIconFilter = (hex) => {
  const h = String(hex).replace('#', '');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 150
    ? 'grayscale(1) brightness(0.5) contrast(1.1)'   // dark, shaded icon for light discs
    : 'grayscale(1) brightness(1.75) contrast(1.05)'; // light, shaded icon for dark discs
};
// Gathering markers take a fixed subtype instead of a free-text name — the
// chosen subtype becomes the label, which is where tier/type data lives (see
// gatherType). Subtype lists come from the wiki's profession pages.
const GATHERING = {
  // Ore options pair each rare with the base node group it spawns on, so the label
  // both names the group and (via ORE_TIERS) picks the base tier's ring color.
  ore:  { prompt: 'Ore type',  options: ['Copper', 'Limestone', 'Tin/Silver', 'Iron/Gold', 'Coal/Platinum'] },
  herb: { prompt: 'Herb', options: HERB_TYPES.map((h) => h.name) },
  wood: { prompt: 'Wood type', options: ['Wood', 'Fine Wood', 'Ironbark Wood', 'Golden Palm Wood', 'Whisperpine Wood'] }, // display order: plain first (WOOD_TYPES is match order)
};
// Zones with no gatherables at all (nodes or fishing) — the marker form
// doesn't offer those types there.
const NO_GATHERING_ZONES = { 'Faelindral': true };
const oreTier = (m) => {
  if (!m || m.category !== 'ore') return null;
  const byLabel = m.label ? ORE_TIERS.find((t) => t.re.test(m.label)) : null;
  if (byLabel) return byLabel;
  const def = ZONE_ORE_DEFAULT[m.zone];
  return def ? (ORE_TIERS.find((t) => t.id === def) || null) : null;
};
const tradeskillLink = (name) => '<a href="#/tradeskill/' + encodeURIComponent(name) + '">' + esc(name) + '</a>';
const vendorLink = (name) => '<a href="#/vendor/' + encodeURIComponent(name) + '">' + esc(name) + '</a>';
// A wiki "source" (node/creature/item) — link internally where we can, else to the wiki
const sourceLink = (s) =>
  DATA.mobs[s] ? mobLink(s)
    : NODES[s] ? nodeLink(s)
    : nameToId[s] ? itemLink(nameToId[s], s)
    : '<a href="' + wikiUrl(s) + '" target="_blank" rel="noopener">' + esc(s) + ' ↗</a>';

// If a map-marker label names a mob we can point at, return a link to "more info":
// our own mob page when we have one (it lists drops/level and links to the wiki),
// otherwise the wiki's search-and-jump (case-insensitive) when the wiki is known to
// list that mob (it drops an item). Returns null when the label isn't a known mob.
let _mobByLc = null;
function mobInfoLink(label) {
  const lc = String(label || '').trim().toLowerCase();
  if (!lc) return null;
  if (!_mobByLc) { _mobByLc = {}; for (const k of Object.keys(DATA.mobs || {})) _mobByLc[k.toLowerCase()] = k; }
  const own = _mobByLc[lc];
  if (own) return { href: '#/mob/' + encodeURIComponent(own), wiki: false };
  if ((DROP_LEVELS || {})[lc] != null)
    return { href: 'https://monstersandmemories.miraheze.org/w/index.php?title=Special:Search&go=Go&search=' + encodeURIComponent(label.trim()), wiki: true };
  return null;
}

// Regular-vendor sell price = the BEST (highest) you'd get selling — regular
// vendors pay more than shady ones. Used as the realistic value of an item.
const regularPrice = (it) => (it && it.prices.length ? Math.max.apply(null, it.prices.map((p) => p.copper)) : 0);

// Price a vendor SELLS an item for (you buy it) — the wiki's base price, if known.
const vendorSellPrice = (name) => {
  const it = itemByName[name];
  return it && it.wiki && it.wiki.soldBy && it.wiki.soldBy.base != null ? it.wiki.soldBy.base : null;
};

// Vendors that would BUY this item, matched loosely on their stated buy categories
// (the wiki lists these as freeform groups like "Weapons" or "Animal parts (…)").
function vendorsBuying(it) {
  const w = it.wiki || {};
  const types = w.categories || [];
  // Derive a coarse weapon/armor/ammo kind from the ItemBox slot/dmg so generic
  // buy categories ("Weapons", "Armor") still match where we have the stats.
  const slot = (w.slot || '').toUpperCase();
  const kinds = [];
  if (w.dmg != null || /PRIMARY/.test(slot)) kinds.push('weapon');
  if (/WRIST|NECK|HAND|WAIST|FEET|FACE|BACK|LEG|CHEST|SHOULDER|HEAD|BELT|FINGER|SHIRT|SECONDARY/.test(slot)) kinds.push('armor');
  if (slot.includes('AMMO')) kinds.push('ammo');
  const hay = (types.join(' ') + ' ' + kinds.join(' ') + ' ' + it.name).toLowerCase();
  const out = [];
  for (const v of VENDORS) {
    for (const b of (v.buys || [])) {
      const word = b.toLowerCase().replace(/\(.*?\)/g, '').trim().replace(/s$/, '');
      if (word.length > 2 && hay.includes(word)) { out.push(Object.assign({ matched: b.replace(/\s*\(.*?\)/g, '') }, v)); break; }
    }
  }
  return out;
}

// Search shorthand players use in chat: initials ("bcm", "bcms" → Brilliant Crystallized
// Magic; "mqwp" → Medium-Quality Wolf Pelt) and a few short words ("rawhide bp",
// "mq pelt"). nameMatch is true when the name contains the query, its initials are the
// query, or every word of the query (shorthand expanded) is in the name. nameRank orders
// hits: initials, then names starting with the query, then the rest.
const SHORTHAND = { bp: 'backpack', lq: 'low-quality', mq: 'medium-quality', hq: 'high-quality' };
const nameInitials = (name) => String(name).toLowerCase().split(/[\s-]+/).map((w) => w.replace(/[^a-z0-9]/g, '').charAt(0)).join('');
const isInitials = (t, name) => /^[a-z]{2,6}$/.test(t) && (nameInitials(name) === t || (t.endsWith('s') && nameInitials(name) === t.slice(0, -1)));
function nameMatch(q, name) {
  const t = String(q || '').trim().toLowerCase(), n = String(name).toLowerCase();
  if (!t) return false;
  if (n.includes(t) || isInitials(t, name)) return true;
  const words = t.split(/\s+/);
  return (words.length > 1 || SHORTHAND[t]) && words.every((w) => n.includes(SHORTHAND[w] || w));
}
function nameRank(q, name) {
  const t = String(q || '').trim().toLowerCase(), n = String(name).toLowerCase();
  return isInitials(t, name) ? 0 : n === t ? 0 : n.startsWith(t) ? 1 : 2;
}

// Drop extreme outliers with an IQR fence so one fat-fingered price can't skew
// the range. Needs >=4 points to judge; below that every price is kept.
function trimOutliers(prices) {
  if (prices.length < 4) return prices.slice();
  const s = prices.slice().sort((a, b) => a - b);
  const q = (p) => { const i = (s.length - 1) * p, lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
  const q1 = q(0.25), q3 = q(0.75), iqr = q3 - q1;
  if (iqr === 0) return prices.slice();
  const lo = q1 - 3 * iqr, hi = q3 + 3 * iqr;
  return prices.filter((p) => p >= lo && p <= hi);
}

const mean = (a) => (a.length ? Math.round(a.reduce((s, x) => s + x, 0) / a.length) : null);

// Player trade value — 30-day high/low + 7-day average of SELL-side prices,
// with wild outliers trimmed so the displayed range stays trustworthy.
// Pass a server ('PvP'/'PvE') to restrict to that market (PvP and PvE price
// separately); omit it for the combined view.
function tradeStats(name, server) {
  const list = TRADES[String(name).toLowerCase()];
  if (!list || !list.length) return null;
  const sells = list.filter((t) => t.side === 'sell' && (!server || t.server === server));
  if (!sells.length) return null;
  const now = Date.now();
  const rawIn = (days) => sells.filter((t) => new Date(t.date).getTime() >= now - days * 864e5).map((t) => t.price);
  const raw30 = rawIn(30);
  const p30 = trimOutliers(raw30), p10 = trimOutliers(rawIn(10)), p7 = trimOutliers(rawIn(7)), allP = trimOutliers(sells.map((t) => t.price));
  return {
    n30: p30.length,
    trimmed: raw30.length - p30.length,
    high: p30.length ? Math.max.apply(null, p30) : null,
    low: p30.length ? Math.min.apply(null, p30) : null,
    n10: p10.length,
    avg10: mean(p10),
    n7: p7.length,
    avg7: mean(p7),
    allHigh: allP.length ? Math.max.apply(null, allP) : null,
    allLow: allP.length ? Math.min.apply(null, allP) : null,
  };
}

// 30-day price history for an item page: two lines, what sellers ask (WTS, green) and
// what buyers offer (WTB, blue, dashed), each the typical (median) price on each day
// that had priced posts. Days with none are gaps, not zeros: a line only joins days up to
// 3 apart, so a capture outage shows as a break. The page gets a placeholder carrying the
// daily numbers; phDrawAll draws it at the box's real width (crisp text at any size) and
// the hover layer reads the same numbers. A table view of the days sits under it.
const PH_DAYS = 30, PH_H = 200, PH_JOIN = 3;
const PH_SIDES = [['s', 'sell', 'Selling (WTS)', 'WTS'], ['b', 'buy', 'Buying (WTB)', 'WTB']];
function priceHistoryHtml(name, server, stack) {
  const dayKey = (d) => d.toLocaleDateString('en-CA'); // the viewer's calendar day
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const days = [], idx = {};
  for (let i = PH_DAYS - 1; i >= 0; i--) { const d = new Date(today); d.setDate(d.getDate() - i); idx[dayKey(d)] = days.length; days.push({ date: d, sell: [], buy: [] }); }
  for (const t of TRADES[String(name).toLowerCase()] || []) {
    if (t.server !== server) continue;
    const i = idx[dayKey(new Date(t.date))]; if (i != null) days[i][t.side === 'buy' ? 'buy' : 'sell'].push(t.price);
  }
  // Misreads are judged against each side's whole 30 days, not just their own day — a
  // quiet day has too few posts to spot one (two posts of a 4s stack misread as 12s 50c).
  const mult = stack || 1, counts = { s: 0, b: 0 };
  const pts = days.map((d, i) => ({ i, day: d.date.toLocaleDateString([], { month: 'short', day: 'numeric' }) }));
  for (const [k, side] of PH_SIDES) {
    const kept = trimOutliers([].concat.apply([], days.map((d) => d[side])));
    if (!kept.length) continue;
    const lo = Math.min.apply(null, kept), hi = Math.max.apply(null, kept);
    days.forEach((d, i) => { const p = d[side].filter((x) => x >= lo && x <= hi); if (p.length) { pts[i][k] = { v: tmMedian(p) * mult, n: p.length }; counts[k]++; } });
  }
  if (counts.s < 3 && counts.b < 3) return '';
  const shown = pts.filter((p) => p.s || p.b);
  const what = stack ? 'per stack of ' + stack : 'per item';
  const cell = (o) => o ? '<td class="num coin">' + coin(o.v) + '</td><td class="num">' + o.n + '</td>' : '<td class="num muted">—</td><td class="num muted">—</td>';
  setTimeout(phDrawAll, 0);
  return '<h3 class="era-h">Price over the last 30 days</h3>' +
    '<div class="card ph-card"><div class="ph-legend">' + PH_SIDES.filter(([k]) => counts[k]).map(([k, , label]) => '<span class="ph-key ph-' + k + '"><i></i>' + label + '</span>').join('') +
      '<span class="muted">' + what + '</span></div>' +
    '<div class="ph-wrap" data-ph="' + esc(JSON.stringify(shown)) + '" data-label="' + esc(what) + '">' +
      '<div class="ph-plot"></div><div class="ph-tip" aria-hidden="true"></div></div>' +
    '<div class="note">The typical price ' + what + ' each day: green is what sellers ask (WTS), blue dashed is what buyers offer (WTB). Misread prices are left out, and gaps are days with no priced posts. Hover or tap a day for its numbers.</div>' +
    '<details class="ph-table"><summary>Show as a table</summary><table><thead><tr><th>Day</th><th class="num">Selling (WTS)</th><th class="num">Posts</th><th class="num">Buying (WTB)</th><th class="num">Posts</th></tr></thead><tbody>' +
      shown.slice().reverse().map((p) => '<tr><td>' + esc(p.day) + '</td>' + cell(p.s) + cell(p.b) + '</tr>').join('') +
    '</tbody></table></details></div>';
}
// A round axis step (1, 2, 2.5, 5 × 10^n) giving about three gridlines up to `max`.
const phStep = (max) => { const raw = max / 3 || 1, pow = Math.pow(10, Math.floor(Math.log10(raw))), f = raw / pow; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow; };
function phGeom(wrap) {
  const pts = JSON.parse(wrap.dataset.ph), W = Math.max(280, wrap.clientWidth || 600);
  const max = Math.max.apply(null, [].concat.apply([], pts.map((p) => [p.s ? p.s.v : 0, p.b ? p.b.v : 0])));
  const step = phStep(max), top = Math.ceil(max / step) * step || step;
  const L = 12 + Math.max.apply(null, [0, step, top].map((t) => coin(t).length)) * 7, R = 40, T = 12, B = 26;
  const x = (i) => L + i * (W - L - R) / (PH_DAYS - 1), y = (v) => T + (1 - v / top) * (PH_H - T - B);
  return { pts, W, L, R, T, B, step, top, x, y };
}
function phDraw(wrap) {
  const g = phGeom(wrap), { pts, W, L, R, B, x, y } = g;
  let grid = '';
  for (let t = 0; t <= g.top + 1e-9; t += g.step) grid += '<line class="ph-grid" x1="' + L + '" x2="' + (W - R) + '" y1="' + y(t) + '" y2="' + y(t) + '"/><text x="' + (L - 8) + '" y="' + (y(t) + 4) + '" text-anchor="end">' + (t ? esc(coin(t)) : '0') + '</text>';
  const first = new Date(); first.setDate(first.getDate() - (PH_DAYS - 1));
  const xl = [[0, first.toLocaleDateString([], { month: 'short', day: 'numeric' }), 'start'], [PH_DAYS - 1, 'Today', 'end']];
  const axis = xl.map(([i, s, a]) => '<text x="' + x(i) + '" y="' + (PH_H - B + 18) + '" text-anchor="' + a + '">' + esc(s) + '</text>').join('');
  // One line + dots per side, and a direct label at its last point (nudged apart when
  // the two ends sit close together).
  let marks = '';
  const ends = [];
  for (const [k, , , tag] of PH_SIDES) {
    const sp = pts.filter((p) => p[k]);
    if (!sp.length) continue;
    let d = '';
    sp.forEach((p, n) => { d += (n && p.i - sp[n - 1].i <= PH_JOIN ? 'L' : 'M') + x(p.i).toFixed(1) + ' ' + y(p[k].v).toFixed(1); });
    marks += '<path class="ph-line ph-' + k + '" d="' + d + '"/>' + sp.map((p) => '<circle class="ph-dot ph-' + k + '" cx="' + x(p.i).toFixed(1) + '" cy="' + y(p[k].v).toFixed(1) + '" r="4"/>').join('');
    const last = sp[sp.length - 1];
    ends.push({ k, tag, x: x(last.i) + 8, y: y(last[k].v) + 4 });
  }
  if (ends.length === 2 && Math.abs(ends[0].y - ends[1].y) < 14) {
    const mid = (ends[0].y + ends[1].y) / 2, up = ends[0].y <= ends[1].y ? 0 : 1;
    ends[up].y = mid - 7; ends[1 - up].y = mid + 7;
  }
  marks += ends.map((e) => '<text class="ph-end ph-' + e.k + '" x="' + e.x.toFixed(1) + '" y="' + e.y.toFixed(1) + '">' + e.tag + '</text>').join('');
  const all = [].concat.apply([], pts.map((p) => [p.s, p.b].filter(Boolean).map((o) => o.v)));
  wrap.querySelector('.ph-plot').innerHTML = '<svg width="' + W + '" height="' + PH_H + '" viewBox="0 0 ' + W + ' ' + PH_H + '" role="img" aria-label="Typical selling and buying price ' + esc(wrap.dataset.label) + ' per day over 30 days, between ' + esc(coin(Math.min.apply(null, all))) + ' and ' + esc(coin(Math.max.apply(null, all))) + '">' +
    '<g class="ph-axis">' + grid + axis + '</g><line class="ph-x" y1="' + g.T + '" y2="' + (PH_H - B) + '"/>' +
    marks + '<circle class="ph-hi ph-s" r="6"/><circle class="ph-hi ph-b" r="6"/></svg>';
  wrap.dataset.w = W;
}
function phDrawAll() { document.querySelectorAll('.ph-wrap').forEach((w) => { if (+w.dataset.w !== w.clientWidth) phDraw(w); }); }
// Hover layer: snap to the nearest day with a price, draw a crosshair and show both sides.
function phHover(ev) {
  const wrap = ev.target.closest && ev.target.closest('.ph-wrap');
  document.querySelectorAll('.ph-wrap.is-hover').forEach((w) => { if (w !== wrap) w.classList.remove('is-hover'); });
  if (!wrap || !wrap.querySelector('svg')) return;
  const g = phGeom(wrap), svg = wrap.querySelector('svg'), mx = ev.clientX - svg.getBoundingClientRect().left;
  const p = g.pts.reduce((best, q) => (Math.abs(g.x(q.i) - mx) < Math.abs(g.x(best.i) - mx) ? q : best));
  const px = g.x(p.i);
  svg.querySelector('.ph-x').setAttribute('x1', px); svg.querySelector('.ph-x').setAttribute('x2', px);
  for (const [k] of PH_SIDES) {
    const c = svg.querySelector('.ph-hi.ph-' + k);
    c.style.display = p[k] ? '' : 'none';
    if (p[k]) { c.setAttribute('cx', px); c.setAttribute('cy', g.y(p[k].v)); }
  }
  const line = (k, tag) => p[k] ? '<div><span class="atag ' + (k === 's' ? 'sell' : 'buy') + '">' + tag + '</span> ' + coin(p[k].v) + ' <span class="muted">· ' + p[k].n + ' post' + (p[k].n === 1 ? '' : 's') + '</span></div>' : '';
  const tip = wrap.querySelector('.ph-tip');
  tip.innerHTML = '<b>' + esc(p.day) + '</b> <span class="muted">' + esc(wrap.dataset.label) + '</span>' + line('s', 'WTS') + line('b', 'WTB');
  tip.style.left = Math.min(Math.max(px, 100), g.W - 100) + 'px';
  tip.style.top = Math.min.apply(null, [p.s, p.b].filter(Boolean).map((o) => g.y(o.v))) + 'px';
  wrap.classList.add('is-hover');
}
document.addEventListener('pointermove', phHover);
document.addEventListener('pointerdown', phHover);
window.addEventListener('resize', () => { clearTimeout(phDrawAll.t); phDrawAll.t = setTimeout(phDrawAll, 150); });

// Buyer's vs seller's market for an item over the last `days` (default 10): count the
// distinct people SELLING (WTS / bare posts) against those BUYING (WTB). More sellers
// than buyers = oversupply → price is soft / likely negotiable DOWN; more buyers =
// demand → price firm / may rise. Reads all listings (not just priced) so no-price
// WTBs still count as demand. Returns null when there's no activity in the window.
function marketPressure(name, server, days) {
  days = days || 10;
  const lc = String(name).toLowerCase();
  const cut = Date.now() - days * 864e5;
  const sellers = new Set(), buyers = new Set();
  for (const l of ((AUCTIONS && AUCTIONS.listings) || [])) {
    if (!l.item || l.item.toLowerCase() !== lc) continue;
    if (server && l.server !== server) continue;
    if (!l.seen || new Date(l.seen).getTime() < cut) continue;
    (l.intent === 'buy' ? buyers : sellers).add((l.player || '') + '|' + l.server); // bare/assumed = sell
  }
  const wts = sellers.size, wtb = buyers.size;
  if (wts + wtb === 0) return null;
  let verdict, arrow, cls;
  if (wts === wtb) { verdict = 'Balanced'; arrow = '→'; cls = 'mkt-bal'; }
  else if (wts > wtb) { verdict = 'Buyer’s'; arrow = '↓'; cls = 'mkt-buyer'; }       // oversupply → soft
  else { verdict = 'Seller’s'; arrow = '↑'; cls = 'mkt-seller'; }                     // demand → firm
  const strong = Math.max(wts, wtb) >= Math.min(wts, wtb) * 2 + 1;                              // lopsided ≥ ~2:1
  return { wts, wtb, verdict, arrow, cls, strong };
}

// Rank every auctioned item on one server by how lopsided its market is over the last
// `days` — one pass over all listings (cheaper than calling marketPressure per item).
// buyers = the biggest buyer's markets (oversupply → good time to BUY, prices soft);
// sellers = the biggest seller's markets (demand → good time to SELL, prices firm).
// Requires ≥2 on the dominant side so a single stray listing can't top the board.
function marketBoard(server, days) {
  days = days || 10;
  const cut = Date.now() - days * 864e5;
  const agg = {}; // itemLc -> { name, sellers:Set, buyers:Set }
  for (const l of ((AUCTIONS && AUCTIONS.listings) || [])) {
    if (!l.item) continue;
    if (server && l.server !== server) continue;
    if (!l.seen || new Date(l.seen).getTime() < cut) continue;
    const lc = l.item.toLowerCase();
    const e = agg[lc] || (agg[lc] = { name: l.item, sellers: new Set(), buyers: new Set() });
    (l.intent === 'buy' ? e.buyers : e.sellers).add((l.player || '') + '|' + l.server);
  }
  const rows = Object.values(agg).map((e) => ({ name: e.name, wts: e.sellers.size, wtb: e.buyers.size }));
  const buyers = rows.filter((r) => r.wts > r.wtb && r.wts >= 2)
    .sort((a, b) => (b.wts - b.wtb) - (a.wts - a.wtb) || b.wts - a.wts).slice(0, 20);
  const sellers = rows.filter((r) => r.wtb > r.wts && r.wtb >= 2)
    .sort((a, b) => (b.wtb - b.wts) - (a.wtb - a.wts) || b.wtb - a.wtb).slice(0, 20);
  return { buyers, sellers };
}

// Best known market value for an item: player trade price when we have it,
// otherwise the regular vendor sell price. { value, source: 'trade'|'vendor'|null }
function itemMarketValue(name) {
  const tv = tradeStats(name);
  if (tv) {
    const v = tv.avg7 != null ? tv.avg7
      : tv.high != null ? Math.round((tv.high + tv.low) / 2)
      : Math.round((tv.allHigh + tv.allLow) / 2);
    if (v > 0) return { value: v, source: 'trade' };
  }
  const it = itemByName[name];
  // The wiki's "Sold by" base price is the authoritative vendor (buy) price.
  const sold = it && it.wiki && it.wiki.soldBy && it.wiki.soldBy.base;
  if (sold > 0) return { value: sold, source: 'vendor' };
  const reg = regularPrice(it);
  if (reg > 0) return { value: reg, source: 'vendor' };
  return { value: 0, source: null };
}

// Biggest movers — items whose 7-day average sell price changed most vs the
// previous week. Needs sells in both windows; empty until trade data builds up.
function tradeMovers() {
  const now = Date.now();
  const out = [];
  for (const list of Object.values(TRADES)) {
    const sells = list.filter((t) => t.side === 'sell');
    const win = (a, b) => mean(trimOutliers(
      sells.filter((t) => { const d = new Date(t.date).getTime(); return d >= now - a * 864e5 && d < now - b * 864e5; }).map((t) => t.price)
    ));
    const recent = win(7, 0), prior = win(14, 7);
    if (recent == null || prior == null || prior === 0) continue;
    out.push({ name: list[0].item, recent, pct: (recent - prior) / prior });
  }
  return out.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct)).slice(0, 10);
}

// Drop-rate denominator: looted corpses (falls back to kills for old data).
const mobCorpses = (d) => (d.corpses != null ? d.corpses : (d.kills || 0));

// Mob level from wiki enrichment (parses "5" or a "5-7" range), else NaN.
const mobLevel = (d) => { const l = d.wiki && parseInt(d.wiki.level, 10); return Number.isFinite(l) ? l : NaN; };

// Fill in mob levels estimated from in-game /con colour (mob-levels.json) where the
// wiki has none, so the "best value by level" brackets can include them. Wiki wins.
function applyMobLevels(mobs, ml) {
  const est = (ml && ml.estimates) || {};
  for (const [name, d] of Object.entries(mobs || {})) {
    if (Number.isFinite(mobLevel(d))) continue;
    const e = est[name];
    if (!e || !Number.isFinite(+e.level)) continue;
    d.wiki = d.wiki || {};
    d.wiki.level = String(e.level);
    d.levelEst = e; // { level, range, confidence, from } — flags it as a con estimate
  }
}

// Expected value of one kill: coin/kill + Σ(per-corpse drop rate × item price).
function mobValuePerKill(d) {
  const corpses = mobCorpses(d);
  const coinPer = d.kills ? (d.coin || 0) / d.kills : 0;
  let loot = 0;
  if (corpses) for (const [item, n] of Object.entries(d.drops)) loot += (n / corpses) * regularPrice(itemByName[item]);
  return { coin: coinPer, loot, total: coinPer + loot };
}

// ---- Charts (dependency-free: inline SVG + CSS bars) ----

// Palette for stacked-segment charts (sunset theme + a few complementary hues).
const SEG_COLORS = ['#bd6a3e', '#5a9a82', '#e0593f', '#c98a3a', '#6fa8c7', '#b07fc9', '#d9b94a', '#7fc9a0'];

// Inline magnitude bar for ranked home tables. `disp` is pre-formatted HTML.
const barCell = (v, max, disp) => {
  const w = max > 0 && v > 0 ? Math.max(3, Math.round((v / max) * 100)) : 0;
  return '<span class="magbar"><span class="track"><span class="fill" style="width:' + w + '%"></span></span>' +
    '<span class="mag-label">' + disp + '</span></span>';
};

// Rarity × value scatter — up = more valuable (log scale), right = rarer.
// Each point links to its item; trade-priced points are tinted differently.
function scatterSvg(points) {
  const W = 360, H = 230, PAD = { l: 22, r: 14, t: 16, b: 26 };
  const pw = W - PAD.l - PAD.r, ph = H - PAD.t - PAD.b;
  const axisY = PAD.l, axisX = PAD.t + ph;
  const vals = points.map((p) => p.value);
  const lo = Math.log(Math.min.apply(null, vals)), hi = Math.log(Math.max.apply(null, vals));
  const span = hi - lo || 1;
  const clamp01 = (r) => Math.max(0, Math.min(1, r));
  // Deterministic jitter so items sharing a rate/price don't fully overlap.
  const jit = (s, amp) => { let h = 0; for (let k = 0; k < s.length; k++) h = (h * 31 + s.charCodeAt(k)) & 255; return ((h / 255) - 0.5) * 2 * amp; };
  const cx = (x) => Math.max(PAD.l, Math.min(W - PAD.r, x));
  const cy = (y) => Math.max(PAD.t, Math.min(axisX, y));
  const dots = points.map((p) => {
    const x = cx(PAD.l + (1 - clamp01(p.rate)) * pw + jit(p.i.name, 4)).toFixed(1);
    const y = cy(PAD.t + (1 - (Math.log(p.value) - lo) / span) * ph + jit(p.i.name + 'y', 4)).toFixed(1);
    const cls = 'pt' + (p.source === 'trade' ? ' trade' : '');
    const tip = esc(p.i.name) + ' — ' + coin(p.value) + ' · ' + Math.round(clamp01(p.rate) * 100) + '% drop';
    return '<a href="#/item/' + encodeURIComponent(p.i.id) + '" aria-label="' + tip + '">' +
      '<circle class="' + cls + '" cx="' + x + '" cy="' + y + '" r="3.6" data-tip="' + tip + '"></circle></a>';
  }).join('');
  const frame =
    '<line class="axis" x1="' + PAD.l + '" y1="' + axisX + '" x2="' + (W - PAD.r) + '" y2="' + axisX + '"/>' +
    '<line class="axis" x1="' + axisY + '" y1="' + PAD.t + '" x2="' + axisY + '" y2="' + axisX + '"/>';
  const guides =
    '<line class="guide" x1="' + (PAD.l + pw / 2) + '" y1="' + PAD.t + '" x2="' + (PAD.l + pw / 2) + '" y2="' + axisX + '"/>' +
    '<line class="guide" x1="' + PAD.l + '" y1="' + (PAD.t + ph / 2) + '" x2="' + (W - PAD.r) + '" y2="' + (PAD.t + ph / 2) + '"/>';
  const labels =
    '<text class="axlabel" x="' + (PAD.l + pw / 2) + '" y="' + (H - 4) + '" text-anchor="middle">common ← drop chance → rare</text>' +
    '<text class="axlabel" transform="rotate(-90 9 ' + (PAD.t + ph / 2) + ')" x="9" y="' + (PAD.t + ph / 2) + '" text-anchor="middle">value →</text>' +
    '<text class="qlabel" x="' + (W - PAD.r - 2) + '" y="' + (PAD.t + 9) + '" text-anchor="end">★ rare &amp; valuable</text>';
  return '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="Item rarity versus value scatter plot">' +
    guides + frame + labels + dots + '</svg>';
}

// Average price players SELL an item for (WTS trades) — the realistic resale value.
// ---- Views ----

function renderHome() {
  const items = DATA.items;
  const mobs = Object.entries(DATA.mobs);
  const withVendor = items.filter((i) => i.prices.length).length;

  // Valuable crafting materials — harvestable things ranked by sell value, then
  // by how much you've gathered (ties gathering to economy)
  const resources = Object.keys(DATA.harvest)
    .map((r) => { const mv = itemMarketValue(r); return { name: r, value: mv.value, source: mv.source, n: DATA.harvest[r] }; })
    .sort((a, b) => b.value - a.value || b.n - a.n).slice(0, 12);

  // Table gets inline magnitude bars (value scaled to the leader in the list).
  const maxRes = resources.reduce((m, r) => Math.max(m, r.value || 0), 0);

  const resRows = resources.map((r) => '<tr><td>' + (nameToId[r.name] ? itemLink(nameToId[r.name], r.name) : esc(r.name)) +
    (r.source === 'trade' ? ' <span class="tag good">trade</span>' : '') +
    '</td><td class="num">' + (r.value
      ? barCell(r.value, maxRes, '<span class="coin">' + coin(r.value) + '</span>')
      : '<span class="sample">' + r.n + '× gathered</span>') + '</td></tr>').join('');

  // Most valuable by level bracket — needs both a wiki level and a value.
  const BRACKET = 10;
  const byBracket = {};
  mobs.forEach(([m, d]) => {
    const lvl = mobLevel(d), v = mobValuePerKill(d).total;
    if (!Number.isFinite(lvl) || v <= 0) return;
    const start = Math.floor((lvl - 1) / BRACKET) * BRACKET + 1; // 1-10→1, 11-20→11
    (byBracket[start] = byBracket[start] || []).push({ m, lvl, v, est: d.levelEst });
  });
  const bracketKeys = Object.keys(byBracket).map(Number).sort((a, b) => a - b);
  const unleveled = mobs.filter(([, d]) => mobValuePerKill(d).total > 0 && !Number.isFinite(mobLevel(d))).length;
  const bracketCols = bracketKeys.map((start) => {
    const list = byBracket[start].sort((a, b) => b.v - a.v).slice(0, 8);
    const max = list[0].v;
    return '<div><h3 class="bracket">Lv ' + start + '–' + (start + BRACKET - 1) + '</h3><div class="card"><table><tbody>' +
      list.map((x) => '<tr><td>' + mobLink(x.m) + ' <span class="sample' + (x.est ? ' est' : '') + '"' +
        (x.est ? ' title="Estimated from in-game /con — ' + esc(x.est.from || '') + (x.est.confidence ? ', ' + esc(x.est.confidence) + ' confidence' : '') + '">~L' + esc(x.est.range || x.lvl) : '>L' + x.lvl) + '</span></td><td class="num">' +
        barCell(x.v, max, '<span class="coin">' + coin(x.v) + '</span>') + '</td></tr>').join('') +
      '</tbody></table></div></div>';
  }).join('');
  const hasEstLevel = bracketKeys.some((k) => byBracket[k].some((x) => x.est));
  const bracketSection = bracketKeys.length
    ? '<h2>Best value by level <span class="tag warn" title="Drop rates logged during closed beta, before Early Access began on Oct 9 2026">Beta data</span></h2><p class="sub">Top value/kill in each level band (level from the wiki).' +
      (hasEstLevel ? ' A <span class="est">~</span> level is estimated from in-game /con (rough, may change).' : '') +
      (unleveled ? ' ' + unleveled + ' valuable mob' + (unleveled === 1 ? '' : 's') + ' not shown — no wiki level yet.' : '') + '</p>' +
      '<div class="col2">' + bracketCols + '</div>'
    : '';

  // Zone maps — quick-jump grid (the flagship). Non-"coming soon" zones link to their map.
  const zones = ((MAPS && MAPS.zones) || []).filter((z) => !z.comingSoon);
  const mapGrid = zones.length
    ? '<div class="map-grid">' + zones.map((z) => '<a class="map-chip" href="#/map/' + encodeURIComponent(z.name) + '">' + esc(z.name) + '</a>').join('') + '</div>'
    : '<p class="sub">No maps yet.</p>';

  $('content').innerHTML =
    '<div class="home-intro">' +
      '<h1>MnMdb — Monsters &amp; Memories maps, market &amp; database</h1>' +
      '<p class="sub">Zone maps, live auction prices, drop rates and item stats — from the community and the ' +
        '<a href="https://github.com/Boisteroux/mnm-tools">companion app</a>. Search above to find any item, mob or zone.</p>' +
      '<div class="stat-row">' +
        stat(items.length, 'items') + stat(mobs.length, 'mobs') +
        stat(zones.length, 'zone maps') + stat('…', 'live listings', 'home-stat-live') +
      '</div>' +
    '</div>' +
    '<h2>🗺 Zone maps <a class="h2-link" href="#/maps">see all maps →</a></h2>' + mapGrid +
    '<h2>💰 Live market</h2>' +
    '<div id="home-market"><p class="sub">Loading the live market…</p></div>' +
    bracketSection +
    '<h2>🧪 Valuable Crafting Materials</h2><p class="sub">Gathered &amp; crafting materials ranked by market value.</p><div class="card"><table><tbody>' +
      (resRows || '<tr><td class="muted">No resources yet.</td></tr>') + '</tbody></table></div>' +
    '<div class="note">Drop rates and mob values are observational — from real play, and sharpen as more data is collected. ' +
      'Auction prices are OCR-read from the community LiveMNM stream.</div>';

  fillHomeMarket();
  wireScatter();
}

// Cursor-following tooltip for the rarity × value scatter (the dots are tiny, so
// a hover label saves a trip to each item page just to see what's what).
function wireScatter() {
  const box = document.querySelector('.scatter');
  if (!box) return;
  const tip = box.querySelector('.scatter-tip');
  if (!tip) return;
  box.addEventListener('mousemove', (e) => {
    const dot = e.target.closest && e.target.closest('.pt');
    if (!dot) { tip.hidden = true; return; }
    tip.innerHTML = dot.getAttribute('data-tip') || '';
    tip.hidden = false;
    const r = box.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    tip.style.left = Math.max(4, Math.min(x + 12, box.clientWidth - tip.offsetWidth - 4)) + 'px';
    tip.style.top = Math.max(4, Math.min(y + 12, box.clientHeight - tip.offsetHeight - 4)) + 'px';
  });
  box.addEventListener('mouseleave', () => { tip.hidden = true; });
}

const stat = (n, l, id) => '<div class="stat"><div class="num"' + (id ? ' id="' + id + '"' : '') + '>' + n + '</div><div class="lbl">' + l + '</div></div>';

// Load the auction feed once (shared with the Auction House page's AUCTIONS cache).
async function loadAuctionsData() {
  if (!AUCTIONS) { try { AUCTIONS = await (await fetch('./auctions.json?v=' + aucCacheV())).json(); } catch { AUCTIONS = { listings: [], requests: [], stats: {}, generatedAt: null }; } }
  return AUCTIONS;
}
// Home "Live market" section — biggest cross-server price gaps + crafting demand, filled async.
async function fillHomeMarket() {
  const box = $('home-market'); if (!box) return;
  const A = await loadAuctionsData();
  const live = $('home-stat-live'); if (live) live.textContent = A.listings.length;
  // Most-listed priced items on the live server: distinct sellers, with their typical ask.
  const pm = {};
  for (const l of A.listings) {
    if (l.price == null || l.intent === 'buy') continue;
    const m = pm[l.item] = pm[l.item] || { sellers: new Set(), prices: [] };
    m.sellers.add(l.player); m.prices.push(listingUnit(l));
  }
  // Median ask after the usual outlier fence, so one misread price can't be the headline.
  const busy = Object.entries(pm).map(([item, m]) => ({ item, n: m.sellers.size, low: tmMedian(trimOutliers(m.prices)) }))
    .sort((a, b) => b.n - a.n || a.item.localeCompare(b.item)).slice(0, 6);
  const busyRows = busy.length
    ? '<div class="card"><table><thead><tr><th>Item</th><th class="num">Sellers</th><th class="num">Typical</th></tr></thead><tbody>' +
      busy.map((g) => { const st = stackSize(g.item); return '<tr><td>' + itemLink(g.item, g.item) + '</td><td class="num">' + g.n + '</td><td class="num coin">' + (st ? coin(g.low * st) + '<span class="muted">/stack</span>' : coin(g.low)) + '</td></tr>'; }).join('') +
      '</tbody></table></div>'
    : '<p class="sub">No priced listings yet.</p>';
  const reqs = (A.requests || []).slice(-10).reverse();
  const reqHtml = reqs.length
    ? '<div class="ticker">' + reqs.map((r) => {
        const w = [r.plus && r.plus.length ? '+' + r.plus.join('/') : '', (r.stats || []).join('/'), r.category].filter(Boolean).join(' ') || r.text;
        return '<span class="chip">' + esc(w) + ' <span class="sample">' + esc(r.server) + '</span></span>';
      }).join('') + '</div>'
    : '<p class="sub">No open requests right now.</p>';
  box.innerHTML =
    '<p class="sub">' + A.listings.length + ' listings on ' + AUC_SERVER + ' (the server the LiveMNM stream shows)' +
      (A.generatedAt ? ' · updated ' + esc(new Date(A.generatedAt).toLocaleString()) : '') + '</p>' +
    '<div class="col2"><div><h3 class="bracket">Most listed on ' + AUC_SERVER + '</h3>' + busyRows + '</div>' +
    '<div><h3 class="bracket">🛠 Crafting demand</h3>' + reqHtml + '</div></div>';
}

// ---- Similar items -------------------------------------------------------------
// Other gear for the same slot, found four ways (closest match, easier to get,
// upgrades, on the market). "Power" is one rough number for how much an item gives,
// so items can be compared: 1 AC = 1 stat point = 5 HP/mana = 2 resist points.
const SIM_KEY = 'mnmdb-similar';
const SIM_MODES = [
  ['close', 'Closest match', 'Same slot, the most alike in which stats it gives and how much.'],
  ['easy', 'Easier to get', 'At least 70% as strong, from the lowest-level source first. Vendor and crafted items count as easy.'],
  ['up', 'Upgrades', 'Stronger items that give the same kind of stats, the next step up first (up to twice as strong).'],
  ['market', 'On the market', 'Similar items players have traded, cheapest first.'],
];
const simSum = (o) => Object.values(o || {}).reduce((a, b) => a + (+b || 0), 0);
const simPower = (w) => (w.ac || 0) + (w.hp || 0) / 5 + (w.mana || 0) / 5 + simSum(w.stats) + simSum(w.resists) / 2 +
  (w.hpRegen || 0) * 2 + (w.manaRegen || 0) * 2 + (w.haste || 0) / 2;
const simVec = (w) => {
  const v = { AC: w.ac || 0, HP: (w.hp || 0) / 5, MANA: (w.mana || 0) / 5 };
  for (const [k, x] of Object.entries(w.stats || {})) v[k] = +x || 0;
  for (const [k, x] of Object.entries(w.resists || {})) v['r' + k] = (+x || 0) / 2;
  return v;
};
const simCos = (a, b) => {
  let d = 0, na = 0, nb = 0;
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const x = a[k] || 0, y = b[k] || 0; d += x * y; na += x * x; nb += y * y; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
};
const simStatsText = (w) => {
  const b = [];
  if (w.ac) b.push('AC ' + w.ac);
  if (w.hp) b.push('HP ' + w.hp);
  if (w.mana) b.push('Mana ' + w.mana);
  for (const [k, x] of Object.entries(w.stats || {})) if (x) b.push(k + ' ' + (x > 0 ? '+' : '') + x);
  const r = Object.entries(w.resists || {}).filter(([, x]) => x);
  if (r.length) b.push(r.map(([k, x]) => k + ' ' + x).join(' '));
  if (w.effect) b.push('effect');
  return b.join(' · ');
};
// Every stat that differs from the item you're looking at: green = this one gives
// more, red = less. Stats in a fixed order so rows line up by eye.
const SIM_ORDER = ['AC', 'HP', 'Mana', 'STR', 'STA', 'AGI', 'DEX', 'WIS', 'INT', 'CHA'];
function simFlat(w) {
  const o = { AC: w.ac || 0, HP: w.hp || 0, Mana: w.mana || 0 };
  for (const [k, x] of Object.entries(w.stats || {})) o[k] = (o[k] || 0) + (+x || 0);
  for (const [k, x] of Object.entries(w.resists || {})) o[k] = (o[k] || 0) + (+x || 0);
  if (w.hpRegen) o['HP regen'] = w.hpRegen;
  if (w.manaRegen) o['Mana regen'] = w.manaRegen;
  if (w.haste) o.Haste = w.haste;
  return o;
}
function simDiffHtml(base, other) {
  const a = simFlat(base), b = simFlat(other);
  const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .sort((x, y) => (SIM_ORDER.indexOf(x) + 1 || 99) - (SIM_ORDER.indexOf(y) + 1 || 99));
  const bits = [];
  for (const k of keys) {
    const d = (b[k] || 0) - (a[k] || 0);
    if (!d) continue;
    bits.push('<span class="sim-d ' + (d > 0 ? 'up' : 'dn') + '">' + (d > 0 ? '+' : '−') + Math.abs(d) + ' ' + esc(k) + '</span>');
  }
  if (!!base.effect !== !!other.effect) bits.push('<span class="sim-d fx">' + (other.effect ? '+ effect' : 'no effect') + '</span>');
  return bits.length ? bits.join(' ') : '<span class="muted">same stats</span>';
}
// How you get it, plus a rough effort number for sorting (lower = easier).
function simSource(i) {
  const w = i.wiki || {};
  const lvl = itemMinDropperLevel(i);
  const from = (w.from || []).slice(0, 2);
  const crafted = !!(recipesByResult[i.name.toLowerCase()] || []).length;
  const sold = w.soldBy && w.soldBy.base != null;
  const parts = [];
  if (sold) parts.push('Vendor, ' + coin(w.soldBy.base));
  if (crafted) parts.push('Crafted');
  if (from.length) parts.push(from.map(sourceLink).join(', ') + (lvl != null ? ' <span class="tag">L' + lvl + '</span>' : ''));
  const effort = sold || crafted ? 0 : lvl != null ? lvl : 999;
  return { html: parts.join(' · ') || '<span class="muted">unknown</span>', effort };
}
function simFind(it, mode, cls) {
  const T = it.wiki || {};
  const tp = simPower(T), tv = simVec(T);
  const out = [];
  for (const i of DATA.items) {
    const w = i.wiki;
    if (i === it || !w || w.slot !== T.slot || isUnreleased(i.name) || !bisClassFits(w, cls)) continue;
    const p = simPower(w); if (!p) continue;
    const ratio = p / tp, like = simCos(tv, simVec(w));
    const r = { i, ratio, like, src: simSource(i), price: itemMarketValue(i.name) };
    if (mode === 'close') { if (ratio < 0.5 || ratio > 1.5) continue; r.sort = -(like * 0.7 + (1 - Math.abs(1 - ratio)) * 0.3); }
    else if (mode === 'easy') { if (ratio < 0.7 || like < 0.5 || r.src.effort === 999) continue; r.sort = r.src.effort - like; }
    else if (mode === 'up') { if (ratio < 1.05 || ratio > 2 || like < 0.6) continue; r.sort = ratio - like / 2; }
    else { if (ratio < 0.5 || ratio > 1.5 || like < 0.4 || r.price.source !== 'trade') continue; r.sort = r.price.value; }
    out.push(r);
  }
  return out.sort((a, b) => a.sort - b.sort).slice(0, 10);
}
function simState() {
  let st = {}; try { st = JSON.parse(localStorage.getItem(SIM_KEY) || '{}'); } catch {}
  return { mode: SIM_MODES.some((m) => m[0] === st.mode) ? st.mode : 'close', cls: MNM_CLASSES.includes(st.cls) ? st.cls : '' };
}
function similarSection(it) {
  const w = it.wiki || {};
  if (!w.slot || !simPower(w)) return '';
  return '<h2>Similar items</h2><div class="card sim">' +
    '<div class="sim-bar"><div class="sim-modes">' +
    SIM_MODES.map(([k, label]) => '<button type="button" class="toggle-btn" data-sim="' + k + '">' + label + '</button>').join('') +
    '</div><label class="sim-cls">Class <select id="sim-class"><option value="">Any</option>' +
    MNM_CLASSES.map((c) => '<option>' + c + '</option>').join('') + '</select></label></div>' +
    '<p class="note" id="sim-note"></p><div id="sim-list"></div>' +
    '<p class="note">Strength is a rough score: 1 AC = 1 stat point = 5 HP or mana = 2 resist points. Effects aren’t counted.</p></div>';
}
function wireSimilar(it) {
  const box = $('sim-list'); if (!box) return;
  const st = simState();
  const paint = () => {
    try { localStorage.setItem(SIM_KEY, JSON.stringify(st)); } catch {}
    document.querySelectorAll('[data-sim]').forEach((b) => b.classList.toggle('is-on', b.dataset.sim === st.mode));
    $('sim-class').value = st.cls;
    $('sim-note').textContent = SIM_MODES.find((m) => m[0] === st.mode)[2];
    const rows = simFind(it, st.mode, st.cls);
    box.innerHTML = rows.length
      ? '<table><thead><tr><th>Item</th><th>Compared with this</th><th class="num">Strength</th><th>How to get it</th><th class="num">Price</th></tr></thead><tbody>' +
        rows.map((r) => {
          const fl = r.i.wiki.flags || [];
          return '<tr><td>' + itemLink(r.i.id, r.i.name) + (fl.includes('NO DROP') ? ' <span class="tag warn" title="Can’t be traded">NO DROP</span>' : '') + '</td>' +
            '<td class="sim-diff" title="' + esc('Gives: ' + simStatsText(r.i.wiki)) + '">' + simDiffHtml(it.wiki, r.i.wiki) + '</td>' +
            '<td class="num">' + Math.round(r.ratio * 100) + '%</td>' +
            '<td>' + r.src.html + '</td>' +
            '<td class="num">' + (r.price.value ? coin(r.price.value) + (r.price.source === 'vendor' ? ' <span class="sample">vendor</span>' : '') : '<span class="sample">—</span>') + '</td></tr>';
        }).join('') + '</tbody></table>'
      : '<p class="sub">Nothing found this way' + (st.cls ? ' for ' + st.cls : '') + '.</p>';
  };
  document.querySelectorAll('[data-sim]').forEach((b) => b.addEventListener('click', () => { st.mode = b.dataset.sim; paint(); }));
  $('sim-class').addEventListener('change', (e) => { st.cls = e.target.value; paint(); });
  paint();
}

function renderItem(id) {
  const it = DATA.items.find((i) => i.id === id) || DATA.items.find((i) => i.name === id)
    || DATA.items.find((i) => i.gameId === id); // keep old hash-based URLs working
  if (!it) return notFound('item', id);

  const sections = [];
  const w = it.wiki || {};

  // Stats — wiki stats + your harvest tally + sell price, all in one block
  {
    const rows = [];
    const add = (k, v) => {
      if (v != null && v !== '') rows.push('<tr><td class="muted" style="width:140px">' + k + '</td><td>' + v + '</td></tr>');
    };
    add('Type', [...(w.categories || []).map(esc), ...(w.tradeskills || []).map(tradeskillLink),
      ...(w.harvestedBy ? [esc(w.harvestedBy)] : [])].join(', '));
    if (w.flags && w.flags.length) add('Flags', w.flags.map((f) => '<span class="tag good">' + esc(f) + '</span>').join(' '));
    if (w.effect) {
      const e = w.effect, tag = e.trigger ? ' <span class="tag good">' + esc(e.trigger) + '</span>' : '';
      const extra = [e.castTime ? 'Cast ' + esc(e.castTime) : '', e.level ? 'Lvl ' + e.level : ''].filter(Boolean).join(' · ');
      add('Effect', '<strong>' + esc(e.name) + '</strong>' + tag + (extra ? ' <span class="muted">(' + extra + ')</span>' : '') + effectDescHTML(e));
    }
    add('Slot', esc(slotLabel(w)) + (w.handed ? ' (' + esc(w.handed) + ')' : ''));
    add('Weapon DMG', w.dmg);
    add('Attack delay', w.delay);
    add('DMG/Delay ratio', weaponRatio(w) != null ? ratioStr(weaponRatio(w)) : null);
    add('Skill', esc(w.skill || '') + (weaponType(w) ? ' <span class="muted">(' + esc(weaponType(w)) + ')</span>' : ''));
    add('AC', w.ac);
    const sb = Object.entries(w.stats || {}).map(([k, v]) => k + ' ' + (v > 0 ? '+' : '') + v);
    if (sb.length) add('Attributes', sb.join('  ·  '));
    if (w.hp != null) add('HP', (w.hp > 0 ? '+' : '') + w.hp);
    if (w.mana != null) add('Mana', (w.mana > 0 ? '+' : '') + w.mana);
    if (w.hpRegen != null) add('HP regen', (w.hpRegen > 0 ? '+' : '') + w.hpRegen);
    if (w.manaRegen != null) add('Mana regen', (w.manaRegen > 0 ? '+' : '') + w.manaRegen);
    if (w.haste != null) add('Haste', (w.haste > 0 ? '+' : '') + w.haste);
    const rs = Object.entries(w.resists || {}).map(([k, v]) => k + ' ' + (v > 0 ? '+' : '') + v);
    if (rs.length) add('Resistances', rs.join('  ·  '));
    if (w.container) add('Holds', w.container.capacity + ' slots' + (w.container.maxSize ? '  ·  ' + esc(w.container.maxSize) + ' max item size' : '') + (w.container.weightReduction ? '  ·  ' + w.container.weightReduction + '% weight reduction' : ''));
    add('Weight', w.weight);
    add('Size', esc(w.size || ''));
    add('Class', esc(w.class || ''));
    add('Race', esc(w.race || ''));
    if (it.harvested > 0) add('Harvested', it.harvested + '×');
    // Vendor Value = the regular (best) vendor sell price; this replaces the old
    // separate "Vendor value" section (and we no longer surface a shady-vendor price).
    if (it.prices.length) add('Vendor Value', coin(regularPrice(it)));
    if (rows.length) {
      sections.push('<h2>Stats</h2><div class="card"><table><tbody>' + rows.join('') + '</tbody></table></div>');
    }
  }

  // Crafting — if this item can be made, show how (with profit margin).
  {
    const crafts = recipesByResult[it.name.toLowerCase()] || [];
    if (crafts.length) sections.push('<h2>How to craft</h2>' + recipeTable(crafts, true) + marginNote);
  }

  // Dropped by — one list combining observed mobs (corpse drop rate) and gathering
  // nodes (harvest yield rate), plus any wiki-listed sources without a rate. A node
  // "drops" its yields, so we treat its harvest rate as the drop rate.
  const dropRows = [];
  const seenSrc = new Set();
  it.droppedBy.forEach((d) => { seenSrc.add(d.mob); dropRows.push(d); });
  const obs = (resNodes[it.name] || [])[0]; // observed harvest rate (from a specific cluster)
  const obsNodes = obs ? harvestWikiNodes[obs.node] : null; // which node names that rate applies to
  let anyRate = false;
  (w.from || []).forEach((s) => {
    const isNode = !!NODES[s] || isNodeName(s);
    const key = isNode ? collapseNode(s) : s; // merge rich/regular tiers into one row
    if (seenSrc.has(key)) return;
    seenSrc.add(key);
    // Only show the observed rate next to the node it was actually measured at; a
    // gem that also drops elsewhere shows "—" for those other nodes.
    if (isNode && obs && obsNodes && obsNodes.has(key)) {
      dropRows.push({ mob: key, rate: obs.rate, drops: obs.count, corpses: obs.pulls, node: true }); anyRate = true;
    } else dropRows.push({ mob: key, rate: null, node: isNode });
  });
  const eaRows = ((EA_ITEMS[it.name] || {}).droppedBy || []);
  if (dropRows.length || eaRows.length) {
    const dropTable = (rows) => '<div class="card"><table><thead><tr><th>Source</th><th class="num">Drop rate</th></tr></thead><tbody>' +
      rows.map((r) => '<tr><td>' + (r.node ? nodeLink(r.mob) + ' <span class="sample">node</span>' : sourceLink(r.mob)) + '</td><td class="num">' +
        (r.rate == null ? '<span class="sample">—</span>'
          : r.node ? harvestRateCell(r.rate, r.drops, r.corpses) : rateCell(r.rate, r.drops, r.corpses)) + '</td></tr>').join('') +
      '</tbody></table></div>';
    // Era blocks only when there is logged data to attribute; an item known purely from
    // wiki-listed sources (no rates from either era) keeps the plain single table.
    const hasBeta = it.droppedBy.length > 0 || anyRate;
    const eras = hasBeta || eaRows.length > 0;
    sections.push('<h2>Dropped by</h2>' +
      (eras ? eraHead('ea') + (eaRows.length ? dropTable(eaRows) : EA_EMPTY) : '') +
      (dropRows.length ? (eras && hasBeta ? eraHead('beta') : eras ? '<h3 class="era-h">Other listed sources</h3>' : '') + dropTable(dropRows) : '') +
      (anyRate ? '<div class="note">Node drop rates are observed <b>per harvest</b> and combined across a node’s tiers (regular + rich) — the game log records what dropped, not which node. Click a node for its full table.</div>' : ''));
  }

  // Player trade value — the live market (Trem): 30-day high/low, 10-day average, and
  // a buyer's/seller's market read, plus the beta reference price while it still applies.
  {
    const logged = 'Read from live player auctions on the <a href="https://www.twitch.tv/livemnm" target="_blank" rel="noopener">LiveMNM stream</a>, which shows the ' + AUC_SERVER + ' server — other servers will price differently.';
    // The 4th block: buyer's vs seller's market (WTB vs WTS in the last 10 days).
    const pressureBox = (server) => {
      const mp = marketPressure(it.name, server, 10);
      return '<div class="vbox"><div class="vlbl">Market (10d)</div>' +
        (mp
          ? '<a class="vval mkt-link ' + mp.cls + '" href="#/market" title="' + mp.wts + ' selling vs ' + mp.wtb + ' buying — last 10 days · see the full board">' + mp.arrow + ' ' + esc(mp.verdict) + (mp.strong ? '*' : '') + '</a>' +
            '<div class="mkt-sub">' + mp.wts + ' selling · ' + mp.wtb + ' buying</div>'
          : '<div class="vval sample">—</div>') + '</div>';
    };
    // Bulk tradeskill materials trade by the stack: show the stack price, with each underneath.
    const stack = stackSize(it.name);
    const val = (x) => !stack ? coin(x) : coin(x * stack) + '<span class="per">/stack</span><div class="mkt-sub">' + coin(x) + ' each</div>';
    const span = (a, b) => !stack ? coin(a) + (b !== a ? '–' + coin(b) : '') : coin(a * stack) + (b !== a ? '–' + coin(b * stack) : '') + ' a stack';
    const stackNote = stack ? '<div class="note">Tradeskill material — priced per <b>stack of ' + stack + '</b>, as players trade it (a bare “2s” means 2s a stack).</div>' : '';
    // One market's summary card (or a muted line when there's no priced data for it).
    const marketBox = (label, tv, server) => {
      if (tv && tv.n30) {
        return '<div class="mkt"><div class="mkt-h">' + label + '</div><div class="vendor-summary">' +
          // The 10-day average leads, highlighted: it's the price most people come for.
          '<div class="vbox vbox-hero"><div class="vlbl">10-day avg</div><div class="vval">' + (tv.avg10 != null ? val(tv.avg10) : '<span class="sample">no recent</span>') + '</div></div>' +
          '<div class="vbox"><div class="vlbl">30-day high</div><div class="vval">' + val(tv.high) + '</div></div>' +
          '<div class="vbox"><div class="vlbl">30-day low</div><div class="vval">' + val(tv.low) + '</div></div>' +
          pressureBox(server) +
          '</div><div class="note">' + tv.n30 + ' sale' + (tv.n30 === 1 ? '' : 's') + ' in 30d' + (tv.n10 ? ' (' + tv.n10 + ' in 10d)' : '') +
          (tv.trimmed ? ' · ' + tv.trimmed + ' outlier' + (tv.trimmed === 1 ? '' : 's') + ' excluded' : '') + '</div></div>';
      }
      // No priced sales in the 30-day window — still show the market read if there's activity.
      const mp = marketPressure(it.name, server, 10);
      const older = tv ? 'Last sold ' + span(tv.allLow, tv.allHigh) + ' (older than 30d)' : 'No sales seen yet';
      return '<div class="mkt"><div class="mkt-h">' + label + '</div>' +
        (mp ? '<div class="vendor-summary">' + pressureBox(server) + '</div>' : '') +
        '<div class="note sample">' + older + '</div></div>';
    };
    const live = tradeStats(it.name, AUC_SERVER);
    const anyActivity = live || marketPressure(it.name, AUC_SERVER, 10);
    // Beta reference: what this sold for before Early Access. A separate, labelled card —
    // never blended into the live numbers — that retires once the live market has its
    // own handful of sales for this item (or at BETA_REF_UNTIL, whichever is first).
    const beta = BETA[it.name.toLowerCase()];
    const showBeta = beta && Date.now() < BETA_REF_UNTIL && !(live && live.n30 >= BETA_REF_MIN_LIVE);
    const betaCell = (label, b) => !b ? '' : '<div class="vbox"><div class="vlbl">' + label + '</div><div class="vval">' + val(b.mid) + '</div>' +
      '<div class="mkt-sub">' + (b.low === b.high ? '' : span(b.low, b.high) + ' · ') + b.n + ' sale' + (b.n === 1 ? '' : 's') + '</div></div>';
    const betaBox = !showBeta ? '' : '<div class="mkt mkt-beta"><div class="mkt-h">Beta price <span class="tag warn">reference</span></div>' +
      '<div class="vendor-summary">' + betaCell('PvE · typical', beta.PvE) + betaCell('PvP · typical', beta.PvP) + '</div>' +
      '<div class="note sample">From closed-beta auctions (Jul–Oct 2026), before Early Access. The live economy is new, so treat this as a rough guide; it drops away once ' + AUC_SERVER + ' has enough sales of its own.</div></div>';
    // The listings behind those numbers: a link from the card to the Auctions page
    // filtered to this item, and the most recent few shown right here.
    const posts = ((AUCTIONS && AUCTIONS.listings) || [])
      .filter((l) => l.server === AUC_SERVER && l.item.toLowerCase() === it.name.toLowerCase())
      .sort((a, b) => (b.seen || '').localeCompare(a.seen || ''));
    const aucHref = '#/auctions/' + encodeURIComponent(it.name);
    const nBuying = posts.filter((l) => l.intent === 'buy').length;
    const liveLabel = AUC_SERVER + (posts.length ? ' <a class="mkt-more" href="' + aucHref + '">see the ' + posts.length + ' listing' + (posts.length === 1 ? '' : 's') + ' →</a>' : '') +
      (nBuying ? ' <a class="mkt-more" href="' + aucHref + '?side=buy">' + nBuying + ' buy offer' + (nBuying === 1 ? '' : 's') + ' →</a>' : '');
    const POSTS_SHOWN = 12;
    const postsTable = !posts.length ? '' :
      '<h3 class="era-h">Recent ' + AUC_SERVER + ' listings</h3>' +
      '<div class="card"><table class="auc"><tbody>' + posts.slice(0, POSTS_SHOWN).map((l) =>
        '<tr' + (l.price == null ? ' class="noprice"' : '') + '><td class="at">' + aucTag(l.intent) + '</td>' +
        '<td class="ap">' + aucPriceDisplay(l) + (l.qty ? ' <span class="muted">×' + l.qty + '</span>' : '') + '</td>' +
        '<td class="muted">' + esc(l.player) + '</td>' +
        '<td class="aw muted" title="' + esc(aucTime(l.seen)) + '">' + esc(aucAgo(l.seen)) + '</td></tr>').join('') +
      '</tbody></table></div>' +
      (posts.length > POSTS_SHOWN ? '<p class="sub"><a href="' + aucHref + '">All ' + posts.length + ' listings on the Auctions page →</a></p>' : '');
    let body;
    if (anyActivity || betaBox) {
      body = '<div class="mkt-cols">' + marketBox(liveLabel, live, AUC_SERVER) + betaBox + '</div>' +
        priceHistoryHtml(it.name, AUC_SERVER, stack) + postsTable + stackNote +
        '<div class="note">' + logged + ' <b>Market</b> compares people selling (WTS) vs buying (WTB) over 10 days — “Buyer’s ↓” means oversupply (price may be soft), “Seller’s ↑” means demand (price firm); * = strongly one-sided.</div>';
    } else {
      body = '<div class="note">No player auctions seen for this item yet. ' + logged + '</div>';
    }
    sections.push('<h2>Player trade value</h2>' + body);
  }

  // Sold by — where you can BUY this item: wiki base/shady price + the vendors who stock it
  const sellers = vendorsSelling[it.name] || [];
  if ((w.soldBy && (w.soldBy.base != null || w.soldBy.shady != null)) || sellers.length) {
    const sb = w.soldBy || {};
    const boxes = (sb.base != null || sb.shady != null) ? '<div class="vendor-summary">' +
      (sb.base != null ? '<div class="vbox"><div class="vlbl">Base price</div><div class="vval">' + coin(sb.base) + '</div></div>' : '') +
      (sb.shady != null ? '<div class="vbox warnbox"><div class="vlbl">Shady price</div><div class="vval">' + coin(sb.shady) + '</div></div>' : '') +
      '</div>' : '';
    let listHtml;
    if (sellers.length) {
      listHtml = '<div class="card"><table><tbody>' + sellers.map((v) =>
        '<tr><td>' + vendorLink(v.name) + '</td><td class="sample">' + esc(v.zone || '') + '</td></tr>').join('') + '</tbody></table></div>';
    } else {
      const vlist = (sb.vendors || []).map((v) => DATA.mobs[v] ? mobLink(v) : (v.match(/^(a|an) /i) ? esc(v) : zoneLink(v))).join(', ');
      listHtml = vlist ? '<div class="note">Vendors: ' + vlist + '</div>' : '';
    }
    sections.push('<h2>Sold by</h2>' + boxes + listHtml +
      (sb.base != null ? '<div class="note">Base = regular vendor price; shady vendors charge more.</div>' : ''));
  }

  // Sold to — vendors that would buy this item (approximate, from their buy categories)
  const buyers = vendorsBuying(it);
  if (buyers.length) {
    sections.push('<h2>Sold to</h2><div class="card"><table><tbody>' +
      buyers.map((v) => '<tr><td>' + vendorLink(v.name) + '</td><td class="sample">' + esc(v.zone || '') +
        (v.matched ? ' · buys ' + esc(v.matched) : '') + '</td></tr>').join('') +
      '</tbody></table></div><div class="note">Matched on each vendor’s stated buy categories — approximate.</div>');
  }

  // Found / gathered in — observed zones plus the wiki's listed zones
  const zoneSet = [...new Set([...(it.zones || []), ...(w.wikiZones || [])])];
  if (zoneSet.length) {
    const heading = it.harvested > 0 ? 'Gathered in' : 'Found in';
    sections.push('<h2>' + heading + '</h2><div class="card"><table><tbody>' +
      zoneSet.map((z) => '<tr><td>' + zoneLink(z) + '</td></tr>').join('') + '</tbody></table></div>');
  }

  if (!sections.length) {
    sections.push('<p class="muted">No drop, harvest, or vendor data recorded for this item yet. ' +
      'It\'ll fill in as more is collected.</p>');
  }
  sections.push(similarSection(it));

  const icon = w.icon ? '<img class="entity-icon" src="' + w.icon + '" alt="" /> ' : '';
  const wikiLine = wikiLinks((it.wiki && it.wiki.hasPage) ? wikiUrl(it.name) : null, 'items', it.name);

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › item</div>' +
    '<h1>' + icon + esc(it.name) + unreleasedTag(it.name) + '</h1>' +
    wikiLine +
    sections.join('');
  wireSimilar(it);
}

// Market overview: the most lopsided buyer's / seller's markets right now, per server.
// Reached by clicking the "Buyer’s ↓ / Seller’s ↑" read on any item page.
function renderMarket(arg) {
  const server = AUC_SERVER; // one live market since Early Access (old #/market/PvP links land here too)
  const { buyers, sellers } = marketBoard(server, 10);
  const linkFor = (name) => { const it = itemByName[name]; return itemLink(it ? it.id : slugify(name), name); };
  const priceOf = (name) => {
    const tv = tradeStats(name, server);
    if (tv && tv.avg10 != null) return coin(tv.avg10);
    if (tv && tv.high != null) return coin(Math.round((tv.high + tv.low) / 2));
    return '<span class="sample">—</span>';
  };
  const rowHtml = (r) => '<tr><td>' + linkFor(r.name) + '</td>' +
    '<td class="num"><b>' + r.wts + '</b> <span class="sample">sell</span> · <b>' + r.wtb + '</b> <span class="sample">buy</span></td>' +
    '<td class="num">' + priceOf(r.name) + '</td></tr>';
  const board = (title, cls, sub, list, activityHdr) =>
    '<div class="mkt"><div class="mkt-h ' + cls + '">' + title + '</div>' +
    '<div class="note">' + sub + '</div>' +
    (list.length
      ? '<table class="mkt-board"><thead><tr><th>Item</th><th class="num">' + activityHdr + '</th><th class="num">~Price</th></tr></thead><tbody>' +
        list.map(rowHtml).join('') + '</tbody></table>'
      : '<div class="note sample">Nothing clearly one-sided on ' + server + ' right now.</div>') + '</div>';
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › market</div>' +
    '<h1>Buyer’s &amp; Seller’s Markets <span class="sample">· ' + server + '</span></h1>' +
    '<p class="sub">Which items are most oversupplied or most in demand on the ' + server + ' auction market over the last 10 days. ' +
    'A <b>buyer’s market</b> (more selling than buying) means prices are soft — a good time to buy; a <b>seller’s market</b> (more buying than selling) means prices are firm — a good time to sell.</p>' +
    '<div class="mkt-cols">' +
      board('↓ Best for buyers', 'mkt-buyer', 'Most oversupplied — lots of sellers, few buyers, so prices are likely soft or negotiable down.', buyers, 'Activity (10d)') +
      board('↑ Best for sellers', 'mkt-seller', 'Most in demand — lots of buyers, few sellers, so prices are firm or rising.', sellers, 'Activity (10d)') +
    '</div>' +
    '<div class="note">Read from live player auctions on the <a href="https://www.twitch.tv/livemnm" target="_blank" rel="noopener">LiveMNM stream</a>. ' +
    'Counts are distinct players posting WTS vs WTB; an item needs at least two on the busier side to appear. ~Price is the 10-day average where known.</div>';
}

function renderMob(name) {
  const m = DATA.mobs[name];
  if (!m) return notFound('mob', name);

  // The same mob as logged since Early Access began (null until someone publishes it).
  const eaM = (EA.mobs || {})[name] || null;
  const zones = [...new Set(Object.keys(m.zones || {}).concat(Object.keys((eaM && eaM.zones) || {})))];
  // Headline numbers (value per kill, breakdown) use beta's larger sample where there
  // is one, otherwise whatever Early Access has so far; the page says which.
  const main = mobCorpses(m) || !eaM ? m : eaM;
  const mainEra = main === m ? 'beta' : 'Early Access';
  const val = mobValuePerKill(main);
  const corpses = mobCorpses(main);

  const dropsOf = (d) => {
    const c = mobCorpses(d);
    return Object.entries(d.drops || {}).map(([item, n]) => {
      const rate = c ? n / c : null;
      const reg = regularPrice(itemByName[item]);
      return { item, n, rate, reg, perKill: rate ? rate * reg : 0, hasPrice: reg > 0 };
    }).sort((a, b) => (b.rate || 0) - (a.rate || 0) || b.n - a.n);
  };
  const drops = dropsOf(main);

  // Drops the wiki lists for this mob that no one has logged in either era — shown as
  // extra rows with "no drop data" in the rate column (rates fill in once they're looted).
  const mw = m.wiki || {};
  const wikiLoot = (mw.loot || []).filter((it) => !(m.drops || {})[it] && !((eaM && eaM.drops) || {})[it]);

  const lootTable = (list, c, extra) => {
    const obsRows = list.map((d) => {
      const id = nameToId[d.item] || d.item;
      const sell = d.hasPrice ? coin(d.reg) : '<span class="sample">no price yet</span>';
      const pk = d.hasPrice ? coin(d.perKill) : '<span class="sample">—</span>';
      return '<tr><td>' + itemLink(id, d.item) + '</td><td class="num">' + rateCell(d.rate, d.n, c) +
        '</td><td class="num coin">' + sell + '</td><td class="num coin">' + pk + '</td></tr>';
    }).join('');
    const wikiRows = (extra || []).map((it) => {
      const reg = regularPrice(itemByName[it]);
      const sell = reg > 0 ? coin(reg) : '<span class="sample">no price yet</span>';
      return '<tr><td>' + itemLink(nameToId[it] || it, it) + '</td>' +
        '<td class="num"><span class="sample">no drop data</span></td>' +
        '<td class="num coin">' + sell + '</td><td class="num sample">—</td></tr>';
    }).join('');
    return '<div class="card"><table><thead><tr><th>Item</th><th class="num">Drop rate</th><th class="num">Sell value</th><th class="num">Avg kill value</th></tr></thead><tbody>' +
      obsRows + wikiRows + '</tbody></table></div>';
  };
  const eaDrops = eaM ? dropsOf(eaM) : [], betaDrops = dropsOf(m);
  const table =
    eraHead('ea') + (eaDrops.length ? lootTable(eaDrops, mobCorpses(eaM)) : EA_EMPTY) +
    (betaDrops.length ? eraHead('beta') + lootTable(betaDrops, mobCorpses(m), wikiLoot)
      : wikiLoot.length ? '<h3 class="era-h">Listed on the wiki</h3>' + lootTable([], 0, wikiLoot) : '');

  const boxes = ['<div class="vbox"><div class="vlbl">Corpses looted</div><div class="vval">' + corpses + '</div></div>'];
  if (main.kills) boxes.push('<div class="vbox"><div class="vlbl">Coin / kill</div><div class="vval">' + coin(val.coin) + '</div></div>');
  boxes.push('<div class="vbox"><div class="vlbl">Est. value / kill</div><div class="vval">' + coin(val.total) + '</div></div>');
  const summary = '<div class="vendor-summary">' + boxes.join('') + '</div>' +
    '<p class="sub">These figures use <b>' + mainEra + '</b> data.</p>';

  // Value breakdown — what share of an average kill's value each source contributes
  // (coin + each priced drop). A quick read on "where the worth comes from".
  let breakdown = '';
  {
    const segs = [];
    if (main.kills && val.coin > 0) segs.push({ label: 'Coin', value: val.coin });
    drops.forEach((d) => { if (d.perKill > 0) segs.push({ label: d.item, value: d.perKill, id: nameToId[d.item] || d.item }); });
    const segTotal = segs.reduce((s, x) => s + x.value, 0);
    if (segTotal > 0 && segs.some((s) => s.id)) {
      segs.sort((a, b) => b.value - a.value);
      // Fold a long tail of tiny drops into one "N more" segment to keep it legible.
      const MAX = 7;
      let shown = segs;
      if (segs.length > MAX) {
        const tail = segs.slice(MAX - 1);
        shown = segs.slice(0, MAX - 1)
          .concat([{ label: tail.length + ' more', value: tail.reduce((s, x) => s + x.value, 0), other: true }]);
      }
      const pctOf = (v) => Math.round((v / segTotal) * 100);
      const bar = shown.map((s, idx) => '<span class="seg" style="width:' + ((s.value / segTotal) * 100).toFixed(2) +
        '%;background:' + SEG_COLORS[idx % SEG_COLORS.length] + '" title="' + esc(s.label) + ' — ' + coin(s.value) +
        ' (' + pctOf(s.value) + '%)"></span>').join('');
      const legend = shown.map((s, idx) => '<span class="leg"><span class="dot" style="background:' +
        SEG_COLORS[idx % SEG_COLORS.length] + '"></span>' + (s.other ? esc(s.label) : (s.id ? itemLink(s.id, s.label) : esc(s.label))) +
        ' <span class="sample">' + coin(s.value) + ' · ' + pctOf(s.value) + '%</span></span>').join('');
      breakdown = '<h2>Where the value comes from</h2><div class="breakdown"><div class="stack">' + bar + '</div>' +
        '<div class="legend">' + legend + '</div></div>' +
        '<p class="sub">Share of the ~' + coin(segTotal) + ' average value of each kill.</p>';
    }
  }

  // Wiki stats block (level / race / class / special)
  let statsBlock = '';
  const srows = [];
  const sadd = (k, v) => { if (v != null && v !== '') srows.push('<tr><td class="muted" style="width:140px">' + k + '</td><td>' + esc(String(v)) + '</td></tr>'); };
  sadd('Level', mw.level);
  sadd('Race', mw.race);
  sadd('Class', mw.class);
  sadd('HP', mw.hp);
  sadd('AC', mw.ac);
  sadd('Special', mw.special);
  if (srows.length) statsBlock = '<h2>Stats</h2><div class="card"><table><tbody>' + srows.join('') + '</tbody></table></div>';

  const wikiLine = wikiLinks(mw.hasPage ? wikiUrl(mw.title || (name.charAt(0).toUpperCase() + name.slice(1))) : null, 'npcs', mw.title || name);

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › mob</div>' +
    '<h1>' + esc(name) + '</h1>' +
    (zones.length ? '<p class="sub">Found in ' + zones.map(zoneLink).join(', ') + '</p>' : '') +
    wikiLine +
    statsBlock +
    summary +
    breakdown +
    '<h2>Drops &amp; farming value</h2>' + table +
    '<div class="note">Drop rates are per <em>looted corpse</em> (the game doesn’t log a kill for every mob, so loots are grouped into corpses). ' +
    '“Sell value” is the item’s regular vendor price; “Avg kill value” = drop rate × sell value. ' +
    'Rates are a floor — corpse items you didn’t loot aren’t recorded.</div>';
}

function renderZone(name) {
  // Kills from both eras: a mob seen only in Early Access has an empty beta record.
  const eaMob = (m) => (EA.mobs || {})[m];
  const mobs = Object.entries(DATA.mobs)
    .filter(([m, d]) => (d.zones && d.zones[name]) || (eaMob(m) && eaMob(m).zones && eaMob(m).zones[name]))
    .map(([m, d]) => [m, { kills: (d.kills || 0) + ((eaMob(m) && eaMob(m).kills) || 0) }])
    .sort((a, b) => b[1].kills - a[1].kills);
  const items = DATA.items
    .filter((i) => (i.zones || []).includes(name) || (i.wiki && (i.wiki.wikiZones || []).includes(name)))
    .sort((a, b) => a.name.localeCompare(b.name));
  if (!mobs.length && !items.length) return notFound('zone', name);

  const mobTable = mobs.length
    ? '<h2>Mobs</h2><div class="card"><table><tbody>' +
      mobs.map(([m, d]) => '<tr><td>' + mobLink(m) + '</td><td class="num sample">' + d.kills + ' kills</td></tr>').join('') +
      '</tbody></table></div>'
    : '';
  const itemTable = items.length
    ? '<h2>Items found here</h2><div class="card"><table><tbody>' +
      items.map((i) => '<tr><td>' + itemLink(i.id, i.name) + '</td></tr>').join('') +
      '</tbody></table></div>'
    : '';

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › zone</div>' +
    '<h1>' + esc(name) + '</h1>' +
    wikiLinks(wikiUrl(name), 'zones', name) +
    mobTable + itemTable;
}

// A skill-zone / named harvest cluster (e.g. "Herbs - Evershade Weald") renders
// straight from its observed yields.
function renderHarvestNode(node) {
  const rows = node.yields.map((y) => '<tr><td>' + (nameToId[y.res] ? itemLink(nameToId[y.res], y.res) : esc(y.res)) +
    '</td><td class="num">' + harvestRateCell(y.rate, y.count, node.pulls) + '</td></tr>').join('');
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/gathering">gathering</a></div>' +
    '<h1>' + esc(node.name) + '</h1>' +
    '<p class="sub">' + node.pulls + ' harvests' + (node.zones.length ? ' in ' + node.zones.map(zoneLink).join(', ') : '') + '</p>' +
    '<h2>Yields</h2><div class="card"><table><thead><tr><th>Yield</th><th class="num">Drop rate</th></tr></thead><tbody>' +
    rows + '</tbody></table></div>' +
    '<div class="note">Chance per harvest from this gathering node, observed through the app. Rare yields fade when the sample is thin.</div>';
}

function renderNode(name) {
  const direct = HARVEST_NODES.find((n) => n.name === name); // skill-zone / named cluster
  if (direct) return renderHarvestNode(direct);
  name = collapseNode(name); // canonicalise "Rich X" -> "X" (shared loot table)

  // Observed drop rates: the harvest cluster whose yields the wiki maps to this node
  // (matched on either the base or rich tier name).
  const hn = HARVEST_NODES.find((node) => node.yields.some((y) => {
    if (y.rate < 0.4) return false; // match on bulk anchors only, not rare gems shared between nodes
    const it = itemByName[y.res]; const from = (it && it.wiki && it.wiki.from) || [];
    return from.includes(name) || from.includes('Rich ' + name);
  }));
  if (!NODES[name] && !isNodeName(name) && !hn) return notFound('node', name);

  const richSibling = NODE_RICH.has(name) ? 'Rich ' + name : null;
  const topNote = '<div class="note">' +
    (richSibling ? '<b>' + esc(name) + '</b> and <b>' + esc(richSibling) + '</b> share the same loot table, so their drops are shown together. ' : '') +
    'These rates are built from harvests collected through the app, so the <a href="' + wikiUrl(name) + '" target="_blank" rel="noopener">wiki</a> may list items that haven’t been picked up yet. ' +
    'As more people use the app, the rare yields fill in and the numbers get more accurate.' +
    '</div>';

  // Unified drop table: every item the wiki says drops here, plus anything we've
  // observed — with the observed rate, or a blank "—" when we don't have data yet.
  const observedByRes = {};
  if (hn) hn.yields.forEach((y) => { observedByRes[y.res] = y; });
  const allRes = new Set([...(nodeDrops[name] || []), ...Object.keys(observedByRes)]);
  let body;
  if (allRes.size) {
    const rows = [...allRes].map((res) => { const o = observedByRes[res]; return { res, rate: o ? o.rate : null, count: o ? o.count : 0 }; })
      .sort((a, b) => (b.rate == null ? -1 : b.rate) - (a.rate == null ? -1 : a.rate) || a.res.localeCompare(b.res));
    const tbody = rows.map((r) => '<tr><td>' + (nameToId[r.res] ? itemLink(nameToId[r.res], r.res) : esc(r.res)) +
      '</td><td class="num">' + (r.rate == null ? '<span class="sample">—</span>' : harvestRateCell(r.rate, r.count, hn.pulls)) + '</td></tr>').join('');
    body = '<h2>Drops</h2><div class="card"><table><thead><tr><th>Yield</th><th class="num">Drop rate</th></tr></thead><tbody>' +
      tbody + '</tbody></table></div>' +
      (hn ? '<div class="note">Rates from ' + hn.pulls + ' observed harvest' + (hn.pulls === 1 ? '' : 's') +
        (hn.zones.length ? ' in ' + esc(hn.zones.slice(0, 3).join(', ')) : '') + '. A “—” means the wiki lists it but it hasn’t been collected through the app yet; rare yields fade when the sample is thin.</div>'
        : '<div class="note">The wiki lists these as possible drops — no harvest rates collected through the app yet, so they’re blank for now.</div>');
  } else {
    body = '<p class="muted">Nothing recorded for this node yet.</p>';
  }

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › node</div>' +
    '<h1>' + esc(name) + '</h1>' +
    topNote +
    body;
}

// Apply trivials reverse-engineered from in-game crafting difficulty colours
// (recipe-observations.json) where the wiki has none. The wiki value always wins;
// estimates only fill the blanks and are flagged so the UI can mark them.
function applyTrivialEstimates(recipes, obs) {
  const est = (obs && obs.trivialEstimates) || {};
  for (const r of recipes || []) {
    if (r.trivial) continue;                       // keep any real wiki trivial
    const bySkill = est[r.tradeskill];
    const v = bySkill && bySkill[r.result.item];
    if (v == null) continue;
    const num = parseInt(v, 10);
    if (!num) continue;
    r.trivial = num;
    r.trivialEstimated = true;
    if (typeof v === 'string' && /\+\s*$/.test(v)) r.trivialMin = true; // "80+" = lower bound
  }
}

// Trivials we've reverse-engineered from in-game crafting colours for recipes the
// wiki doesn't list at all — shown as their own section so they don't pollute the
// cost/profit/leveling tables (which need ingredients we don't have for these yet).
function observedTrivialsSection(name) {
  const est = RECIPE_OBS && RECIPE_OBS.trivialEstimates && RECIPE_OBS.trivialEstimates[name];
  if (!est) return '';
  const have = new Set(RECIPES.filter((r) => r.tradeskill === name).map((r) => r.result.item));
  const extra = Object.keys(est).filter((k) => k !== '_method' && !have.has(k));
  if (!extra.length) return '';
  const rows = extra
    .map((item) => ({ item, v: est[item], n: parseInt(est[item], 10) || 9999 }))
    .sort((a, b) => a.n - b.n)
    .map((e) => {
      const known = DATA.items.find((i) => i.name === e.item);
      const cell = known ? itemLink(nameToId[e.item] || e.item, e.item) : esc(e.item);
      const label = '~' + (parseInt(e.v, 10) || '?') + (/\+\s*$/.test(String(e.v)) ? '+' : '');
      return '<tr><td>' + cell + '</td><td class="num sample"><span class="est">' + label + '</span></td></tr>';
    }).join('');
  return '<h2>Observed trivials <span class="sub">— not in the wiki yet</span></h2>' +
    '<p class="note">Reverse-engineered from in-game crafting difficulty colours for recipes the wiki doesn’t list. Estimated to the nearest 5 (in-game breakpoints fall every 5 skill); “+” is a lower bound until higher-skill data lands. These join the tables above once their full recipes are added.</p>' +
    '<div class="card"><table><thead><tr><th>Recipe</th><th class="num">Trivial</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
}

// How a recipe's trivial reads in a table: a plain number from the wiki, or our
// estimate marked "~55" (and "~80+" when it's only a lower bound so far).
function trivialCell(r) {
  if (!r.trivial) return '—';
  if (r.trivialUnconfirmed) return '<span class="est" title="The wiki marks this trivial as unconfirmed">' + r.trivial + '?</span>';
  if (!r.trivialEstimated) return String(r.trivial);
  return '<span class="est" title="Estimated from in-game crafting difficulty colours — the wiki has no trivial for this recipe">~' + r.trivial + (r.trivialMin ? '+' : '') + '</span>';
}

// Things that trade by the stack lead with the stack price (how they're bought and
// sold), with one item under it; everything else is just per item.
const eachAndStack = (v, stack, sign) => {
  const p = (x) => (sign && x >= 0 ? '+' : '') + coin(x);
  return stack ? p(v * stack) + '<span class="per">/stack</span><div class="per">' + p(v) + ' ea</div>' : p(v);
};

// One combined recipe table: raw materials (per craft), trivial, then raw cost, sell
// value and margin — per stack for stackable results (with one item under it), per
// item otherwise — so a recipe that makes 2 Bronze Bars compares with how bars sell.
// What a crafted thing sells for: the typical Trem ask, else the best older/vendor value.
function craftSaleValue(name) {
  const a = marketAsk(name);
  if (a) return { value: a.v, n: a.n };
  return { value: itemMarketValue(name).value, n: null };
}
// The table of recipes for an item (showSkill, on its page, with the full breakdown under
// it) or a tradeskill. Cost = making one with each material bought, vendored or crafted,
// whichever is cheapest (recipeCost); split across what a craft makes.
function recipeTable(recs, showSkill) {
  const rows = recs.map((r) => {
    const rc = recipeCost(r), rg = recipeCost(r, 'gather');
    const qty = r.result.qty || 1;
    const sale = craftSaleValue(r.result.item), sellEach = sale.value;
    const margin = (sellEach > 0 && !rc.unknown.length) ? sellEach - rc.each : null;
    const marginG = sellEach > 0 && rg.each != null ? sellEach - rg.each : null; // a maximum when rg has unknowns
    return { r, rc, rg, qty, sale, sellEach, margin, marginG, stack: stackSize(r.result.item) };
  }).sort((a, b) => (a.r.trivial || 1e9) - (b.r.trivial || 1e9) || a.rc.each - b.rc.each);
  const head = '<th>Make</th><th>Materials <span class="per">per craft</span></th>' + (showSkill ? '<th>Skill</th>' : '') +
    '<th class="num">Trivial</th><th class="num">Cost to make <span class="per">bought / gathered</span></th><th class="num">Sells for</th><th class="num">Margin <span class="per">bought / gathered</span></th>';
  // The "if you gather your own" figure, under the bought one (per stack where that leads).
  // With an unpriced material (a mold) the cost is a minimum ("+?") and the margin a
  // maximum ("up to").
  const gLine = (v, stack, sign, unknown) => '<div class="cost-g" title="Gathering, mining and looting what you can yourself' +
    (unknown ? '; a material has no price yet' : '') + '">gathered ' +
    (v == null ? '—' : (sign && unknown ? 'up to ' : '') + (sign && v >= 0 ? '+' : '') + (sign ? coin(stack ? v * stack : v) : coinMin(stack ? v * stack : v, unknown)) + (stack ? '/stack' : '')) + '</div>';
  const matsHtml = (rc) => rc.parts.map(({ item, qty, p }) => '<div class="cost-mat">' + fmtQty(qty) + '× ' + (nameToId[item] ? itemLink(nameToId[item], item) : esc(item)) +
    ' <span class="cost-how cost-' + p.how + '">' + COST_HOW[p.how] + '</span></div>').join('');
  const table = '<div class="card"><table><thead><tr>' + head + '</tr></thead><tbody>' +
    rows.map(({ r, rc, rg, qty, sale, sellEach, margin, marginG, stack }) => {
      const rid = nameToId[r.result.item] || r.result.item;
      // "+?" when a material has no price anywhere (the cost is then a minimum).
      const cost = rc.unknown.length
        ? (rc.each > 0 ? eachAndStack(rc.each, stack) + '<span class="sample" title="No price for: ' + esc(rc.unknown.join(', ')) + '">+?</span>' : '<span class="sample">?</span>')
        : (rc.each > 0 ? eachAndStack(rc.each, stack) : '<span class="sample">free</span>');
      const mg = margin == null ? '<span class="sample">—</span>'
        : '<span class="' + (margin >= 0 ? 'pos' : 'neg') + '">' + eachAndStack(margin, stack, true) + '</span>';
      return '<tr><td>' + itemLink(rid, r.result.item) + (qty > 1 ? '<div class="per">' + qty + ' per craft</div>' : '') + '</td>' +
        '<td class="sample">' + matsHtml(rc) + '</td>' + (showSkill ? '<td>' + tradeskillLink(r.tradeskill) + '</td>' : '') +
        '<td class="num sample">' + trivialCell(r) + '</td>' +
        '<td class="num coin">' + cost + gLine(rg.each, stack, false, rg.unknown.length) + '</td>' +
        '<td class="num coin">' + (sellEach > 0 ? eachAndStack(sellEach, stack) + (sale.n != null && sale.n < CRAFT_TRUST ? tmThin(sale.n) : '') : '—') + '</td>' +
        '<td class="num">' + mg + (sellEach > 0 ? gLine(marginG, stack, true, rg.unknown.length) : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  if (!showSkill) return table;
  // On an item's page: the whole breakdown, so the math can be checked line by line.
  // Two views, switched with radio buttons (no script): buying everything, or gathering
  // what you can yourself.
  const total = (x) => coinMin(x.total, x.unknown.length);
  const pane = (x, cls) => '<div class="cost-pane ' + cls + '">' + costTreeHtml(x) +
    (x.unknown.length ? '<p class="note">No price yet for <b>' + x.unknown.map(esc).join(', ') + '</b>, so this is the cost without ' + (x.unknown.length > 1 ? 'them' : 'it') + '.</p>' : '') + '</div>';
  return table + rows.map(({ r, rc, rg, qty }, i) => {
    const id = 'cb-' + (nameToId[r.result.item] || 'x').replace(/[^a-z0-9_-]/gi, '') + '-' + i;
    return '<details class="cost-break"' + (rows.length === 1 ? ' open' : '') + '><summary>Cost breakdown' + (rows.length > 1 ? ' — ' + esc(r.tradeskill) : '') +
      ': <b class="coin">' + total(rc) + '</b> bought, <b class="coin">' + total(rg) + '</b> gathered, per craft' + (qty > 1 ? ' (makes ' + qty + ')' : '') + '</summary>' +
      '<div class="cost-modes">' +
        '<input type="radio" name="' + id + '" id="' + id + '-b" value="buy" checked><label for="' + id + '-b">Buy everything</label>' +
        '<input type="radio" name="' + id + '" id="' + id + '-g" value="gather"><label for="' + id + '-g">Gather your own</label>' +
        pane(rc, 'cost-pane-buy') + pane(rg, 'cost-pane-gather') +
      '</div></details>';
  }).join('');
}

const marginNote = '<div class="note">Sorted by trivial. <b>Cost to make</b> prices each material the cheapest way to get it: <b>players</b> (the typical Trem asking price over 30 days, from 5+ posts), <b>vendor</b>, or <b>make</b> it yourself (priced the same way, all the way down). A player price from fewer than 5 posts is only used when there’s no other way to get it. ' +
  'Molds are used up each craft; reusable tools like hammers &amp; pliers aren’t counted. Failed combines aren’t counted, so the cost assumes every combine succeeds. A craft that makes 2 bars costs half per bar. Things players trade by the stack (bars, ore, herbs, fish, boards, thread…) show <b>per stack of 20</b> with one item under it; everything else is per item. ' +
  '<b>gathered</b> = the cost if you mine, harvest and loot what you can yourself (those count as free), paying only for the rest, like vendor molds. <b>Sells for</b> = the typical Trem asking price. <b>Margin</b> = sells for − cost to make. In the bought cost, <b>gather</b> marks a material with no price anywhere that you can gather or loot (counted as free); <b>+?</b> = a material has no price at all, so the cost is a minimum. ' +
  'A <b class="est">~</b> trivial (e.g. <span class="est">~55</span>) is our own estimate from in-game crafting colours where the wiki has none — “+” means a lower bound until more data lands.</div>';

// Reusable, one-time crafting tools (a hammer/pliers lasts many crafts), so they
// don't count toward per-craft material cost. Molds ARE consumed (1 per bar) — kept.
const isReusableTool = (name) => !/mold/i.test(name) &&
  /\b(hammer|pliers|tongs|mallet|chisel|shears|awl|whetstone|spindle|needle|loom|saw|file)\b/i.test(name);

// Leather "scraps" are the real crafting base: pelts (looted) are tanned into
// scraps, so we stop the raw-material expansion at scraps rather than pelts.
// "X Scraps" (rawhide, leather, padded leather, wool, cloth…) are always base looted/
// gathered materials — never a crafted intermediate, so stop expansion and treat as free.
const isBaseMaterial = (name) => /\bscraps$/i.test(name);

// Is this a base material we can actually get for ~free (gathered / looted / has a
// known source) — as opposed to an unknown crafted intermediate?
// Materials you obtain by playing (disenchant magic drops, mining, lumberjacking) rather
// than buying — treated as free like gathered ore. From in-game knowledge where the wiki
// lists no source. Enchant powders come from disenchanting (copper-tier = Clouded
// Crystallized Magic) or mining; Elder Wood is gathered wood. Add higher tiers as found.
const OBTAINED_MATS = new Set(['Enchanted Powder', 'Magic Powder', 'Arcane Powder', 'Astral Powder', 'Clouded Crystallized Magic', 'Elder Wood']);
function isGatherableRaw(name) {
  if (OBTAINED_MATS.has(name)) return true;
  if (/^raw\b.*\bmeat$/i.test(name)) return true; // "Raw X Meat" is looted from creatures
  const it = itemByName[name];
  if (!it) return false;
  const w = it.wiki || {};
  return (it.harvested > 0) || !!w.harvestedBy || (DATA.harvest && DATA.harvest[name] != null) ||
    (it.droppedBy && it.droppedBy.length > 0) || ((w.from || []).length > 0);
}
// A "raw" (no recipe) we can neither price nor gather/loot is an unresolved crafted
// intermediate — e.g. Enchanted Copper Bar, whose enchanting cost we can't see.
// Treating it as free makes recipes that use it look falsely cheap, so we flag it
// and keep those recipes out of the cheapest-path ranking.
function isUnresolvedRaw(name) {
  if (isBaseMaterial(name)) return false; // scraps are gathered/looted base mats — free, not unknown
  return !recipesByResult[name.toLowerCase()] && itemMarketValue(name).value <= 0 && !isGatherableRaw(name);
}

// Recursively expand an item into its base (gathered/looted) materials. A material
// is "raw" when no recipe makes it. Returns { rawName: qty }. The `seen` set guards
// against recipe cycles; the first known recipe is used when several exist.
function rawMaterials(name, qty, seen) {
  qty = qty == null ? 1 : qty;
  seen = seen || new Set();
  const key = name.toLowerCase();
  const recipes = recipesByResult[key];
  if (!recipes || !recipes.length || seen.has(key) || isBaseMaterial(name)) return { [name]: qty };
  const r = recipes[0];
  const factor = qty / (r.result.qty || 1);
  const next = new Set(seen); next.add(key);
  const out = {};
  for (const c of r.components) {
    if (isReusableTool(c.item)) continue; // one-time tool, not a per-craft cost
    const sub = rawMaterials(c.item, c.qty * factor, next);
    for (const [k, v] of Object.entries(sub)) out[k] = (out[k] || 0) + v;
  }
  return out;
}

const fmtQty = (q) => { const n = Math.round(q * 100) / 100; return Number.isInteger(n) ? String(n) : String(n); };

// Raw materials for ONE craft of a recipe (components fully expanded, tools out).
function recipeRaws(r) {
  const out = {};
  for (const c of r.components) {
    if (isReusableTool(c.item)) continue; // exclude one-time tools (hammers, pliers)
    const sub = rawMaterials(c.item, c.qty);
    for (const [k, v] of Object.entries(sub)) out[k] = (out[k] || 0) + v;
  }
  return out;
}

// Raw-material breakdown + total cost for one craft. Cost uses best-known market
// value (gathered mats with no price count as 0 and are flagged).
function recipeRawCost(r) {
  let cost = 0, missing = 0, unresolved = false;
  const parts = Object.entries(recipeRaws(r)).map(([n, q]) => {
    const v = itemMarketValue(n).value;
    if (v > 0) cost += q * v; else { missing++; if (isUnresolvedRaw(n)) unresolved = true; }
    return { name: n, qty: q, value: v };
  }).sort((a, b) => (b.qty * b.value) - (a.qty * a.value) || b.qty - a.qty);
  return { parts, cost, missing, unresolved };
}

// ---- What it costs to make something -------------------------------------------------
// Every material costs the cheapest of: buying it from players (the typical Trem ask over
// 30 days, trusted at 5+ priced posts), buying it from a vendor, or crafting it, priced the
// same way all the way down. A player price from fewer than 5 posts is only used when
// there's no other way to get it. Molds are used up by each craft; reusable tools (hammers,
// pliers) aren't counted. Failed combines aren't counted either: costs assume every combine
// succeeds. Something with no price anywhere is "unknown" and makes the total a minimum.
// Two modes: 'buy' (everything bought, vendored or made from bought mats) and 'gather'
// (anything you can mine, harvest or loot yourself is free; you pay only for the rest,
// like vendor molds). A gathered material is a base one: no recipe makes it.
const CRAFT_TRUST = 5;
let VENDOR_PRICES = {}; // vendor-prices.json: prices checked in game, lowercased name → copper
let _askMemo = null, _costMemo = null, _costFor = null; // reset whenever the auction data changes
function marketAsk(name) {
  if (_costFor !== AUCTIONS || !_costMemo) { _askMemo = null; _costMemo = {}; _costFor = AUCTIONS; }
  if (!_askMemo) {
    _askMemo = {};
    const A = AUCTIONS || { listings: [] }, now = A.generatedAt ? Date.parse(A.generatedAt) : Date.now(), raw = {};
    for (const l of A.listings) {
      if (l.server !== AUC_SERVER || l.price == null || l.intent === 'buy' || now - Date.parse(l.seen) > 30 * 864e5) continue;
      (raw[l.item.toLowerCase()] = raw[l.item.toLowerCase()] || []).push(listingUnit(l));
    }
    for (const [k, p] of Object.entries(raw)) { const t = trimOutliers(p); if (t.length) _askMemo[k] = { v: tmMedian(t), n: t.length }; }
  }
  return _askMemo[String(name).toLowerCase()] || null;
}
const vendorBuyPrice = (name) => { const v = VENDOR_PRICES[String(name).toLowerCase()]; return v > 0 ? v : (vendorSellPrice(name) || null); };

// { how: 'players'|'vendor'|'made'|'thin'|'gathered'|'unknown', each (copper, null when
//   unknown), n (player posts), made (the recipe costing when crafting was considered),
//   ask (any player price, for showing the other option), unknown: [names], thin }
function materialCost(name, mode) { marketAsk(name); return costOf(name, new Set(), mode || 'buy'); }
const canGather = (name) => isBaseMaterial(name) || (!(recipesByResult[String(name).toLowerCase()] || []).length && isGatherableRaw(name));
function costOf(name, path, mode) {
  const key = String(name).toLowerCase(), mkey = mode + '|' + key;
  if (_costMemo[mkey]) return _costMemo[mkey];
  const ask = marketAsk(name), vend = vendorBuyPrice(name);
  if (mode === 'gather' && canGather(name))
    return (_costMemo[mkey] = { how: 'gathered', each: 0, unknown: [], thin: false, gathered: true, n: ask ? ask.n : 0, ask, vend, made: null, cut: false });
  let made = null, cut = path.has(key) && !!(recipesByResult[key] || []).length; // a recipe loop stopped here
  const routes = []; // every recipe that makes it, costed, so the breakdown can show the other ways
  if (!path.has(key) && !isBaseMaterial(name)) {
    const next = new Set(path); next.add(key);
    for (const r of recipesByResult[key] || []) {
      const c = recipeCostOf(r, next, mode);
      routes.push(c);
      cut = cut || c.cut;
      // Fully priced recipes first: one leaning on unpriced (gathered, counted free) or
      // unknown materials only wins when there's nothing better.
      // (When gathering, free gathered mats are the point, so they don't count against it.)
      const rank = (x) => x.unknown.length * 2 + (x.gathered && mode !== 'gather' ? 1 : 0);
      if (!made || rank(c) < rank(made) || (rank(c) === rank(made) && c.each < made.each)) made = c;
    }
  }
  const opts = [];
  if (ask && ask.n >= CRAFT_TRUST) opts.push({ how: 'players', each: ask.v });
  if (vend) opts.push({ how: 'vendor', each: vend });
  if (made && !made.unknown.length && (!made.gathered || mode === 'gather')) opts.push({ how: 'made', each: made.each, thin: made.thin });
  let out;
  if (opts.length) {
    out = opts.reduce((a, b) => (b.each < a.each ? b : a));
    if (out.how === 'made') out.gathered = made.gathered;
  } else if (ask) out = { how: 'thin', each: ask.v, thin: true };
  else if (made) out = { how: 'made', each: made.each, unknown: made.unknown, thin: made.thin, gathered: made.gathered };
  else if (isBaseMaterial(name) || isGatherableRaw(name)) out = { how: 'gathered', each: 0 };
  else out = { how: 'unknown', each: null, unknown: [name] };
  // Gathering your own: making it from what you gather still wins when part of it has no
  // price yet (a copper bar = mined ore + a mold we can't price), as long as what we can
  // price is cheaper than buying it. The cost is then a minimum (+?), not the bought price.
  if (mode === 'gather' && made && made.unknown.length && made.gathered && out.how !== 'gathered' && (out.each == null || made.each < out.each))
    out = { how: 'made', each: made.each, unknown: made.unknown, thin: made.thin, gathered: true };
  out = Object.assign({ unknown: [], thin: false, gathered: false, n: ask ? ask.n : 0, ask, vend, made, routes, cut }, out);
  if (!cut) _costMemo[mkey] = out; // answers cut short by a recipe loop depend on the path, so aren't kept
  return out;
}
// The cost of one craft of a recipe, split across what it makes (2 bars → per bar).
function recipeCost(r, mode) { marketAsk(r.result.item); return recipeCostOf(r, new Set([r.result.item.toLowerCase()]), mode || 'buy'); }
function recipeCostOf(r, path, mode) {
  let total = 0, thin = false, gathered = false, cut = false; const unknown = new Set(), parts = [];
  for (const c of r.components) {
    if (isReusableTool(c.item)) continue;
    const p = costOf(c.item, path, mode);
    parts.push({ item: c.item, qty: c.qty, p });
    cut = cut || p.cut;
    if (p.each != null) total += c.qty * p.each;
    p.unknown.forEach((u) => unknown.add(u));
    thin = thin || p.thin; gathered = gathered || p.how === 'gathered' || p.gathered;
  }
  const q = r.result.qty || 1;
  return { recipe: r, each: total / q, total, parts, unknown: [...unknown], thin, gathered, cut };
}
// How one material line reads: "make 1s 67c" plus the other option worth knowing.
// A cost with a material we can't price is a minimum: "1s 20c+?", or just "?" when
// everything else is free (gathered ore + a mold with no price).
function coinMin(v, unknown) { return !unknown ? coin(v) : v > 0 ? coin(v) + '+?' : '?'; }
const COST_HOW = { players: 'players', vendor: 'vendor', made: 'make', thin: 'players', gathered: 'gather', unknown: 'no price' };
function costHowHtml(p) {
  const main = p.each == null ? '' : ' ' + coinMin(p.each, p.unknown.length);
  const alt = [];
  if (p.how !== 'players' && p.how !== 'thin' && p.ask) alt.push('players ask ' + coin(p.ask.v) + (p.ask.n < CRAFT_TRUST ? ', ' + p.ask.n + ' post' + (p.ask.n === 1 ? '' : 's') : ''));
  if (p.how !== 'vendor' && p.vend) alt.push('vendor ' + coin(p.vend));
  if (p.how !== 'made' && p.made && !p.made.unknown.length && !p.made.gathered) alt.push('make ' + coin(p.made.each));
  return '<span class="cost-how cost-' + p.how + '">' + COST_HOW[p.how] + main + '</span>' +
    (p.how === 'thin' ? ' <span class="tm-thin" title="Fewer than 5 priced posts">thin</span>' : '') +
    (alt.length ? ' <span class="muted">(' + alt.join(' · ') + ')</span>' : '');
}
// The full breakdown of a recipe, nested: every material, how it's cheapest to get, and
// for the ones worth making, what goes into them.
function costTreeHtml(rc, depth) {
  depth = depth || 0;
  return '<ul class="cost-tree">' + rc.parts.map(({ item, qty, p }) => {
    const id = nameToId[item];
    const sub = p.how === 'made' && p.made && depth < 4 ? costTreeHtml(p.made, depth + 1) : '';
    // The other recipes for it (a steel bar from 6 scraps, or from an iron bar + coal + flux).
    const others = (p.routes || []).filter((c) => c !== (p.how === 'made' ? p.made : null));
    const alt = p.how === 'made' && others.length
      ? '<div class="cost-alt muted">Other way' + (others.length > 1 ? 's' : '') + ': ' + others.map((c) =>
          c.recipe.components.filter((x) => !isReusableTool(x.item)).map((x) => fmtQty(x.qty) + '× ' + esc(x.item)).join(' + ') +
          ' — ' + (c.each == null ? '?' : coinMin(c.each, c.unknown.length)) +
          (c.gathered && !p.made.gathered ? ' with gathered materials' : '')).join('; ') + '</div>'
      : '';
    return '<li>' + fmtQty(qty) + '× ' + (id ? itemLink(id, item) : esc(item)) + ' — ' + costHowHtml(p) +
      (qty > 1 && p.each ? ' <span class="muted">= ' + coin(qty * p.each) + '</span>' : '') + alt + sub + '</li>';
  }).join('') + '</ul>';
}

// Cheapest path to level a tradeskill: at each skill point, the recipe that still
// gives skill (trivial > skill) with the lowest bought-material coin (tiebreak:
// fewest total mats). Greedy is optimal here since each skill-up is independent.
// Returns the segments + a combined gathering list for the whole grind.
// A recipe is an efficient skill-up source from when it first turns ORANGE (~25 below
// its trivial) up to its trivial (goes grey, no more skill). Enchanted variants are
// never the cheapest grind, so they're left out of the path entirely.
const START_GAP = 25;
const startSkill = (trivial) => Math.max(1, trivial - START_GAP);

function levelingPath(recs) {
  const cand = recs
    .filter((r) => r.trivial && !/^enchanted /i.test(r.result.item))
    .map((r) => {
      const raws = recipeRaws(r);
      const unknown = Object.keys(raws).some(isUnresolvedRaw);
      const cost = Object.entries(raws).reduce((sum, [n, q]) => sum + q * itemMarketValue(n).value, 0);
      const qty = Object.values(raws).reduce((sum, q) => sum + q, 0);
      return { name: r.result.item, id: nameToId[r.result.item] || r.result.item, trivial: r.trivial, start: startSkill(r.trivial), cost, qty, raws, unknown };
    }).filter((c) => c.qty > 0);
  if (!cand.length) return null;
  const maxTriv = Math.max(...cand.map((c) => c.trivial));
  const segments = [], totalRaws = {};
  let s = Math.max(1, Math.min(...cand.map((c) => c.start))), guard = 0;
  while (s < maxTriv && guard++ < 500) {
    const avail = cand.filter((c) => c.trivial > s);
    if (!avail.length) break;
    // Recipes already at least orange (start <= s) are the eligible grind; if there's
    // a gap, fall back to the nearest harder recipe to grow into.
    const inWindow = avail.filter((c) => c.start <= s);
    const base = inWindow.length ? inWindow : avail;
    const known = base.filter((c) => !c.unknown);
    const pool = known.length ? known : base; // prefer recipes we can actually price
    const best = inWindow.length
      ? pool.reduce((a, b) => (b.cost < a.cost || (b.cost === a.cost && b.qty < a.qty)) ? b : a) // cheapest in the orange→trivial window
      : pool.reduce((a, b) => (b.trivial < a.trivial || (b.trivial === a.trivial && b.cost < a.cost)) ? b : a); // grow into the nearest
    const crafts = best.trivial - s;
    segments.push({ from: s, to: best.trivial, name: best.name, id: best.id, raws: best.raws });
    for (const [n, q] of Object.entries(best.raws)) totalRaws[n] = (totalRaws[n] || 0) + q * crafts;
    s = best.trivial;
  }
  return { segments, totalRaws, maxTriv };
}

// Skill-specific leveling tips — community know-how the cost model can't infer.
const SKILL_TIPS = {
  Blacksmithing: 'Once you can mine tin, <b>Tin Cauldrons</b> (trivial ~90) are the most efficient grind — cheap, endlessly repeatable from tin ore, and they carry you through the 80s.',
};
function levelingPathSection(recs) {
  const path = levelingPath(recs);
  if (!path || !path.segments.length) return '';
  const skillTip = SKILL_TIPS[(recs[0] || {}).tradeskill]
    ? '<div class="note">💡 <b>Tip:</b> ' + SKILL_TIPS[(recs[0] || {}).tradeskill] + '</div>'
    : '';
  const segMats = (s) => Object.entries(s.raws || {}).sort((a, b) => b[1] - a[1])
    .map(([n, q]) => fmtQty(q) + '× ' + (nameToId[n] ? itemLink(nameToId[n], n) : esc(n))).join(', ');
  const segs = path.segments.map((s) => '<tr><td>' + s.from + '–' + s.to + '</td><td>' + itemLink(s.id, s.name) + '</td>' +
    '<td class="sample">' + segMats(s) + '</td></tr>').join('');
  const raws = Object.entries(path.totalRaws).sort((a, b) => b[1] - a[1])
    .map(([n, q]) => '<li>' + Math.round(q) + '× ' + (nameToId[n] ? itemLink(nameToId[n], n) : esc(n)) + '</li>').join('');
  return '<h2>Cheapest leveling path</h2>' +
    '<p class="sub">The cheapest recipe to grind in each skill band — usable from when it first turns <b>orange</b> (~25 below its trivial) until it goes grey at its <b>trivial</b>. Pick whichever needs the least material; it’s almost always something with just a few ore or ingots.</p>' +
    skillTip +
    '<div class="card"><table><thead><tr><th>Skill</th><th>Craft</th><th>Materials / craft</th></tr></thead><tbody>' +
    segs + '</tbody></table></div>' +
    '<div class="note"><b>Total to gather for the whole grind:</b><ul class="vbuys">' + raws + '</ul></div>';
}

// Table of recipes broken down to raw materials, cheapest first — for skilling up.
function rawCostTable(recs) {
  const rows = recs.map((r) => ({ r, rc: recipeRawCost(r) }))
    .sort((a, b) => (a.rc.cost > 0 ? a.rc.cost : Infinity) - (b.rc.cost > 0 ? b.rc.cost : Infinity));
  const matsHtml = (rc) => rc.parts.map((p) => fmtQty(p.qty) + '× ' +
    (nameToId[p.name] ? itemLink(nameToId[p.name], p.name) : esc(p.name)) + (p.value <= 0 ? ' <span class="sample">?</span>' : '')).join(', ');
  return '<div class="card"><table><thead><tr><th>Make</th><th>Raw materials</th><th class="num">Raw cost</th><th class="num">Trivials at</th></tr></thead><tbody>' +
    rows.map(({ r, rc }) => {
      const rid = nameToId[r.result.item] || r.result.item;
      // "?" only when a cost is genuinely unknown (an unresolved intermediate like an
      // enchanted bar). All-gathered recipes cost nothing to buy → "free", not "?".
      const cost = rc.unresolved
        ? (rc.cost > 0 ? coin(rc.cost) + ' <span class="sample">+?</span>' : '<span class="sample">?</span>')
        : (rc.cost > 0 ? coin(rc.cost) : '<span class="sample">free</span>');
      return '<tr><td>' + (r.result.qty > 1 ? r.result.qty + '× ' : '') + itemLink(rid, r.result.item) + '</td>' +
        '<td class="sample">' + matsHtml(rc) + '</td>' +
        '<td class="num coin">' + cost + '</td>' +
        '<td class="num sample">' + trivialCell(r) + '</td></tr>';
    }).join('') + '</tbody></table></div>';
}

// Simple placeholder icon per creature, mapped from its name/race. Stand-in until
// real art; keeps the grid scannable.
function mobIcon(name, race) {
  const n = (name + ' ' + (race || '')).toLowerCase();
  const map = [
    [/bat/, '🦇'], [/wolf|\bpup\b|jackal|hound|\bdog\b/, '🐺'], [/skeleton|skull|\bbone/, '💀'],
    [/widow|spider/, '🕷️'], [/snake|serpent|rattlesnake|viper|cobra/, '🐍'], [/scarab|beetle/, '🪲'],
    [/wasp|hornet|\bdrone\b|\bbee\b/, '🐝'], [/\brat\b|rodent/, '🐀'], [/drake|dragon|wyrm/, '🐉'],
    [/croc|gator|lizard/, '🐊'], [/fawn|dryad|deer|stag/, '🦌'], [/crab/, '🦀'],
    [/\borc\b|fellstone|goblin|ogre|troll/, '👹'],
    [/ashira|\bfox\b|vulpine|kitsune/, '🦊'],
    [/bandit|warrior|scout|shaman|lookout|guard|\bhuman|\belf|humanoid/, '⚔️'],
    [/elemental/, '💧'], [/fire|flame|ember/, '🔥'],
  ];
  for (const [rx, ic] of map) if (rx.test(n)) return ic;
  return '🐾';
}

// A unique colour per creature name (FNV hash → hue) so same-type mobs still look
// distinct, plus a size factor from descriptors. Keeps the placeholder unique.
function hashHue(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0) % 360; }
function creatureScale(name) {
  const n = name.toLowerCase();
  if (/\blarge\b|greater|\belder\b|\bgiant\b|\bdire\b|\bold\b/.test(n)) return 1.22;
  if (/hatchling|\bpup\b|\bsmall\b|spiderling|\bdrone\b|whelp|\byoung\b|worker/.test(n)) return 0.82;
  return 1;
}

// Illustrated bestiary — a card per mob with a simple type icon (real art can
// replace it later). Stats + value + the best drops at a glance.
function renderBestiary() {
  const mobs = Object.entries(DATA.mobs)
    .map(([name, d]) => ({ name, d, val: mobValuePerKill(d).total, corpses: mobCorpses(d) }))
    .filter((m) => m.corpses > 0)
    .sort((a, b) => b.val - a.val || b.corpses - a.corpses);
  if (!mobs.length) return notFound('bestiary', '');

  const card = ({ name, d, val, corpses }) => {
    const w = d.wiki || {};
    const lvl = mobLevel(d);
    const zone = Object.keys(d.zones || {})[0] || w.zone || '';
    const chips = [
      Number.isFinite(lvl) ? 'Lv ' + (w.level || lvl) : '',
      w.race || '', zone,
    ].filter(Boolean).map((c) => '<span class="bchip">' + esc(c) + '</span>').join('');
    const drops = Object.entries(d.drops)
      .map(([item, n]) => ({ item, rate: corpses ? n / corpses : 0, value: regularPrice(itemByName[item]) }))
      .sort((a, b) => b.value - a.value || b.rate - a.rate).slice(0, 3);
    const dropRows = drops.map((dr) => {
      const id = nameToId[dr.item] || dr.item;
      return '<div class="bdrop"><span class="bd-name">' + itemLink(id, dr.item) + '</span>' +
        '<span class="bd-rate">' + Math.round(dr.rate * 100) + '%</span>' +
        '<span class="bd-val coin">' + (dr.value > 0 ? coin(dr.value) : '—') + '</span></div>';
    }).join('');
    return '<div class="beast">' +
      '<div class="beast-art" style="background:radial-gradient(circle at 50% 36%, hsl(' + hashHue(name) + ' 42% 15%), #130f0a);border-bottom-color:hsl(' + hashHue(name) + ' 35% 26%)" title="' + esc(w.race || name) + '">' +
      '<span class="beast-emoji" style="font-size:' + Math.round(48 * creatureScale(name)) + 'px">' + mobIcon(name, w.race) + '</span></div>' +
      '<div class="beast-body"><div class="beast-name">' + mobLink(name) + '</div>' +
      '<div class="bchips">' + chips + '</div>' +
      '<div class="beast-stats"><span>Value/kill <b class="coin">' + coin(val) + '</b></span>' +
      '<span>Looted <b>' + corpses + '</b></span></div>' +
      (dropRows ? '<div class="bdrops">' + dropRows + '</div>' : '') +
      '</div></div>';
  };

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › bestiary</div>' +
    '<h1>Bestiary</h1>' +
    '<p class="sub">Every creature you\'ve fought, by value. Drops are value-sorted (priciest first). Artwork slots in later.</p>' +
    '<div class="beastgrid">' + mobs.map(card).join('') + '</div>';
}

function renderTradeskills() {
  const counts = {};
  const bump = (t, k) => { (counts[t] = counts[t] || { recipes: 0, items: 0 })[k]++; };
  RECIPES.forEach((r) => bump(r.tradeskill, 'recipes'));
  DATA.items.forEach((i) => (i.wiki && i.wiki.tradeskills || []).forEach((t) => bump(t, 'items')));
  const names = Object.keys(counts).sort();
  if (!names.length) return notFound('tradeskill', '');
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › tradeskills</div>' +
    '<h1>Tradeskills</h1>' +
    '<p class="sub">Crafting professions — recipes, ingredients, and profit margins.</p>' +
    '<div class="card"><table><thead><tr><th>Tradeskill</th><th class="num">Recipes</th><th class="num">Items</th></tr></thead><tbody>' +
    names.map((n) => '<tr><td>' + tradeskillLink(n) + '</td>' +
      '<td class="num sample">' + (counts[n].recipes || '—') + '</td>' +
      '<td class="num sample">' + (counts[n].items || '—') + '</td></tr>').join('') +
    '</tbody></table></div>';
}

// ---- Vendors (from the wiki's Merchant pages) ----

function renderVendors() {
  if (!VENDORS.length) return notFound('vendors', '');
  const byZone = {};
  VENDORS.forEach((v) => { const z = v.zone || 'Unknown'; (byZone[z] = byZone[z] || []).push(v); });
  const zones = Object.keys(byZone).sort((a, b) => byZone[b].length - byZone[a].length || a.localeCompare(b));
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › vendors</div>' +
    '<h1>Vendors</h1>' +
    '<p class="sub">Merchants from the community wiki — what they sell and buy, grouped by zone.</p>' +
    zones.map((z) => '<h2>' + esc(z) + ' <span class="sample">(' + byZone[z].length + ')</span></h2>' +
      '<div class="card"><table><tbody>' +
      byZone[z].slice().sort((a, b) => a.name.localeCompare(b.name)).map((v) =>
        '<tr><td>' + vendorLink(v.name) + '</td>' +
        '<td class="sample">' + esc(v.desc || v.location || '') + '</td>' +
        '<td class="num sample">' + (v.sells.length ? v.sells.length + ' sold' : '') + '</td></tr>').join('') +
      '</tbody></table></div>').join('');
}

function renderVendor(name) {
  const v = VENDORS.find((x) => x.name === name);
  if (!v) return notFound('vendor', name);
  const meta = [v.race, v.desc].filter(Boolean).join(' · ');
  const sells = v.sells.map((n) => {
    const price = vendorSellPrice(n);
    return '<tr><td>' + (nameToId[n] ? itemLink(nameToId[n], n) : esc(n)) + '</td>' +
      '<td class="num">' + (price != null ? coin(price) : '—') + '</td></tr>';
  }).join('');
  const buys = (v.buys || []).map((b) => '<li>' + esc(b) + '</li>').join('');
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/vendors">vendors</a></div>' +
    '<h1>' + esc(v.name) + '</h1>' +
    '<p class="sub">' + (v.zone ? zoneLink(v.zone) : '') + (v.location ? ' · ' + esc(v.location) : '') + (meta ? ' · ' + esc(meta) : '') + '</p>' +
    (sells ? '<h2>Sells</h2><div class="card"><table><thead><tr><th>Item</th><th class="num">Vendor price</th></tr></thead><tbody>' + sells + '</tbody></table></div>' : '') +
    (buys ? '<h2>Buys</h2><div class="card"><ul class="vbuys">' + buys + '</ul></div>' : '') +
    '<p class="note">From the wiki’s <a href="' + wikiUrl(v.name) + '" target="_blank" rel="noopener">' + esc(v.name) + ' ↗</a> page.</p>';
}

// ---- Crafting-flow (Sankey-ish) — ingredients flow into finished goods ----
const METALS = ['Copper', 'Bronze', 'Tin', 'Iron', 'Steel', 'Silver', 'Gold', 'Platinum'];
const familyOf = (item) => METALS.find((m) => item.includes(m)) || 'Other';

let flowRecipes = [];
let flowDownstream = {}; // item -> Set of itself + everything it crafts into
let flowActive = null;   // currently-traced item (click to toggle)

// Click a node: highlight it + its derivatives, grey the rest. Click again resets.
function flowTrace(item) {
  const svg = document.querySelector('#craftflow svg');
  if (!svg) return;
  if (flowActive === item) {
    flowActive = null;
    svg.classList.remove('tracing');
    svg.querySelectorAll('.fnode, .flink').forEach((el) => el.classList.remove('on', 'off'));
    return;
  }
  flowActive = item;
  const set = flowDownstream[item] || new Set([item]);
  svg.classList.add('tracing');
  svg.querySelectorAll('.fnode').forEach((g) => { const on = set.has(g.dataset.item); g.classList.toggle('on', on); g.classList.toggle('off', !on); });
  svg.querySelectorAll('.flink').forEach((p) => { const on = set.has(p.dataset.from) && set.has(p.dataset.to); p.classList.toggle('on', on); p.classList.toggle('off', !on); });
}

function craftFamilies(recs) {
  const fams = METALS.filter((m) => recs.some((r) => familyOf(r.result.item) === m));
  if (recs.some((r) => familyOf(r.result.item) === 'Other')) fams.push('Other');
  return fams;
}

// Layered node-link diagram: depth = longest path from a raw ingredient. Ribbon
// width grows with the output's value, so you see where worth concentrates.
function craftFlowSvg(recipes) {
  if (!recipes.length) return '<p class="muted">No recipes for this material.</p>';
  const nodes = new Set(), edges = [];
  recipes.forEach((r) => {
    nodes.add(r.result.item);
    r.components.forEach((c) => {
      if (isReusableTool(c.item)) return; // reusable tools aren't part of the crafting flow
      nodes.add(c.item);
      edges.push({ from: c.item, to: r.result.item, value: itemMarketValue(r.result.item).value });
    });
  });
  const incoming = {}; nodes.forEach((n) => (incoming[n] = []));
  edges.forEach((e) => incoming[e.to].push(e.from));
  const depth = {};
  const dep = (n, seen) => {
    if (depth[n] != null) return depth[n];
    if (seen.has(n)) return 0;
    seen.add(n);
    const ins = incoming[n];
    depth[n] = ins.length ? 1 + Math.max.apply(null, ins.map((p) => dep(p, seen))) : 0;
    seen.delete(n);
    return depth[n];
  };
  [...nodes].forEach((n) => dep(n, new Set()));
  const maxD = Math.max(0, ...Object.values(depth));
  const cols = Array.from({ length: maxD + 1 }, () => []);
  [...nodes].sort().forEach((n) => cols[depth[n]].push(n));

  // Downstream set per node (itself + everything it crafts into, transitively),
  // for the click-to-trace highlight.
  const adj = {}; nodes.forEach((n) => (adj[n] = []));
  edges.forEach((e) => adj[e.from].push(e.to));
  flowDownstream = {};
  [...nodes].forEach((start) => {
    const seen = new Set([start]), stack = [start];
    while (stack.length) { const x = stack.pop(); (adj[x] || []).forEach((y) => { if (!seen.has(y)) { seen.add(y); stack.push(y); } }); }
    flowDownstream[start] = seen;
  });

  const NW = 152, NH = 26, VGAP = 12, COLGAP = 232, PADX = 8, PADY = 14;
  const pos = {}; let maxRows = 0;
  cols.forEach((col, ci) => { col.forEach((n, ri) => { pos[n] = { x: PADX + ci * COLGAP, y: PADY + ri * (NH + VGAP) }; }); maxRows = Math.max(maxRows, col.length); });
  const W = PADX * 2 + maxD * COLGAP + NW, H = PADY * 2 + maxRows * (NH + VGAP);
  const maxVal = Math.max(1, ...edges.map((e) => e.value));

  const links = edges.map((e) => {
    const a = pos[e.from], b = pos[e.to];
    const x1 = a.x + NW, y1 = a.y + NH / 2, x2 = b.x, y2 = b.y + NH / 2, dx = (x2 - x1) / 2;
    const wpx = 2 + Math.round((e.value / maxVal) * 8);
    return '<path class="flink" data-from="' + esc(e.from) + '" data-to="' + esc(e.to) + '" d="M' + x1 + ' ' + y1 + ' C' + (x1 + dx) + ' ' + y1 + ',' + (x2 - dx) + ' ' + y2 + ',' + x2 + ' ' + y2 + '" fill="none" stroke="#f0922b" stroke-opacity="0.3" stroke-width="' + wpx + '"/>';
  }).join('');
  const boxes = [...nodes].map((n) => {
    const p = pos[n], isSrc = depth[n] === 0, isFin = depth[n] === maxD;
    const stroke = isSrc ? '#6f9a4a' : isFin ? '#f0922b' : '#4a3320';
    const short = n.length > 23 ? n.slice(0, 22) + '…' : n;
    return '<g class="fnode" data-item="' + esc(n) + '">' +
      '<rect x="' + p.x + '" y="' + p.y + '" width="' + NW + '" height="' + NH + '" rx="5" fill="#2c1e14" stroke="' + stroke + '"/>' +
      '<text x="' + (p.x + 8) + '" y="' + (p.y + NH / 2 + 4) + '" font-size="11" fill="#ece0d2">' + esc(short) + '</text></g>';
  }).join('');
  return '<div class="flow-wrap"><svg viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '">' + links + boxes + '</svg></div>';
}

window.flowPick = (fam) => {
  document.querySelectorAll('.flow-pick').forEach((b) => b.classList.toggle('active', b.dataset.fam === fam));
  const el = $('craftflow');
  if (!el) return;
  flowActive = null;
  el.innerHTML = craftFlowSvg(flowRecipes.filter((r) => familyOf(r.result.item) === fam));
  el.onclick = (e) => {
    const node = e.target.closest('.fnode');
    if (node) flowTrace(node.dataset.item);
    else if (flowActive) flowTrace(flowActive); // click empty space to reset
  };
};

function renderTradeskill(name) {
  const items = DATA.items
    .filter((i) => i.wiki && (i.wiki.tradeskills || []).includes(name))
    .sort((a, b) => a.name.localeCompare(b.name));
  const recs = RECIPES.filter((r) => r.tradeskill === name);
  if (!items.length && !recs.length) return notFound('tradeskill', name);

  flowRecipes = recs;
  const fams = craftFamilies(recs);
  const flowSection = recs.length && fams.length
    ? '<h2>Crafting flow</h2><p class="sub">Ingredients (left) flow into finished goods (right). Pick a material; thicker links = higher output value. Click a box to trace what it crafts into (the rest greys out); click it again or the background to reset.</p>' +
      '<div class="flow-tabs">' + fams.map((f, i) => '<button class="flow-pick' + (i === 0 ? ' active' : '') + '" data-fam="' + esc(f) + '" onclick="flowPick(\'' + esc(f) + '\')">' + esc(f) + '</button>').join('') + '</div>' +
      '<div id="craftflow"></div>'
    : '';

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › tradeskill</div>' +
    '<h1>' + esc(name) + '</h1>' +
    '<p class="sub"><a href="' + wikiUrl(name) + '" target="_blank" rel="noopener">View &amp; Update on the Wiki ↗</a></p>' +
    (recs.length ? levelingPathSection(recs) : '') +
    (recs.length ? '<h2>Recipes</h2>' + recipeTable(recs, false) + marginNote : '') +
    observedTrivialsSection(name) +
    flowSection;
  if (fams.length) flowPick(fams[0]);
}

function notFound(kind, id) {
  $('content').innerHTML = '<div class="crumb"><a href="#/">MnMdb</a></div><h1>Not found</h1>' +
    '<p class="muted">No ' + esc(kind) + ' matching “' + esc(id) + '”.</p>';
}

// ---- Search ----

function renderSearch(q) {
  const query = q.toLowerCase();
  // Resources are now first-class items, so a single item search covers them
  const items = DATA.items.filter((i) => nameMatch(query, i.name)).sort((a, b) => nameRank(query, a.name) - nameRank(query, b.name)).slice(0, 50)
    .map((i) => {
      const bits = [];
      if (i.droppedBy.length) bits.push(i.droppedBy.length + ' source(s)');
      if (i.harvested) bits.push('harvested');
      if (i.prices.length) bits.push('vendor');
      const isResource = i.harvested && !i.droppedBy.length;
      return { kind: isResource ? 'harvest' : 'item', name: i.name, id: i.id, meta: bits.join(' · ') };
    });
  const mobs = Object.entries(DATA.mobs).filter(([m]) => nameMatch(query, m)).slice(0, 20)
    .map(([m, d]) => ({ kind: 'mob', name: m, meta: mobCorpses(d) + ' looted' }));

  const all = [...mobs, ...items];
  if (!all.length) {
    $('content').innerHTML = '<h1>No matches</h1><p class="muted">Nothing found for “' + esc(q) + '”.</p>';
    return;
  }
  $('content').innerHTML = '<h2>' + all.length + ' result' + (all.length === 1 ? '' : 's') + '</h2><div class="results">' +
    all.map((r) => {
      const href = r.kind === 'mob' ? '#/mob/' + encodeURIComponent(r.name)
        : '#/item/' + encodeURIComponent(r.id);
      const label = r.kind === 'harvest' ? 'resource' : r.kind;
      const inner = '<span class="kind ' + r.kind + '">' + label + '</span><span class="name">' + esc(r.name) +
        (r.kind !== 'mob' ? unreleasedTag(r.name) : '') + '</span><span class="meta">' + esc(r.meta) + '</span>';
      return '<a class="result" href="' + href + '">' + inner + '</a>';
    }).join('') + '</div>';
}

// ---- Browse tables (sortable) ----

const browse = { view: null, key: 'name', dir: 1, effect: '' };

const browseCols = {
  items: [
    { key: 'name', label: 'Item' },
    { key: 'best', label: 'Drop Rate', num: true, render: (v) => (v ? Math.round(v * 100) + '%' : '—') },
    { key: 'vendor', label: 'Vendor Value', num: true, render: (v) => (v == null ? '—' : coin(v)) },
    { key: 'sources', label: 'Sources', num: true },
    { key: 'harvested', label: 'Harvested', num: true, render: (v) => v || '—' },
  ],
  gathering: [
    { key: 'name', label: 'Resource' },
    { key: 'harvested', label: 'Harvested', num: true },
    { key: 'zones', label: 'Gathered in', render: (v) => v || '—' },
    { key: 'vendor', label: 'Vendor Value', num: true, render: (v) => (v == null ? '—' : coin(v)) },
  ],
  mobs: [
    { key: 'name', label: 'Mob' },
    { key: 'valuekill', label: 'Value/kill', num: true, render: (v) => coin(v) },
    { key: 'coinkill', label: 'Coin/kill', num: true, render: (v) => coin(v) },
    { key: 'corpses', label: 'Corpses', num: true },
    { key: 'drops', label: 'Drops', num: true },
  ],
};

function browseRows(view) {
  if (view === 'mobs') {
    return Object.entries(DATA.mobs).map(([name, d]) => {
      const v = mobValuePerKill(d);
      return {
        _href: '#/mob/' + encodeURIComponent(name), name, corpses: mobCorpses(d),
        drops: Object.keys(d.drops).length, coinkill: v.coin, valuekill: v.total,
      };
    });
  }
  const items = view === 'gathering' ? DATA.items.filter((i) => i.harvested > 0) : DATA.items;
  return items.map((i) => {
    const prices = i.prices.map((p) => p.copper);
    const max = prices.length ? Math.max.apply(null, prices) : null;
    const min = prices.length ? Math.min.apply(null, prices) : null;
    return {
      _href: '#/item/' + encodeURIComponent(i.id),
      name: i.name,
      sources: i.droppedBy.length,
      best: i.droppedBy.reduce((m, d) => Math.max(m, d.rate || 0), 0),
      vendor: max,                       // regular vendor = best (highest) sell
      shady: min != null && min < max ? min : null, // only if a genuinely lower price was seen
      harvested: i.harvested || 0,
      zones: (i.zones || []).join(', '),
      effect: (i.wiki && i.wiki.effect) || null,
    };
  });
}

// A harvest-rate cell — bar + chance, faded when the yield count is a thin sample.
function harvestRateCell(rate, count, pulls) {
  // Floor the bar so rare yields (well under 1%) still show a visible nub instead
  // of an empty track; the exact % text alongside stays precise.
  const w = rate > 0 ? Math.max(6, Math.min(100, Math.round(rate * 100))) : 0;
  const rough = count < 5;
  return '<span class="rate' + (rough ? ' rough' : '') + '"' + (rough ? ' title="' + count + ' seen — rough estimate"' : '') + '>' +
    '<span class="bar"><span class="fill" style="width:' + w + '%"></span></span>' +
    '<span class="pct">' + (rate * 100).toFixed(rate < 0.1 ? 2 : 0) + '%' + (rough ? ' ~' : '') + '</span></span> ' +
    '<span class="sample">' + count + '/' + pulls + '</span>';
}

// Gathering nodes — a compact, clickable index; full drop tables live on each
// node's page. Each observed harvest cluster is labelled with the wiki node(s) it
// maps to (Copper Vein / Rich Copper Vein, etc.).
function harvestNodesSection() {
  if (!HARVEST_NODES.length) return '';
  const rows = HARVEST_NODES.map((n) => {
    const top = n.yields[0];
    const it = top && itemByName[top.res];
    const wikiNodes = [...new Set(((it && it.wiki && it.wiki.from) || []).filter((f) => NODES[f] || isNodeName(f)).map(collapseNode))];
    const label = wikiNodes.length ? wikiNodes.map(nodeLink).join(' / ') : nodeLink(n.name);
    const rares = n.yields.filter((y) => y.rate < 0.4).length;
    return '<tr><td>' + label + '</td>' +
      '<td class="num sample">' + n.pulls + ' harvests</td>' +
      '<td class="sample">' + (rares ? rares + ' rare yield' + (rares === 1 ? '' : 's') : '—') + '</td>' +
      '<td class="sample">' + esc(n.zones.slice(0, 3).join(', ')) + '</td></tr>';
  }).join('');
  return '<h2>Gathering nodes</h2><p class="sub">Click a node for its full drop table (observed yield rates per harvest).</p>' +
    '<div class="card"><table><thead><tr><th>Node</th><th class="num">Worked</th><th>Rare yields</th><th>Zones</th></tr></thead><tbody>' +
    rows + '</tbody></table></div>';
}

function renderBrowse(view) {
  // On entering a view, default-sort sensibly (mobs by value/kill, others by name)
  if (browse.view !== view) {
    browse.view = view;
    browse.key = view === 'mobs' ? 'valuekill' : 'name';
    browse.dir = view === 'mobs' ? -1 : 1;
  }
  // Items can be filtered by their click/proc/worn effect; when a filter is active
  // we insert an Effect column so the matching ability is visible.
  const effOn = view === 'items' && browse.effect;
  const effCol = { key: 'effect', label: 'Effect', noSort: true, render: (v) => v ? esc(v.name) + (v.trigger ? ' <span class="tag good">' + esc(v.trigger) + '</span>' : '') : '—' };
  const cols = effOn ? [browseCols[view][0], effCol, ...browseCols[view].slice(1)] : browseCols[view];
  let rows = browseRows(view);
  if (effOn) rows = rows.filter((r) => r.effect && (browse.effect === 'any' || r.effect.trigger === browse.effect));
  rows.sort((a, b) => {
    let x = a[browse.key], y = b[browse.key];
    if (typeof x === 'string') return browse.dir * x.localeCompare(y);
    x = x == null ? -1 : x; y = y == null ? -1 : y;
    return browse.dir * (x - y);
  });
  const head = cols.map((c) => {
    if (c.noSort) return '<th class="' + (c.num ? 'num' : '') + '">' + c.label + '</th>';
    const arrow = browse.key === c.key ? (browse.dir > 0 ? ' ▲' : ' ▼') : '';
    return '<th class="' + (c.num ? 'num ' : '') + 'sortable" onclick="setSort(\'' + c.key + '\')">' + c.label + arrow + '</th>';
  }).join('');
  const body = rows.map((r) =>
    '<tr class="rowlink" onclick="location.hash=\'' + r._href.slice(1) + '\'">' +
    cols.map((c) => {
      const v = r[c.key];
      const disp = c.key === 'name' ? '<a href="' + r._href + '">' + esc(v) + '</a>'
        : c.render ? c.render(v) : esc(String(v));
      return '<td class="' + (c.num ? 'num' : '') + '">' + disp + '</td>';
    }).join('') + '</tr>').join('');
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › ' + view + '</div>' +
    '<h1 style="text-transform:capitalize">' + view + ' <span class="sub" style="font-size:15px">' + rows.length + '</span></h1>' +
    (view === 'mobs' ? '<p class="sub">Prefer the art? Browse the <a href="#/bestiary"><b>illustrated Bestiary →</b></a></p>' : '') +
    (view === 'gathering' ? harvestNodesSection() : '') +
    '<h2 style="text-transform:capitalize">' + (view === 'gathering' ? 'All resources' : view) + '</h2>' +
    '<p class="sub">Click a column heading to sort. Click a row to open it.' +
      (view === 'items' ? ' Filter by item effect: <select class="inline-select" onchange="setBrowseEffect(this.value)">' +
        ['', 'any', 'Click', 'Proc', 'Worn'].map((v) => '<option value="' + v + '"' + (browse.effect === v ? ' selected' : '') + '>' +
          (v === '' ? 'Any' : v === 'any' ? 'Has an effect' : v === 'Click' ? 'Clicky' : v === 'Proc' ? 'Proc / combat' : 'Worn') + '</option>').join('') +
        '</select>' + (effOn ? ' · <span class="sample">' + rows.length + ' with an effect</span>' : '') : '') + '</p>' +
    '<div class="card"><table><thead><tr>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

window.setSort = (key) => {
  if (browse.key === key) browse.dir *= -1;
  else { browse.key = key; browse.dir = key === 'name' ? 1 : -1; }
  renderBrowse(browse.view);
};

window.setBrowseEffect = (v) => { browse.effect = v; renderBrowse('items'); };

// ---- Read-only map viewer ----

// Zones the community MnM Atlas (mnmatlas.com) has drawn: our zone name -> its map id.
// They are shown through the Atlas's own embed frame (mnmatlas.com/embed) — its artwork
// is not copied into this site — as the default map for the zone, with our own map and
// its community markers one tab away. Zones the Atlas hasn't drawn keep our map only.
// Each entry is [atlas map id, a marker near the map's centre]. The marker picks the
// Atlas's "mini map" still (/mini/<map>/<marker>.webp — the small image it offers for
// other sites) used as the zone's preview on the Maps page. The last three are zones
// only the Atlas has drawn; they get a page here with no marker map of ours.
// Zone -> [Atlas map id, a marked spot on it whose /mini/ still is the card preview].
// The Atlas sometimes renames or removes spots — a dead still falls back on the card
// (see renderMapsList), and `node tracker/check-atlas-thumbs.js` lists dead ones.
const ATLAS_MAPS = {
  'Night Harbor': ['night-harbor', 'wiki-7'], 'Faelindral': ['faelindral', 'wiki-6'],
  'Evershade Weald': ['evershade-weald', 'community-132'], 'Sungreet Strand': ['sungreet-strand', 'generic-6-10-3'],
  'Shaded Dunes': ['shaded-dunes', 'undead-10-15-1'], 'Fallen Pass': ['fallen-pass', 'ratkin-31-40-8'],
  'Tomb of the Last Wyrmsbane': ['wyrmsbane-tomb', 'jakob-tomb-route-from'], 'Glass Flats': ['glass-flats', 'salt-elementals-30-36-1'],
  'Ancient Crypt': ['ancient-crypt', 'ladder-library-south-floor-1'], 'Scarwood': ['scarwood', 'grinholdt-thorne-grinholdt'],
  'Vale of Zintar': ['vale-of-zintar', 'lake-notables-najarica'], 'Grain Cellar': ['grain-cellar', 'a-sneaky-rat'],
  'Tel Ekir': ['tel-ekir', 'community-360'], "Keeper's Bight": ['keepers-bight', 'farmers-heather'],
  'Fallen Watch': ['fallen-watch', 'splint'],
  'Underdocks': ['underdocks', 'community-167'], "Ail'Vorith": ['ail-vorith', 'grindstone'],
  'Great Cavern Sea': ['great-cavern-sea', 'vhaleth-halkareth'],
  // Drawn by the Atlas since Oct 2026
  'Blacktide Bay': ['blacktide-bay', 'stairs-fortress-floor-1'], 'Caves of Irem': ['caves-of-irem', 'community-751'],
  'Glinting Hollow': ['glinting-hollow', 'community-1097'], 'Grimtide Sanctum': ['grimtide-sanctum', 'link-stairs-1-floor-2'],
  'Infested Crypt': ['infested-crypt', 'web-ladder-floor-1'], 'Rothold': ['rothold', 'main-stair-2'],
  'Shallow Shoals': ['shallow-shoals', 'zaedin-appraiser'], 'Sunken Resort': ['sunken-resort', 'link-a-floor-1'],
  'Blind Midden': ['blind-midden', 'ramp-1-canyon'], 'Undead Keep': ['undead-keep', 'tower-door-outside'],
};
// The World map card uses the Atlas's own share card for its world page (its og:image) —
// an uncaptioned overview, where every world-map /mini/ still is captioned with a dungeon.
const ATLAS_WORLD_THUMB = 'assets/cards/world.jpg?v=3';
const ATLAS_URL = 'https://www.mnmatlas.com/';
const atlasIdOf = (zone) => (ATLAS_MAPS[zone] || [])[0] || null;
const atlasThumb = (zone) => ATLAS_URL + 'mini/' + ATLAS_MAPS[zone][0] + '/' + ATLAS_MAPS[zone][1] + '.webp';
// `path` is "<map id>/?embed=map" for one zone, or "?embed=1" for the whole atlas.
const atlasFrame = (path, title, open) =>
  '<iframe class="atlas-frame" src="' + ATLAS_URL + path + '" title="' + esc(title) + ' · MnM Atlas" width="100%" height="680" style="border:0" loading="lazy" allow="fullscreen; clipboard-write" allowfullscreen></iframe>' +
  '<p class="sub">Map by <a href="' + ATLAS_URL + (open || '') + '" target="_blank" rel="noopener">MnM Atlas ↗</a>, an illustrated community atlas, shown here through its embed. Click the map before scrolling to zoom.</p>';
function renderAtlasWorld() {
  $('content').innerHTML = '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/maps">maps</a> › world</div><h1>World map</h1>' +
    atlasFrame('?embed=1', 'World map');
}

function renderMapsList() {
  const zones = (MAPS.zones || []).slice();
  // Zones only the Atlas has drawn join the list (no map or markers of ours).
  const ours = new Set(zones.map((z) => z.name));
  Object.keys(ATLAS_MAPS).forEach((n) => { if (!ours.has(n)) zones.push({ name: n, atlasOnly: true, markers: [] }); });
  zones.sort((a, b) => a.name.localeCompare(b.name));
  if (!zones.length) {
    return $('content').innerHTML = '<div class="crumb"><a href="#/">MnMdb</a> › maps</div><h1>Zone maps</h1>' +
      '<p class="muted">No maps published yet.</p>';
  }
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › maps</div>' +
    '<h1>Zone maps</h1>' +
    '<p class="sub">Zone maps with marked resource nodes, camps and points of interest. Zones tagged <span class="tag good">Atlas</span> open on the illustrated <a href="' + ATLAS_URL + '" target="_blank" rel="noopener">MnM Atlas ↗</a> map, with our marker map one tab away.</p>' +
    '<div class="mapgrid">' +
    '<a class="mapcard" href="#/atlas"><span class="mapthumb"><img class="atlas-thumb" src="' + ATLAS_URL + ATLAS_WORLD_THUMB + '" alt="" loading="lazy" data-label="World map" /></span><span class="mapname">World map <span class="tag good">Atlas</span></span></a>' +
    zones.map((z) => ATLAS_MAPS[z.name] // Atlas zones preview with the Atlas's own mini-map still
      ? '<a class="mapcard" href="#/map/' + encodeURIComponent(z.name) + '">' +
        '<span class="mapthumb"><img class="atlas-thumb" src="' + atlasThumb(z.name) + '" alt="" loading="lazy" data-label="' + esc(z.name) + '"' +
        (z.image ? ' data-fallback="maps/' + encodeURIComponent(z.image) + mapVer() + '"' : '') + ' /></span>' +
        '<span class="mapname">' + esc(z.name) + ' <span class="tag good">Atlas</span>' +
        (z.markers.length ? ' <span class="sample">' + z.markers.length + ' marks</span>' : '') + '</span></a>'
      : z.comingSoon
      ? '<a class="mapcard soon" href="#/map/' + encodeURIComponent(z.name) + '">' +
        '<span class="mapthumb"><span class="soon-tag">Map coming soon</span></span>' +
        '<span class="mapname">' + esc(z.name) + '</span></a>'
      : '<a class="mapcard" href="#/map/' + encodeURIComponent(z.name) + '">' +
        '<span class="mapthumb"><img src="maps/' + encodeURIComponent(z.image) + mapVer() + '" alt="" loading="lazy" /><span class="mapcount hidden" data-zone="' + esc(z.name) + '"></span></span>' +
        '<span class="mapname">' + esc(z.name) +
        (z.markers.length ? ' <span class="sample">' + z.markers.length + ' marks</span>' : '') + '</span></a>'
    ).join('') + '</div>';
  // An Atlas still that's gone (the Atlas renamed or removed that spot) falls back to our
  // own map image, or to the zone's name, instead of a broken image.
  document.querySelectorAll('img.atlas-thumb').forEach((img) => img.addEventListener('error', () => {
    const fb = img.dataset.fallback;
    if (fb && img.getAttribute('src') !== fb) { img.src = fb; return; }
    const tag = document.createElement('span');
    tag.className = 'soon-tag'; tag.textContent = img.dataset.label || 'Atlas map';
    img.replaceWith(tag);
  }));
  // Badge zones that have extra community maps (total = official + community).
  loadMaps().then((byZone) => {
    document.querySelectorAll('.mapcount[data-zone]').forEach((el) => {
      const extra = (byZone[el.dataset.zone] || []).length;
      if (extra) { el.textContent = (extra + 1) + ' maps'; el.classList.remove('hidden'); }
    });
  });
}

let pendingMap = null;
let mapLightSrc = '';   // current map image, for the click-to-enlarge lightbox

// Map legend: classified gatherables (ore tiers, herb types) become one
// ring-chip per kind present; the plain "Ore" / "Herbs" entry stays only while
// the zone still has unclassified nodes of that category.
function legendHTML(markers, catById, fallback) {
  const kinds = ORE_TIERS.concat(HERB_TYPES, WOOD_TYPES).filter((k) => markers.some((m) => gatherType(m) === k));
  const cats = [...new Set(markers.map((m) => m.category).filter(Boolean))]
    .filter((id) => !GATHERING[id] || markers.some((m) => m.category === id && !gatherType(m)));
  return kinds.map((k) =>
    '<span class="mlg"><span class="mdot mdot-tier" style="--tc:' + k.color + '"></span>' + esc(k.name) + '</span>'
  ).concat(cats.map((id) => {
    const c = catById[id] || fallback;
    return '<span class="mlg"><span class="mdot" style="background:' + c.color + '"></span>' + esc(c.name) + '</span>';
  })).join('');
}

// Marker HTML positioned by percentage of the image's natural size (works at any
// display size — inline map or lightbox).
function markerLayerHTML(markers, nw, nh) {
  return markers.map((m, i) => {
    const tier = gatherType(m); // classified gatherables get a colored ring
    return '<span class="mk' + (m.community ? ' mk-community' : '') + (tier ? ' mk-tier' : '') + (m.mine ? ' mk-mine' : '') + '" data-idx="' + i + '"' + (m.community && m.id ? ' data-id="' + m.id + '" data-label="' + esc(m.label || '') + '"' : '') + ' style="left:' + (m.x / nw * 100) + '%;top:' + (m.y / nh * 100) + '%;--mc:' + m.color + (tier ? ';--tc:' + tier.color + ';--tif:' + tierIconFilter(tier.color) : '') + '" ' +
    'title="' + esc(m.label + (m.notes ? ' — ' + m.notes : '')) + '">' +
    '<span class="mk-ic"><span class="mk-glyph">' + m.icon + '</span></span>' +
    (m.label ? '<span class="mk-lbl">' + esc(m.label) + '</span>' : '') + '</span>';
  }).join('');
}

// Full-size map overlay with zoom + pan. Scroll or +/− to zoom, drag to pan.
// Close with ✕, a backdrop click, or Esc.
function openMapLightbox(src, markers, caption) {
  src = src || mapLightSrc;
  markers = markers || pendingMap || [];
  if (!src || document.querySelector('.lightbox')) return;
  const lb = document.createElement('div');
  lb.className = 'lightbox';
  lb.innerHTML =
    '<button class="lb-close" aria-label="Close">✕</button>' +
    (caption ? '<div class="lb-caption">' + caption + '</div>' : '') +
    '<div class="lb-zoom"><button data-z="out" aria-label="Zoom out">−</button>' +
    '<button data-z="reset" aria-label="Reset">⤢</button>' +
    '<button data-z="in" aria-label="Zoom in">+</button></div>' +
    '<div class="lb-inner"><img src="' + src + '" alt="" /><div class="lb-layer"></div></div>';
  document.body.appendChild(lb);
  const inner = lb.querySelector('.lb-inner'), img = lb.querySelector('img'), layer = lb.querySelector('.lb-layer');

  // Zoom by resizing the IMG itself (the browser re-renders from the full-res
  // source = crisp) and pan with translate only. Transform-scaling instead would
  // just upscale a cached fit-size raster — blurry at any real zoom.
  let scale = 1, tx = 0, ty = 0, fitW = 0;
  const maxScale = () => (fitW && img.naturalWidth) ? Math.max(1, img.naturalWidth / fitW) : 8;
  const apply = () => {
    if (fitW) img.style.width = Math.round(fitW * scale) + 'px';
    inner.style.transform = 'translate(' + tx + 'px,' + ty + 'px)';
    inner.classList.toggle('zoomed', scale > 1);
  };
  const zoom = (f) => { scale = Math.max(1, Math.min(maxScale(), scale * f)); if (scale === 1) { tx = 0; ty = 0; } apply(); };
  const place = () => { layer.innerHTML = markerLayerHTML(markers, img.naturalWidth || 1, img.naturalHeight || 1); };
  const ready = () => {
    fitW = img.clientWidth || Math.min(img.naturalWidth || 1, Math.round(window.innerWidth * 0.98));
    img.style.maxWidth = 'none'; img.style.maxHeight = 'none'; img.style.width = fitW + 'px';
    place();
  };
  img.complete && img.naturalWidth ? requestAnimationFrame(ready) : img.addEventListener('load', ready);

  lb.querySelector('[data-z=in]').onclick = (e) => { e.stopPropagation(); zoom(1.4); };
  lb.querySelector('[data-z=out]').onclick = (e) => { e.stopPropagation(); zoom(1 / 1.4); };
  lb.querySelector('[data-z=reset]').onclick = (e) => { e.stopPropagation(); scale = 1; tx = 0; ty = 0; apply(); };
  lb.addEventListener('wheel', (e) => { e.preventDefault(); zoom(e.deltaY < 0 ? 1.18 : 1 / 1.18); }, { passive: false });

  let dragging = false, moved = false, sx = 0, sy = 0;
  inner.addEventListener('mousedown', (e) => { if (scale <= 1) return; dragging = true; moved = false; sx = e.clientX - tx; sy = e.clientY - ty; e.preventDefault(); });
  const onMove = (e) => { if (!dragging) return; moved = true; tx = e.clientX - sx; ty = e.clientY - sy; apply(); };
  const onUp = () => { dragging = false; };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);

  const close = () => { lb.remove(); document.removeEventListener('keydown', onKey); window.removeEventListener('mousemove', onMove); window.removeEventListener('mouseup', onUp); };
  const onKey = (e) => { if (e.key === 'Escape') close(); else if (e.key === '+' || e.key === '=') zoom(1.4); else if (e.key === '-') zoom(1 / 1.4); };
  document.addEventListener('keydown', onKey);
  lb.addEventListener('click', (e) => {
    if (e.target.closest('.lb-close')) return close();
    if (e.target.closest('.lb-inner') || e.target.closest('.lb-zoom')) return; // map/controls
    if (!moved) close(); // backdrop
  });
}

function renderMapView(name) {
  const z = (MAPS.zones || []).find((x) => x.name === name);
  const atlasId = atlasIdOf(name);
  if (!z && !atlasId) return notFound('map', name);
  if (!z || (z.comingSoon && atlasId)) { // no map of ours, but the Atlas has drawn this zone
    return $('content').innerHTML =
      '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/maps">maps</a> › ' + esc(name) + '</div>' +
      '<h1>' + esc(name) + '</h1>' + atlasFrame(atlasId + '/?embed=map', name, atlasId + '/');
  }
  if (z.comingSoon) {
    return $('content').innerHTML =
      '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/maps">maps</a> › ' + esc(name) + '</div>' +
      '<h1>' + esc(name) + '</h1>' +
      '<div class="mapsoon"><span class="soon-tag big">Map coming soon</span>' +
      '<p class="sub">No map for this zone has been curated yet — check back later.</p></div>';
  }
  const catById = {};
  (MAPS.categories || []).forEach((c) => { catById[c.id] = c; });
  const fallback = { name: 'Other', color: '#b0bec5', icon: '📍' };

  pendingMap = z.markers.map((m) => {
    const c = catById[m.category] || fallback;
    return { x: m.x, y: m.y, label: m.label, notes: m.notes, category: m.category, zone: name, color: c.color, icon: c.icon };
  });
  const legend = legendHTML(pendingMap, catById, fallback);

  const catOptions = (MAPS.categories || [])
    .filter((c) => !(NO_GATHERING_ZONES[name] && (GATHERING[c.id] || c.id === 'fishing')))
    .map((c) => '<option value="' + c.id + '">' + c.icon + ' ' + esc(c.name) + '</option>').join('');

  mapLightSrc = 'maps/' + encodeURIComponent(z.image) + mapVer();
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/maps">maps</a> › ' + esc(name) + '</div>' +
    '<h1>' + esc(name) + '</h1>' +
    // Zones the MnM Atlas covers open on its map; ours (with the community markers and
    // the add-a-marker tools) is the second tab. The choice is remembered per browser.
    (atlasId ? '<div class="map-tabs" id="map-source"><button class="mtab" data-src="atlas">MnM Atlas map</button><button class="mtab" data-src="own">MnMdb marker map</button></div>' +
      '<div id="atlas-map" class="hidden"></div>' : '') +
    '<div id="own-map">' +
    '<div id="map-tabs" class="map-tabs hidden"></div>' +
    '<div class="maptools">' +
      (legend ? '<div class="mlegend">' + legend + '</div>' : '<span class="sub">No markers yet — add the first one.</span>') +
      '<div class="maptool-btns"><span id="add-target" class="add-target hidden"></span>' +
      '<button id="suggest-btn" class="msuggest msuggest-fill">📍 Add a Marker</button>' +
      (SESSION ? '<button id="mymarkers-btn" class="msuggest">📋 My Markers</button>' : '') +
      '<button id="mapsuggest-btn" class="msuggest msuggest-quiet">Submit Map</button></div>' +
    '</div>' +
    '<p id="move-hint" class="sub hidden"></p>' +
    '<div class="mapview" title="Click to enlarge"><img id="mapimg" src="' + mapLightSrc + '" alt="' + esc(name) + ' map" />' +
    '<div id="maplayer"></div></div>' +
    '<p class="sub">Community-submitted markers are reviewed before they appear. <b>Click a marker</b> for its details; click the map itself to view it full size.<span id="map-count"></span></p>' +
    '</div>' +
    '<div id="suggest-modal" class="modal-overlay hidden">' +
      '<div class="modal-card">' +
        '<h3>Add a marker</h3>' +
        '<p id="sp-loc" class="sub"></p>' +
        '<div class="sp-row"><label for="sp-cat">Type</label><select id="sp-cat">' + catOptions + '</select></div>' +
        '<div class="sp-row hidden" id="sp-sub-row"><label for="sp-sub" id="sp-sub-label">Subtype</label><select id="sp-sub"></select></div>' +
        '<div class="sp-row" id="sp-label-row"><label for="sp-label">Label</label><input id="sp-label" maxlength="80" placeholder="e.g. Gnarlroot (named spawn)" /></div>' +
        identityBlock() +
        (SESSION ? '' : '<div id="cf-turnstile" class="cf-ts"></div>') +
        '<div class="sp-actions"><button id="sp-submit" class="primary">Submit for review</button><button id="sp-cancel">Cancel</button></div>' +
        '<div id="sp-status" class="sp-status"></div>' +
      '</div>' +
    '</div>' +
    '<div id="mine-modal" class="modal-overlay hidden"><div class="modal-card">' +
      '<h3>Your markers in ' + esc(name) + '</h3>' +
      '<div id="mine-modal-list"><p class="sub">Loading…</p></div>' +
      '<div class="sp-actions"><button id="mine-close">Close</button></div>' +
    '</div></div>' +
    '<div id="marker-modal" class="modal-overlay hidden"><div class="modal-card">' +
      '<h3>Community marker</h3>' +
      '<p id="mk-modal-info" class="sub"></p>' +
      '<div id="mk-modal-list"></div>' +
      '<div class="sp-actions"><button id="mk-modal-move" class="primary">Move on map</button><button id="mk-modal-close">Close</button></div>' +
    '</div></div>' +
    // Read-only marker info (any visitor clicking a pin) — shows its details plus a
    // link to the mob's page/wiki when the label names a mob we recognise.
    '<div id="mk-info" class="modal-overlay hidden"><div class="modal-card">' +
      '<h3 id="mk-info-title">Marker</h3>' +
      '<div id="mk-info-body"></div>' +
      '<div class="sp-actions"><button id="mk-info-delete" class="danger hidden">Delete my marker</button><button id="mk-info-close">Close</button></div>' +
    '</div></div>' +
    '<div id="map-modal" class="modal-overlay hidden"><div class="modal-card">' +
      '<h3>Submit a map for ' + esc(name) + '</h3>' +
      (SESSION
        ? '<p class="sub">Upload an image of this zone (JPG, PNG or WEBP · max 10 MB). It goes to review before appearing as another map option.</p>' +
          '<div class="sp-row"><label for="mapf-label">Name <span class="muted">(optional)</span></label><input id="mapf-label" maxlength="60" placeholder="e.g. Sewers, or Labeled" /></div>' +
          '<div class="sp-row"><label for="mapf-file">Image</label><input id="mapf-file" type="file" accept="image/png,image/jpeg,image/webp" /></div>' +
          '<div id="mapf-preview" class="mapf-preview hidden"><img id="mapf-img" alt="preview" /></div>' +
          '<div class="sp-actions"><button id="mapf-submit" class="primary">Submit for review</button><button id="mapf-cancel">Cancel</button></div>' +
          '<div id="mapf-status" class="sp-status"></div>'
        : '<p class="sub">Sign in with Discord to suggest a map — uploads need a verified account.</p>' +
          '<div class="sp-signin"><button id="mapf-discord" class="btn-discord">Sign in with Discord</button></div>' +
          '<div class="sp-actions"><button id="mapf-cancel">Close</button></div>') +
    '</div></div>';
  wireMapView(name, catById, fallback);
  if (atlasId) {
    const show = (src) => {
      const atlas = src === 'atlas', box = $('atlas-map');
      if (atlas && !box.innerHTML) box.innerHTML = atlasFrame(atlasId + '/?embed=map', name, atlasId + '/'); // load the frame on first use
      box.classList.toggle('hidden', !atlas);
      $('own-map').classList.toggle('hidden', atlas);
      document.querySelectorAll('#map-source .mtab').forEach((t) => t.classList.toggle('active', t.dataset.src === src));
      try { localStorage.setItem('map-source', src); } catch {}
    };
    document.querySelectorAll('#map-source .mtab').forEach((t) => t.addEventListener('click', () => show(t.dataset.src)));
    let pref = 'atlas'; try { if (localStorage.getItem('map-source') === 'own') pref = 'own'; } catch {}
    show(pref);
  }
}

// Markers are stored in image-pixel coords; place them as percentages once the
// image's natural size is known, so they track the responsive image. Also loads
// approved community markers and wires the "suggest a marker" submission flow.
function wireMapView(name, catById, fallback) {
  const img = document.getElementById('mapimg');
  const layer = document.getElementById('maplayer');
  if (!img || !layer) return;
  const box = img.closest('.mapview');
  const place = () => { layer.innerHTML = markerLayerHTML(pendingMap || [], img.naturalWidth || 1, img.naturalHeight || 1); };
  if (img.complete && img.naturalWidth) place();
  else img.addEventListener('load', place);

  // ---- Multiple maps per zone: official (maps.json) + approved community maps ----
  const zrec = (MAPS.zones || []).find((x) => x.name === name) || {};
  const curated = (pendingMap || []).slice();              // the official map's curated markers
  let zoneCms = [], activeId = 'official';                  // community markers (with mapId) + active map
  const MAPLIST = [{ id: 'official', label: 'Recommended', src: 'maps/' + encodeURIComponent(zrec.image || '') + mapVer() }];
  const markersFor = (id) => id === 'official'
    ? curated.concat(zoneCms.filter((m) => m.mapId === 'official'))
    : zoneCms.filter((m) => m.mapId === id);
  const updateLegend = () => {
    const el = document.querySelector('.mlegend'); if (!el) return;
    el.innerHTML = legendHTML(pendingMap || [], catById, fallback);
  };
  const setAddTarget = () => { const at = document.getElementById('add-target'); const am = MAPLIST.find((x) => x.id === activeId); if (at && am && MAPLIST.length > 1) { at.textContent = 'Adding to: ' + am.label; at.classList.remove('hidden'); } };
  const showMap = (m) => {
    activeId = m.id; mapLightSrc = m.src; pendingMap = markersFor(m.id);
    document.querySelectorAll('#map-tabs .mtab').forEach((t) => t.classList.toggle('active', t.dataset.id === m.id));
    setAddTarget();
    if (img.getAttribute('src') === m.src) { place(); updateLegend(); }
    else { layer.innerHTML = ''; img.addEventListener('load', updateLegend, { once: true }); img.src = m.src; }
  };
  const buildTabs = () => {
    const tabs = document.getElementById('map-tabs'); if (!tabs) return;
    if (MAPLIST.length < 2) { tabs.classList.add('hidden'); return; }
    tabs.classList.remove('hidden');
    tabs.innerHTML = MAPLIST.map((m) => '<button class="mtab' + (m.id === activeId ? ' active' : '') + '" data-id="' + esc(m.id) + '">' + esc(m.label) + (m.submitter ? ' <span class="mtab-by">· ' + esc(m.submitter) + '</span>' : '') + '</button>').join('');
    tabs.querySelectorAll('.mtab').forEach((t) => t.addEventListener('click', () => { const m = MAPLIST.find((x) => x.id === t.dataset.id); if (m && m.id !== activeId) { cancelMove(); exitSuggest(); showMap(m); } }));
    setAddTarget();
  };

  // Convert a click on the responsively-sized image into its native pixel coords.
  const clickToImg = (e) => {
    const rect = img.getBoundingClientRect();
    return {
      px: Math.round((e.clientX - rect.left) / rect.width * (img.naturalWidth || 1)),
      py: Math.round((e.clientY - rect.top) / rect.height * (img.naturalHeight || 1)),
    };
  };

  // ---- Admin: click a community marker to edit / delete / move it (all via a modal) ----
  const moveHint = document.getElementById('move-hint');
  const markerModal = document.getElementById('marker-modal');
  const isAdmin = () => !!(SESSION && SESSION.admin);
  // Admins act with their Discord session (there's no password login).
  const adminAuth = () => ({ session: SESSION.token });
  let moveId = null, moveAuth = null;
  if (isAdmin()) box.classList.add('admin');

  const closeMarkerModal = () => { markerModal.classList.add('hidden'); if (COMMUNITY === null) route(); };
  const openMarkerModal = (m, auth) => {
    const link = mobInfoLink(m.label);
    document.getElementById('mk-modal-info').innerHTML =
      (m.submitter ? 'By ' + esc(m.submitter) + ' · ' : '') + (m.verified ? 'verified ✓' : 'community') + ' · (' + m.x + ', ' + m.y + ')' +
      (link ? ' · <a href="' + link.href + '"' + (link.wiki ? ' target="_blank" rel="noopener"' : '') + '>' + (link.wiki ? 'wiki ↗' : 'mob info →') + '</a>' : '');
    renderMarkerList(document.getElementById('mk-modal-list'), [m], auth, { onDelete: closeMarkerModal });
    document.getElementById('mk-modal-move').onclick = () => { markerModal.classList.add('hidden'); startMove(m, auth); };
    markerModal.classList.remove('hidden');
  };
  if (markerModal) {
    document.getElementById('mk-modal-close').addEventListener('click', closeMarkerModal);
    markerModal.addEventListener('click', (e) => { if (e.target === markerModal) closeMarkerModal(); });
  }

  // Read-only marker detail popup shown when any visitor clicks a pin — includes a
  // "more info" link to the mob's page/wiki when the label names a mob we recognise.
  const infoModal = document.getElementById('mk-info');
  const closeInfo = () => infoModal && infoModal.classList.add('hidden');
  // Ids of the signed-in user's own community markers, so they can click one and
  // delete it (the API also enforces ownership — this just gates the UI).
  let myMarkerIds = new Set();
  const isMine = (m) => !!(m && m.community && m.id != null && SESSION && myMarkerIds.has(String(m.id)));
  const deleteMyMarker = async (m, delBtn) => {
    delBtn.disabled = true; delBtn.textContent = 'Deleting…';
    try {
      const r = await fetch(API_BASE + '/marker/delete', Object.assign({ method: 'POST' }, markerAuthReq({ session: SESSION.token }, { id: +m.id })));
      if (r.ok) { COMMUNITY = null; closeInfo(); route(); }
      else { delBtn.disabled = false; delBtn.textContent = 'Couldn’t delete — try again'; }
    } catch { delBtn.disabled = false; delBtn.textContent = 'Couldn’t delete — try again'; }
  };
  const openMarkerInfo = (m) => {
    if (!m || !infoModal) return;
    const cat = (MAPS.categories || []).find((c) => c.id === m.category);
    const link = mobInfoLink(m.label);
    const mine = isMine(m);
    document.getElementById('mk-info-title').textContent = m.label || 'Marker';
    document.getElementById('mk-info-body').innerHTML =
      (mine ? '<div class="mk-inforow"><b>Your marker</b></div>' : '') +
      (cat ? '<div class="mk-inforow"><span class="mdot" style="background:' + cat.color + '"></span>' + esc(cat.name) + '</div>' : '') +
      // Skip a note that's just a bare URL when we already show a proper mob link (some
      // curated markers stored the mob-page URL here); otherwise show it, linkified.
      (m.notes && !(link && /^https?:\/\/\S+$/.test(m.notes.trim())) ? '<div class="mk-inforow">' + linkify(m.notes) + '</div>' : '') +
      (m.submitter ? '<div class="mk-inforow muted">Added by ' + esc(m.submitter) + (m.verified ? ' · verified ✓' : '') + '</div>' : '') +
      (link
        ? '<div class="mk-inforow"><a class="mk-infolink" href="' + link.href + '"' + (link.wiki ? ' target="_blank" rel="noopener"' : '') + '>' +
          (link.wiki ? '📖 Look up “' + esc(m.label) + '” on the wiki ↗' : '→ View “' + esc(m.label) + '” — drops, level &amp; more') + '</a></div>'
        : '');
    const delBtn = document.getElementById('mk-info-delete');
    if (delBtn) {
      delBtn.classList.toggle('hidden', !mine);
      delBtn.disabled = false; delBtn.textContent = 'Delete my marker';
      delBtn.onclick = mine ? () => deleteMyMarker(m, delBtn) : null;
    }
    infoModal.classList.remove('hidden');
  };
  if (infoModal) {
    document.getElementById('mk-info-close').addEventListener('click', closeInfo);
    infoModal.addEventListener('click', (e) => { if (e.target === infoModal) closeInfo(); });
  }
  // Load which community markers belong to the signed-in user, then tag them so their
  // pins get a "yours" highlight and the click popup offers Delete.
  const tagMine = () => { (zoneCms || []).forEach((m) => { m.mine = myMarkerIds.has(String(m.id)); }); place(); };
  if (SESSION) {
    fetch(API_BASE + '/my-markers', Object.assign({ method: 'POST' }, markerAuthReq({ session: SESSION.token }, {})))
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j && j.markers) { myMarkerIds = new Set(j.markers.map((x) => String(x.id))); tagMine(); } })
      .catch(() => {});
  }

  const startMove = (m, auth) => {
    moveId = m.id; moveAuth = auth; box.classList.add('moving');
    moveHint.textContent = 'Click the correct spot for “' + (m.label || 'this marker') + '” · Esc to cancel';
    moveHint.classList.remove('hidden');
  };
  const cancelMove = () => { moveId = null; moveAuth = null; box.classList.remove('moving'); moveHint.classList.add('hidden'); };
  const reposition = async (id, x, y) => {
    moveHint.textContent = 'Saving…';
    try {
      const r = await fetch(API_BASE + '/marker/edit', Object.assign({ method: 'POST' }, markerAuthReq(moveAuth || {}, { id: +id, x, y })));
      if (r.ok) { COMMUNITY = null; moveId = null; moveAuth = null; box.classList.remove('moving'); route(); }
      else { const j = await r.json().catch(() => ({})); moveHint.textContent = '✗ ' + (j.error || ('Error ' + r.status)); }
    } catch { moveHint.textContent = '✗ Network error — try again.'; }
  };
  document.addEventListener('keydown', function onKey(e) {
    if (!document.body.contains(box)) return document.removeEventListener('keydown', onKey);
    if (e.key === 'Escape' && moveId != null) cancelMove();
  });

  // This zone's community markers (each tagged with its map), then its community maps.
  loadCommunity().then((c) => {
    zoneCms = (c[name] || []).map((m) => {
      const cat = catById[m.category] || fallback;
      return { id: m.id, mapId: m.map_id || 'official', x: m.x, y: m.y, label: m.label, category: m.category, zone: name, submitter: m.submitter, verified: m.verified, color: cat.color, icon: cat.icon, community: true };
    });
    pendingMap = markersFor(activeId); tagMine(); updateLegend(); // tagMine() re-renders (place) with any "yours" highlights
  });
  loadMaps().then((byZone) => {
    (byZone[name] || []).forEach((m) => MAPLIST.push(m));
    buildTabs();
    const cnt = document.getElementById('map-count');
    if (cnt && MAPLIST.length > 1) cnt.textContent = ' · ' + MAPLIST.length + ' maps for this zone.';
  });

  // ---- Suggest-a-marker mode ----
  const btn = document.getElementById('suggest-btn');
  const modal = document.getElementById('suggest-modal');
  const loc = document.getElementById('sp-loc');
  const status = document.getElementById('sp-status');
  let suggestMode = false, pin = null, tsId = null;

  const exitSuggest = () => {
    suggestMode = false;
    box.classList.remove('suggesting');
    btn.textContent = '📍 Add a Marker'; btn.classList.remove('active');
    modal.classList.add('hidden');
    if (pin) { pin.remove(); pin = null; }
    if (tsId != null && window.turnstile) { try { turnstile.remove(tsId); } catch {} tsId = null; }
    status.textContent = ''; status.className = 'sp-status';
  };
  modal.addEventListener('click', (e) => { if (e.target === modal) exitSuggest(); });
  btn.addEventListener('click', () => {
    if (suggestMode) return exitSuggest();
    cancelMove();                         // leave move-mode before adding a new marker
    suggestMode = true;
    box.classList.add('suggesting');
    btn.textContent = '✕ Cancel'; btn.classList.add('active');
  });

  box.addEventListener('click', (e) => {
    // Admin reposition: a click while moving drops the marker at the new spot…
    if (moveId != null) { const { px, py } = clickToImg(e); reposition(moveId, px, py); return; }
    // An admin click on SOMEONE ELSE'S community pin opens the edit/delete/move
    // moderation modal; your own markers fall through to the quick delete popup below.
    if (isAdmin() && !suggestMode) {
      const hitc = e.target.closest('.mk-community');
      if (hitc && hitc.dataset.id) {
        const mk = (pendingMap || []).find((m) => m.community && String(m.id) === hitc.dataset.id);
        if (mk && !isMine(mk)) { openMarkerModal(mk, adminAuth()); return; }
      }
    }
    if (!suggestMode) {
      // Clicking a pin shows its details (+ a mob link); clicking the map enlarges it.
      const hit = e.target.closest('.mk');
      if (hit && hit.dataset.idx != null) { openMarkerInfo((pendingMap || [])[+hit.dataset.idx]); return; }
      return openMapLightbox();
    }
    const { px, py } = clickToImg(e);
    if (!pin) { pin = document.createElement('span'); pin.className = 'mk mk-temp'; box.appendChild(pin); }
    pin.style.left = (px / (img.naturalWidth || 1) * 100) + '%';
    pin.style.top = (py / (img.naturalHeight || 1) * 100) + '%';
    pin.dataset.x = px; pin.dataset.y = py;
    loc.textContent = name + ' · (' + px + ', ' + py + ')';
    modal.classList.remove('hidden');
    if (!SESSION && TURNSTILE_SITE_KEY && window.turnstile && tsId == null) { try { tsId = turnstile.render('#cf-turnstile', { sitekey: TURNSTILE_SITE_KEY }); } catch {} }
    document.getElementById('sp-label').focus();
  });

  // Gathering types pick a fixed subtype instead of typing a name — the subtype
  // select replaces the label field (see GATHERING); other types keep the label.
  const spCat = document.getElementById('sp-cat');
  const spSub = document.getElementById('sp-sub');
  const spSubRow = document.getElementById('sp-sub-row');
  const spLabelRow = document.getElementById('sp-label-row');
  const syncSubtype = () => {
    const g = GATHERING[spCat.value];
    spSubRow.classList.toggle('hidden', !g);
    spLabelRow.classList.toggle('hidden', !!g);
    if (g) {
      document.getElementById('sp-sub-label').textContent = g.prompt;
      spSub.innerHTML = '<option value="">Not sure</option>' +
        g.options.map((o) => '<option>' + esc(o) + '</option>').join('');
    }
  };
  spCat.addEventListener('change', syncSubtype); syncSubtype();

  document.getElementById('sp-cancel').addEventListener('click', exitSuggest);
  const discordBtn = document.getElementById('sp-discord');
  if (discordBtn) discordBtn.addEventListener('click', () => { location.href = API_BASE + '/auth/discord/start'; });
  const signoutBtn = document.getElementById('sp-signout');
  if (signoutBtn) signoutBtn.addEventListener('click', () => { exitSuggest(); signOut(); route(); });
  document.getElementById('sp-submit').addEventListener('click', async () => {
    if (!pin) { status.textContent = 'Click the map to place your pin first.'; status.className = 'sp-status err'; return; }
    const g = GATHERING[spCat.value];
    // Gathering: the subtype is the label ("Copper", "Lionleaf", …); an unsure
    // pick falls back to the category name so the marker lands in neutral style.
    const label = g
      ? (spSub.value || (catById[spCat.value] || fallback).name)
      : document.getElementById('sp-label').value.trim();
    if (!label) { status.textContent = 'Please add a label.'; status.className = 'sp-status err'; return; }
    const nameEl = document.getElementById('sp-name');
    const body = {
      zone: name, map_id: activeId, x: +pin.dataset.x, y: +pin.dataset.y,
      category: document.getElementById('sp-cat').value, label,
      submitter: (!SESSION && nameEl) ? (nameEl.value.trim() || undefined) : undefined,
      session: SESSION ? SESSION.token : undefined,
      turnstile: (window.turnstile && tsId != null) ? turnstile.getResponse(tsId) : undefined,
    };
    status.textContent = 'Submitting…'; status.className = 'sp-status';
    try {
      const r = await fetch(API_BASE + '/submit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      });
      if (r.ok) {
        const res = await r.json().catch(() => ({}));
        if (res.status === 'approved') {
          status.textContent = '✓ Added — it’s live on the map! Refreshing…'; status.className = 'sp-status ok';
          COMMUNITY = null;
          setTimeout(() => { exitSuggest(); route(); }, 1500);
        } else {
          status.textContent = '✓ Thanks! Your marker is pending review.'; status.className = 'sp-status ok';
          setTimeout(exitSuggest, 2400);
        }
      } else {
        const j = await r.json().catch(() => ({}));
        status.textContent = '✗ ' + (j.error || ('Error ' + r.status)); status.className = 'sp-status err';
      }
    } catch { status.textContent = '✗ Network error — please try again.'; status.className = 'sp-status err'; }
  });

  // My Markers — a per-zone modal for signed-in users to edit/delete their own pins here.
  const myBtn = document.getElementById('mymarkers-btn');
  const mineModal = document.getElementById('mine-modal');
  if (myBtn && mineModal) {
    const closeMine = () => { mineModal.classList.add('hidden'); if (COMMUNITY === null) route(); };
    myBtn.addEventListener('click', async () => {
      mineModal.classList.remove('hidden');
      const listEl = document.getElementById('mine-modal-list');
      listEl.innerHTML = '<p class="sub">Loading…</p>';
      let j;
      try { j = await (await fetch(API_BASE + '/my-markers', Object.assign({ method: 'POST' }, markerAuthReq({ session: SESSION.token }, {})))).json(); }
      catch { listEl.innerHTML = '<p class="sp-status err">Network error — try again.</p>'; return; }
      const mine = (j.markers || []).filter((m) => m.zone === name);
      if (!mine.length) { listEl.innerHTML = '<p class="sub">You haven’t added any markers in ' + esc(name) + ' yet.</p>'; return; }
      renderMarkerList(listEl, mine, { session: SESSION.token });
    });
    document.getElementById('mine-close').addEventListener('click', closeMine);
    mineModal.addEventListener('click', (e) => { if (e.target === mineModal) closeMine(); });
  }

  // ---- Suggest a map: upload an image of this zone for review (signed-in only) ----
  const mapBtn = document.getElementById('mapsuggest-btn');
  const mapModal = document.getElementById('map-modal');
  if (mapBtn && mapModal) {
    const closeMap = () => mapModal.classList.add('hidden');
    mapBtn.addEventListener('click', () => mapModal.classList.remove('hidden'));
    document.getElementById('mapf-cancel').addEventListener('click', closeMap);
    mapModal.addEventListener('click', (e) => { if (e.target === mapModal) closeMap(); });
    const dc = document.getElementById('mapf-discord');
    if (dc) dc.addEventListener('click', () => { location.href = API_BASE + '/auth/discord/start'; });
    const fileEl = document.getElementById('mapf-file');
    if (fileEl) {
      const mstatus = document.getElementById('mapf-status');
      const preview = document.getElementById('mapf-preview');
      const pimg = document.getElementById('mapf-img');
      let dims = null;
      fileEl.addEventListener('change', () => {
        const f = fileEl.files[0]; mstatus.textContent = ''; mstatus.className = 'sp-status'; dims = null;
        if (!f) { preview.classList.add('hidden'); return; }
        const url = URL.createObjectURL(f);
        pimg.onload = () => { dims = { w: pimg.naturalWidth, h: pimg.naturalHeight }; URL.revokeObjectURL(url); };
        pimg.src = url; preview.classList.remove('hidden');
      });
      document.getElementById('mapf-submit').addEventListener('click', async () => {
        const f = fileEl.files[0];
        if (!f) { mstatus.textContent = 'Choose an image first.'; mstatus.className = 'sp-status err'; return; }
        // Always compress in the browser first, so a map is never stored (or made markable) huge.
        mstatus.textContent = 'Compressing…'; mstatus.className = 'sp-status';
        const comp = await compressMapImage(f, 4800, 0.82);
        const fd = new FormData();
        fd.set('zone', name);
        fd.set('label', document.getElementById('mapf-label').value.trim());
        fd.set('session', SESSION.token);
        if (comp) {
          fd.set('width', comp.width); fd.set('height', comp.height);
          fd.set('image', comp.blob, (f.name.replace(/\.[^.]+$/, '') || 'map') + '.' + comp.ext);
        } else {
          if (f.size > 10 * 1024 * 1024) { mstatus.textContent = 'That image is over 10 MB and couldn’t be compressed here — please shrink it and retry.'; mstatus.className = 'sp-status err'; return; }
          if (dims) { fd.set('width', dims.w); fd.set('height', dims.h); }
          fd.set('image', f, f.name);
        }
        mstatus.textContent = 'Uploading…'; mstatus.className = 'sp-status';
        try {
          const r = await fetch(API_BASE + '/map/submit', { method: 'POST', body: fd });
          if (r.ok) {
            const res = await r.json().catch(() => ({}));
            if (res.status === 'approved') {
              mstatus.textContent = '✓ Added — it’s live! Refreshing…'; mstatus.className = 'sp-status ok';
              ZONEMAPS = null; setTimeout(() => { closeMap(); route(); }, 1500);
            } else {
              mstatus.textContent = '✓ Thanks! Your map is pending review.'; mstatus.className = 'sp-status ok';
              setTimeout(closeMap, 2400);
            }
          } else {
            const j = await r.json().catch(() => ({}));
            mstatus.textContent = '✗ ' + (j.error || ('Error ' + r.status)); mstatus.className = 'sp-status err';
          }
        } catch { mstatus.textContent = '✗ Network error — please try again.'; mstatus.className = 'sp-status err'; }
      });
    }
  }
}

// ---- Moderation — a private page (#/moderate, not linked in the nav), for Discord
// admins only: their session token is the bearer. The site owner (OWNER_DISCORD_IDS on
// the API) also manages who the admins are. There is no password login. ----
function renderModerate() {
  const creds = SESSION && SESSION.admin ? SESSION.token : '';
  const isSuper = !!(SESSION && SESSION.owner);             // the owner can promote/demote admins
  const adminAuth = { session: SESSION && SESSION.token };
  if (!creds) {
    $('content').innerHTML =
      '<h1>Moderation</h1>' +
      (SESSION
        ? '<p class="sub">Signed in as <b>' + esc(SESSION.name) + '</b>. This account isn’t an admin.</p>'
        : '<p class="sub">Admins sign in with Discord to review submissions.</p>' +
          '<div class="sp-signin"><button id="mod-discord" class="btn-discord">Sign in with Discord</button></div>');
    const dc = $('mod-discord'); if (dc) dc.addEventListener('click', () => { location.href = API_BASE + '/auth/discord/start'; });
    return;
  }
  $('content').innerHTML =
    '<div class="modbar"><h1>Moderation</h1><span class="modwho">' + (isSuper ? 'owner' : 'admin') + ' · ' + esc(SESSION.name) + '</span><button id="mod-signout">Sign out</button></div>' +
    '<div id="mod-trusted" class="modtrusted"></div>' +
    (isSuper ? '<div id="mod-admins" class="modtrusted"></div>' : '') +
    '<div id="mod-maps"></div>' +
    '<div id="mod-contrib"></div>' +
    '<div id="mod-list"><p class="sub">Loading…</p></div>' +
    '<div class="modmanage"><button id="mod-manage-btn">⚙ Manage approved markers</button><div id="mod-manage"></div></div>' +
    '<div class="modmanage"><button id="mod-maps-btn">⚙ Manage approved maps</button><div id="mod-maps-manage"></div></div>';
  $('mod-signout').addEventListener('click', () => { signOut(); renderModerate(); });
  $('mod-manage-btn').addEventListener('click', async () => {
    const box = $('mod-manage'), btn = $('mod-manage-btn');
    if (box.dataset.open === '1') { box.innerHTML = ''; box.dataset.open = '0'; btn.textContent = '⚙ Manage approved markers'; return; }
    box.dataset.open = '1'; btn.textContent = '▾ Hide approved markers'; box.innerHTML = '<p class="sub">Loading…</p>';
    let j; try { j = await (await fetch(API_BASE + '/admin/markers', { headers: { Authorization: 'Bearer ' + creds } })).json(); }
    catch { box.innerHTML = '<p class="sp-status err">Network error.</p>'; return; }
    renderMarkerList(box, j.markers || [], adminAuth, { showView: true });
  });
  $('mod-maps-btn').addEventListener('click', () => {
    const box = $('mod-maps-manage'), btn = $('mod-maps-btn');
    if (box.dataset.open === '1') { box.innerHTML = ''; box.dataset.open = '0'; btn.textContent = '⚙ Manage approved maps'; return; }
    box.dataset.open = '1'; btn.textContent = '▾ Hide approved maps'; box.innerHTML = '<p class="sub">Loading…</p>';
    loadApprovedMaps(creds, box);
  });
  if (isSuper) loadAdmins(creds);
  loadTrusted(creds, isSuper);
  loadPending(creds, isSuper);
  loadPendingMaps(creds);
  loadContributors(creds);
}

// Play-data contributors (MnM Map's opt-in sharing). New installs wait here once;
// approving one accepts everything it shares from then on. Approved ones fold away
// under a toggle with Stop counting (reject) / Delete (removes the install's data).
async function loadContributors(creds) {
  const el = $('mod-contrib'); if (!el) return;
  let j; try { j = await (await fetch(API_BASE + '/admin/contributors', { headers: { Authorization: 'Bearer ' + creds } })).json(); } catch { return; }
  const all = j.contributors || [];
  if (!all.length) { el.innerHTML = ''; return; }
  // Needs a look: new contributors, and anyone whose typed-in credit name is waiting for an OK.
  const needs = (c) => c.status === 'pending' || !!c.credit_review;
  const pending = all.filter(needs), rest = all.filter((c) => !needs(c));
  const when = (s) => String(s || '').replace('T', ' ').replace(/\..*$/, '').slice(0, 16);
  const card = (c) => '<div class="modcard modcontrib" data-id="' + esc(c.id) + '">' +
    '<div class="modinfo">' +
      '<div class="modlabel">' + esc((c.characters || []).join(', ') || 'unknown character') +
        (c.discord_name ? ' <span class="vbadge">✓ Discord: ' + esc(c.discord_name) + '</span>' : '') +
        (c.status !== 'pending' ? ' <span class="pill">' + esc(c.status) + '</span>' : '') + '</div>' +
      '<div class="modmeta">' + (c.events || 0).toLocaleString() + ' events · ' + (c.kills || 0).toLocaleString() + ' kills · ' + (c.items || 0) + ' items · ' + esc((c.servers || []).join(', ') || 'no server') +
        (c.credit_name ? ' · credit as <b>' + esc(c.credit_name) + '</b>' + (c.credit_review ? ' <span class="pill">typed name, not shown until OK’d</span>' : '') : ' · anonymous') + '</div>' +
      '<div class="modmeta muted">last shared ' + esc(when(c.updated_at)) + ' UTC · joined ' + esc(when(c.created_at)) + ' UTC</div>' +
      '<div class="modactions">' +
        (c.status !== 'approved' ? '<button class="primary" data-cact="approve">Approve</button>' : '') +
        (c.credit_review ? '<button data-cact="approve-name" title="Let this typed-in name appear in the site’s thank-you list">OK name</button>' : '') +
        (c.status !== 'rejected' ? '<button class="danger" data-cact="reject">' + (c.status === 'approved' ? 'Stop counting' : 'Reject') + '</button>' : '') +
        '<button data-cact="delete" title="Remove this install and everything it shared">Delete data</button>' +
      '</div></div></div>';
  el.innerHTML =
    (pending.length ? '<h2 class="modsub">Play-data contributors <span class="pill">' + pending.length + '</span></h2>' +
      '<p class="sub">Players sharing drop data from MnM Map. Approve once; their later shares count automatically.</p>' + pending.map(card).join('') : '') +
    (rest.length ? '<div class="modmanage"><button id="mod-contrib-btn">⚙ Manage contributors (' + rest.length + ')</button><div id="mod-contrib-manage" hidden>' + rest.map(card).join('') + '</div></div>' : '');
  const tog = $('mod-contrib-btn');
  if (tog) tog.addEventListener('click', () => { const b = $('mod-contrib-manage'); b.hidden = !b.hidden; });
  el.querySelectorAll('.modcontrib').forEach((cardEl) => {
    cardEl.querySelectorAll('[data-cact]').forEach((b) => b.addEventListener('click', async () => {
      const act = b.dataset.cact;
      cardEl.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch(API_BASE + '/admin/contributors/' + act, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ id: cardEl.dataset.id }) });
        if (r.ok) {
          cardEl.classList.add('done');
          cardEl.querySelector('.modactions').innerHTML = '<span class="sp-status ok">' +
            (act === 'approve' ? 'Approved ✓ — included in the next 6-hourly update' : act === 'approve-name' ? 'Name OK’d ✓ — shows from the next update'
              : act === 'reject' ? 'No longer counted' : 'Deleted') + '</span>';
        } else cardEl.querySelectorAll('button').forEach((x) => (x.disabled = false));
      } catch { cardEl.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
    }));
  });
}

// Pending map submissions — image preview + Approve / Reject. Shows nothing when empty.
async function loadPendingMaps(creds) {
  const el = $('mod-maps'); if (!el) return;
  let j; try { j = await (await fetch(API_BASE + '/admin/maps/pending', { headers: { Authorization: 'Bearer ' + creds } })).json(); } catch { return; }
  const items = j.pending || [];
  if (!items.length) { el.innerHTML = ''; return; }
  el.innerHTML = '<h2 class="modsub">Map submissions <span class="pill">' + items.length + '</span></h2>' + items.map((m) =>
    '<div class="modmapcard" data-id="' + m.id + '">' +
      '<a class="modmapthumb" href="' + API_BASE + m.url + '" target="_blank" rel="noopener"><img src="' + API_BASE + m.url + '" alt="" loading="lazy" /></a>' +
      '<div class="modinfo">' +
        '<div class="modlabel">' + esc(m.zone) + (m.label ? ' · ' + esc(m.label) : '') + '</div>' +
        '<div class="modmeta">' + (m.width && m.height ? m.width + '×' + m.height + ' · ' : '') + (m.submitter ? 'by ' + esc(m.submitter) : '') + '</div>' +
        '<div class="modactions"><button class="primary" data-mact="approve">Approve</button><button class="danger" data-mact="reject">Reject</button></div>' +
      '</div></div>'
  ).join('');
  el.querySelectorAll('.modmapcard').forEach((card) => {
    card.querySelectorAll('[data-mact]').forEach((b) => b.addEventListener('click', async () => {
      const id = +card.dataset.id, act = b.dataset.mact;
      card.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch(API_BASE + '/admin/maps/' + act, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ id }) });
        if (r.ok) { ZONEMAPS = null; card.classList.add('done'); card.querySelector('.modactions').innerHTML = '<span class="sp-status ok">' + (act === 'approve' ? 'Approved ✓ — now a map option' : 'Rejected') + '</span>'; }
        else card.querySelectorAll('button').forEach((x) => (x.disabled = false));
      } catch { card.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
    }));
  });
}

// Approved community maps — delete (also purges the R2 image).
async function loadApprovedMaps(creds, box) {
  let j; try { j = await (await fetch(API_BASE + '/admin/maps', { headers: { Authorization: 'Bearer ' + creds } })).json(); }
  catch { box.innerHTML = '<p class="sp-status err">Network error.</p>'; return; }
  const items = j.maps || [];
  if (!items.length) { box.innerHTML = '<p class="sub">No approved community maps yet.</p>'; return; }
  box.innerHTML = items.map((m) =>
    '<div class="mmrow" data-id="' + m.id + '">' +
      '<a class="modmapthumb sm" href="' + API_BASE + m.url + '" target="_blank" rel="noopener"><img src="' + API_BASE + m.url + '" alt="" /></a>' +
      '<span class="mmlabel">' + esc(m.zone) + (m.label ? ' · ' + esc(m.label) : '') + '</span>' +
      '<span class="mmmeta muted">' + (m.submitter ? 'by ' + esc(m.submitter) : '') + '</span>' +
      '<span class="mmbtns"><button class="danger" data-mdel>Delete</button></span></div>'
  ).join('');
  box.querySelectorAll('.mmrow').forEach((row) => {
    row.querySelector('[data-mdel]').addEventListener('click', async () => {
      if (!confirm('Delete this map? Any markers placed on it will be orphaned.')) return;
      row.querySelector('button').disabled = true;
      try { const r = await fetch(API_BASE + '/admin/maps/delete', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ id: +row.dataset.id }) });
        if (r.ok) { ZONEMAPS = null; row.remove(); } else row.querySelector('button').disabled = false; } catch { row.querySelector('button').disabled = false; }
    });
  });
}

// The per-user admin chips (owner only): promote by trusting first, demote with ✕.
async function loadAdmins(creds) {
  const el = $('mod-admins');
  if (!el) return;
  let j; try { j = await (await fetch(API_BASE + '/admin/admins', { headers: { Authorization: 'Bearer ' + creds } })).json(); } catch { return; }
  const list = j.admins || [];
  el.innerHTML = '<span class="modtrusted-lbl">Admins</span> ' +
    (list.length
      ? list.map((a) => '<span class="trustchip trustchip-admin">' + esc(a.name || a.discord_id) + '<button data-demote="' + esc(String(a.discord_id)) + '" title="Remove admin" aria-label="Remove">✕</button></span>').join('')
      : '<span class="muted">none yet — use ⬆ Make admin on a verified person below.</span>');
  el.querySelectorAll('[data-demote]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fetch(API_BASE + '/admin/demote', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ discord_id: b.dataset.demote }) }); } catch {}
    loadAdmins(creds);
  }));
}

async function loadPending(creds, isSuper) {
  const list = $('mod-list');
  let j;
  try {
    const r = await fetch(API_BASE + '/admin/pending', { headers: { Authorization: 'Bearer ' + creds } });
    if (r.status === 401) { signOut(); list.innerHTML = '<p class="sp-status err">Your Discord sign-in expired. Sign in again.</p>'; setTimeout(renderModerate, 1500); return; }
    j = await r.json();
  } catch { list.innerHTML = '<p class="sp-status err">Network error — try again.</p>'; return; }
  const items = j.pending || [];
  if (!items.length) { list.innerHTML = '<p class="sub">🎉 Queue is clear — nothing pending.</p>'; return; }
  const catById = {}; (MAPS.categories || []).forEach((c) => { catById[c.id] = c; });
  list.innerHTML = '<p class="sub">' + items.length + ' pending</p>' + items.map((m) => {
    const c = catById[m.category] || { name: m.category, color: '#b0bec5', icon: '📍' };
    const z = (MAPS.zones || []).find((x) => x.name === m.zone);
    const preview = z && z.image
      ? '<div class="modprev"><img src="maps/' + encodeURIComponent(z.image) + mapVer() + '" alt="" />' +
        '<span class="mk mk-temp modpin" data-px="' + m.x + '" data-py="' + m.y + '"></span></div>'
      : '<div class="modprev modprev-none">no map</div>';
    return '<div class="modcard" data-id="' + m.id + '">' + preview +
      '<div class="modinfo">' +
        '<div class="modlabel"><span class="mdot" style="background:' + c.color + '"></span>' + esc(m.label) + (m.verified ? ' <span class="vbadge">✓ verified</span>' : '') + '</div>' +
        '<div class="modmeta">' + esc(c.name) + ' · ' + esc(m.zone) + ' · (' + m.x + ', ' + m.y + ')' + (m.submitter ? ' · by ' + esc(m.submitter) : '') + '</div>' +
        '<div class="modmeta muted">' + esc(String(m.created_at || '').replace('T', ' ').replace(/\..*$/, '')) + ' UTC</div>' +
        '<div class="modactions"><button class="primary" data-act="approve">Approve</button>' +
        '<button class="danger" data-act="reject">Reject</button>' +
        (m.verified && m.discord_id ? '<button class="trustbtn" data-trust="' + esc(String(m.discord_id)) + '" data-name="' + esc(m.submitter || '') + '">★ Trust ' + esc(m.submitter || 'this user') + '</button>' : '') +
        (isSuper && m.verified && m.discord_id ? '<button class="adminbtn" data-makeadmin="' + esc(String(m.discord_id)) + '" data-name="' + esc(m.submitter || '') + '">⬆ Make admin</button>' : '') +
        '</div>' +
      '</div></div>';
  }).join('');
  // position each preview pin once its image knows its natural size
  list.querySelectorAll('.modpin').forEach((pin) => {
    const img = pin.previousElementSibling;
    const pos = () => { pin.style.left = (pin.dataset.px / (img.naturalWidth || 1) * 100) + '%'; pin.style.top = (pin.dataset.py / (img.naturalHeight || 1) * 100) + '%'; };
    if (img.complete && img.naturalWidth) pos(); else img.addEventListener('load', pos);
  });
  const byId = {}; items.forEach((m) => (byId[m.id] = m));
  list.querySelectorAll('.modcard').forEach((card) => {
    const m = byId[+card.dataset.id];
    const c = catById[m.category] || { name: m.category, color: '#b0bec5', icon: '📍' };
    const z = (MAPS.zones || []).find((x) => x.name === m.zone);
    const prev = card.querySelector('.modprev');
    if (prev && z && z.image) {
      prev.classList.add('zoomable'); prev.title = 'Click to preview full size';
      prev.addEventListener('click', () => openMapLightbox(
        'maps/' + encodeURIComponent(z.image) + mapVer(),
        [{ x: m.x, y: m.y, label: m.label, icon: c.icon, color: c.color, community: true }],
        '<b>' + esc(m.label) + '</b> &nbsp;<span class="lbtag"><span class="mdot" style="background:' + c.color + '"></span>' + esc(c.name) + '</span>&nbsp; ' + esc(m.zone) + ' · (' + m.x + ', ' + m.y + ')' + (m.submitter ? ' · by ' + esc(m.submitter) : '')));
    }
    card.querySelectorAll('[data-act]').forEach((b) => b.addEventListener('click', async () => {
      const id = +card.dataset.id, act = b.dataset.act;
      card.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch(API_BASE + '/admin/' + act, {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ id }),
        });
        if (r.ok) {
          card.classList.add('done');
          card.querySelector('.modactions').innerHTML = '<span class="sp-status ok">' + (act === 'approve' ? 'Approved ✓ — live on the map' : 'Rejected') + '</span>';
          COMMUNITY = null; // refresh the map cache so an approved marker shows on next visit
        } else { card.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
      } catch { card.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
    }));
    const tb = card.querySelector('[data-trust]');
    if (tb) tb.addEventListener('click', async () => {
      card.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch(API_BASE + '/admin/trust', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ discord_id: tb.dataset.trust, name: tb.dataset.name }),
        });
        if (r.ok) { COMMUNITY = null; loadTrusted(creds, isSuper); loadPending(creds, isSuper); }
        else card.querySelectorAll('button').forEach((x) => (x.disabled = false));
      } catch { card.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
    });
    const ab = card.querySelector('[data-makeadmin]');
    if (ab) ab.addEventListener('click', async () => {
      card.querySelectorAll('button').forEach((x) => (x.disabled = true));
      try {
        const r = await fetch(API_BASE + '/admin/promote', {
          method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ discord_id: ab.dataset.makeadmin, name: ab.dataset.name }),
        });
        if (r.ok) { COMMUNITY = null; loadAdmins(creds); loadTrusted(creds, isSuper); loadPending(creds, isSuper); }
        else card.querySelectorAll('button').forEach((x) => (x.disabled = false));
      } catch { card.querySelectorAll('button').forEach((x) => (x.disabled = false)); }
    });
  });
}

// The trusted-contributor chips at the top of the moderation page (each removable).
// The owner also gets a ⬆ on each chip to promote a trusted person to full admin.
async function loadTrusted(creds, isSuper) {
  const el = $('mod-trusted');
  if (!el) return;
  let j; try { j = await (await fetch(API_BASE + '/admin/trusted', { headers: { Authorization: 'Bearer ' + creds } })).json(); } catch { return; }
  const list = j.trusted || [];
  el.innerHTML = '<span class="modtrusted-lbl">Trusted contributors</span> ' +
    (list.length
      ? list.map((t) => '<span class="trustchip">' + esc(t.name || t.discord_id) +
          (isSuper ? '<button class="chip-up" data-makeadmin="' + esc(String(t.discord_id)) + '" data-name="' + esc(t.name || '') + '" title="Make admin" aria-label="Make admin">⬆</button>' : '') +
          '<button data-untrust="' + esc(String(t.discord_id)) + '" title="Remove trust" aria-label="Remove">✕</button></span>').join('')
      : '<span class="muted">none yet — use ★ Trust on a verified submission below.</span>');
  el.querySelectorAll('[data-untrust]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fetch(API_BASE + '/admin/untrust', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ discord_id: b.dataset.untrust }) }); } catch {}
    loadTrusted(creds, isSuper);
  }));
  el.querySelectorAll('[data-makeadmin]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try { await fetch(API_BASE + '/admin/promote', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + creds }, body: JSON.stringify({ discord_id: b.dataset.makeadmin, name: b.dataset.name }) }); } catch {}
    loadAdmins(creds);
  }));
}

// Shared marker manager (relabel/recategorize + delete), used by the admin "manage
// approved markers" view and a contributor's "my markers" page. `auth` is { bearer } for
// the admin or { session } for a signed-in owner; the Worker enforces who may touch what.
function markerAuthReq(auth, extra) {
  const headers = { 'Content-Type': 'application/json' };
  const body = Object.assign({}, extra);
  if (auth.bearer) headers.Authorization = 'Bearer ' + auth.bearer;
  if (auth.session) body.session = auth.session;
  return { headers, body: JSON.stringify(body) };
}
function renderMarkerList(el, markers, auth, opts) {
  opts = opts || {};
  const catById = {}; (MAPS.categories || []).forEach((c) => (catById[c.id] = c));
  if (!markers.length) { el.innerHTML = '<p class="sub">No markers.</p>'; return; }
  el.innerHTML = markers.map((m) => {
    const c = catById[m.category] || { name: m.category, color: '#b0bec5' };
    return '<div class="mmrow" data-id="' + m.id + '">' +
      '<span class="mdot" style="background:' + c.color + '"></span>' +
      '<span class="mmlabel">' + esc(m.label) + '</span>' +
      '<span class="mmmeta muted">' + esc(c.name) + ' · ' + esc(m.zone) + (m.status && m.status !== 'approved' ? ' · ' + esc(m.status) : '') + '</span>' +
      '<span class="mmbtns">' + (opts.showView ? '<a class="mmview" href="#/map/' + encodeURIComponent(m.zone) + '">View marker</a>' : '') + '<button data-mm="edit">Edit</button><button class="danger" data-mm="del">Delete</button></span></div>';
  }).join('');
  const byId = {}; markers.forEach((m) => (byId[m.id] = m));
  el.querySelectorAll('.mmrow').forEach((row) => {
    const m = byId[+row.dataset.id];
    const dis = (v) => row.querySelectorAll('button').forEach((b) => (b.disabled = v));
    row.querySelector('[data-mm=del]').addEventListener('click', async () => {
      if (!confirm('Delete “' + m.label + '”? This removes it from the map.')) return;
      dis(true);
      try { const r = await fetch(API_BASE + '/marker/delete', Object.assign({ method: 'POST' }, markerAuthReq(auth, { id: m.id })));
        if (r.ok) { COMMUNITY = null; row.remove(); if (opts.onDelete) opts.onDelete(); } else dis(false); } catch { dis(false); }
    });
    row.querySelector('[data-mm=edit]').addEventListener('click', () => {
      const opts = (MAPS.categories || []).map((c) => '<option value="' + c.id + '"' + (c.id === m.category ? ' selected' : '') + '>' + c.icon + ' ' + esc(c.name) + '</option>').join('');
      row.classList.add('editing');
      row.innerHTML = '<input class="mm-elabel" maxlength="80" value="' + esc(m.label) + '" />' +
        '<select class="mm-ecat">' + opts + '</select>' +
        '<span class="mmbtns"><button class="primary" data-mm="save">Save</button><button data-mm="cancel">Cancel</button></span>';
      row.querySelector('[data-mm=cancel]').addEventListener('click', () => renderMarkerList(el, markers, auth));
      row.querySelector('[data-mm=save]').addEventListener('click', async () => {
        const label = row.querySelector('.mm-elabel').value.trim();
        const category = row.querySelector('.mm-ecat').value;
        if (!label) return;
        row.querySelectorAll('button').forEach((b) => (b.disabled = true));
        try { const r = await fetch(API_BASE + '/marker/edit', Object.assign({ method: 'POST' }, markerAuthReq(auth, { id: m.id, label, category })));
          if (r.ok) { m.label = label; m.category = category; COMMUNITY = null; renderMarkerList(el, markers, auth); }
          else row.querySelectorAll('button').forEach((b) => (b.disabled = false)); } catch { row.querySelectorAll('button').forEach((b) => (b.disabled = false)); }
      });
    });
  });
}

// ---- Router ----

// ---- Feedback — opens a pre-filled GitHub issue for the page you're on ----
const FEEDBACK_REPO = 'Boisteroux/mnm-tools';
function openFeedback() {
  const h1 = document.querySelector('#content h1');
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, '')) || 'home';
  const label = h1 ? h1.textContent.trim() : (h || 'Home');
  const body =
    '**Page:** ' + label + '\n' +
    '**Link:** ' + location.href + '\n\n' +
    "**What's off?** (e.g. wrong vendor price, bad drop rate, missing item, a typo)\n\n\n" +
    '---\n_Sent from the MnMdb “Give feedback” button._';
  const url = 'https://github.com/' + FEEDBACK_REPO + '/issues/new?labels=feedback' +
    '&title=' + encodeURIComponent('Feedback: ' + label) +
    '&body=' + encodeURIComponent(body);
  window.open(url, '_blank', 'noopener');
}
document.addEventListener('click', (e) => {
  const fb = e.target.closest('.feedback-link');
  if (fb) { e.preventDefault(); openFeedback(); }
});

// ---- Database Quest Board — gaps in the live data become claimable bounties ----

const APP_DOWNLOAD = 'https://github.com/' + FEEDBACK_REPO + '/releases/latest';
const WIKI_HOME = 'https://monstersandmemories.miraheze.org';
// A "go to page" wiki search — resolves to the right page even when our name differs
// (e.g. "a Fellstone guard" → the wiki's "Fellstone Guard"); strips the leading article.
const questWikiUrl = (name) => WIKI_HOME + '/w/index.php?title=Special:Search&go=Go&search=' + encodeURIComponent(String(name).replace(/^(a|an|the)\s+/i, ''));

// Each bounty is computed from the current data, so its count shrinks as it's filled.
function questBounties() {
  const items = DATA.items;
  const mobs = Object.entries(DATA.mobs);
  return {
    unpriced: {
      tag: 'data', tagLabel: 'Data · in-game', title: 'Appraise the Unpriced', reward: 'Merchant renown', diff: 1,
      flav: 'items have no known value yet. Player sale prices come in automatically from the live auction feed — add a vendor price to fill in the rest.',
      how: 'Add the vendor “Base Price” to the item’s wiki page (linked by each item below) and it’s pulled in on the next refresh. Player sale prices are read automatically from the LiveMNM auction stream, so an unpriced item just hasn’t been auctioned yet.',
      list: items.filter((it) => itemMarketValue(it.name).value <= 0)
        .map((it) => ({ name: it.name, href: '#/item/' + encodeURIComponent(it.id) })),
    },
    unleveled: {
      tag: 'data', tagLabel: 'Data · in-game', title: 'Con the Unknown', reward: "Scout’s eye", diff: 1,
      flav: 'mobs you’ve fought have no level. /con them and report the colour so they slot into the value-by-level brackets.',
      how: 'Add the level to the mob’s wiki page (linked by each mob below); the wiki level overrides our estimate on the next refresh. No app needed — just /con it in game first.',
      list: mobs.filter(([, d]) => !Number.isFinite(mobLevel(d)) && (d.corpses > 0 || d.kills > 0))
        .map(([name]) => ({ name, href: '#/mob/' + encodeURIComponent(name) })),
    },
    sourceless: {
      tag: 'data', tagLabel: 'Data · in-game', title: 'Trace Lost Sources', reward: 'Pathfinder', diff: 2,
      flav: 'items have no known origin — no drop, gather, or recipe on record. Help us find where they come from.',
      how: 'Note where it drops or is gathered on the item’s wiki page (linked below) — or just loot/gather it in the companion app and it records automatically.',
      list: items.filter((it) => !isGatherableRaw(it.name) && !recipesByResult[it.name.toLowerCase()] && itemMarketValue(it.name).value <= 0)
        .map((it) => ({ name: it.name, href: '#/item/' + encodeURIComponent(it.id) })),
    },
    unmapped: {
      tag: 'maps', tagLabel: 'Maps', title: 'Chart the Unmapped', reward: 'Cartographer', diff: 2,
      flav: 'zones still have no map. Track down a top-down map image so others can navigate them.',
      how: 'Find a top-down map on the zone’s wiki page (linked below) and share it — maps are imported and published from the companion app.',
      list: (MAPS.zones || []).filter((z) => z.comingSoon || !z.image)
        .map((z) => ({ name: z.name, href: '#/maps' })),
    },
  };
}

const questStars = (n) => '★'.repeat(Math.max(1, Math.min(3, n))) + '☆'.repeat(Math.max(0, 3 - Math.max(1, Math.min(3, n))));

function renderQuests() {
  const items = DATA.items, mobs = Object.entries(DATA.mobs);
  const priced = items.filter((it) => itemMarketValue(it.name).value > 0).length;
  const leveled = mobs.filter(([, d]) => Number.isFinite(mobLevel(d))).length;
  const pct = items.length ? Math.round((priced / items.length) * 100) : 0;
  const B = questBounties();
  const bountyCards = Object.entries(B).map(([slug, b]) =>
    '<div class="quest"><span class="qtag ' + b.tag + '">' + esc(b.tagLabel) + '</span>' +
    '<h3>' + esc(b.title) + '</h3>' +
    '<p class="qflav"><span class="qcount">' + b.list.length + '</span> ' + esc(b.flav) + '</p>' +
    '<div class="qmeta"><span class="qdiff">' + questStars(b.diff) + '</span></div>' +
    (b.list.length
      ? '<a class="btn-link qgo" href="#/quests/' + slug + '">See the list →</a>'
      : '<span class="qmeta qgo">All done 🎉</span>') +
    '</div>').join('');
  const devCards = (QUESTS || []).map((q) => {
    const link = 'https://github.com/' + FEEDBACK_REPO + '/issues/new?labels=quest&title=' + encodeURIComponent('[Quest] ' + q.title);
    return '<div class="quest"><span class="qtag dev">Dev · code</span>' +
      '<h3>' + esc(q.title) + '</h3>' +
      '<p class="qflav">' + esc(q.blurb) + '</p>' +
      '<div class="qmeta"><span class="qdiff">' + questStars(q.difficulty || 1) + '</span></div>' +
      '<a class="btn-link qgo" href="' + link + '" target="_blank" rel="noopener">Claim on GitHub ↗</a></div>';
  }).join('');
  $('content').innerHTML =
    '<div class="home-intro"><h1>Database Quest Board</h1>' +
    '<p class="sub">Help complete the Monsters &amp; Memories Economy Database. Most quests just need you to play — the bounties below come straight from the database’s current gaps and shrink as they’re filled.</p>' +
    '<div class="qb-prog" title="' + priced + ' of ' + items.length + ' items priced"><i style="width:' + pct + '%"></i></div>' +
    '<p class="sub">' + priced + ' of ' + items.length + ' items priced · ' + leveled + ' of ' + mobs.length + ' mobs leveled</p>' +
    '<p class="sub"><span class="qdiff">★★★</span> = difficulty — one star is a quick errand, three is a deeper effort.</p></div>' +
    '<h2>Data bounties</h2><p class="sub">No coding needed — fill these on the wiki or with the companion app.</p>' +
    '<div class="quests">' + bountyCards + '</div>' +
    '<div class="note">Two ways to help, no account here required: edit the community <a href="' + WIKI_HOME + '" target="_blank" rel="noopener">wiki</a> — each mob/item in a list links straight to its page, and edits flow in on the next refresh — or <a href="' + APP_DOWNLOAD + '" target="_blank" rel="noopener">download the companion app</a> to record prices, loot and drops automatically as you play.</div>' +
    '<h2>Dev quests</h2><p class="sub">For the coders — pulled from the roadmap.</p>' +
    '<div class="quests">' + (devCards || '<p class="muted">No dev quests posted yet.</p>') + '</div>' +
    '<div class="note">Spot a gap we’re missing, or want to add a coding quest? Edit <b>quests.json</b> or the ROADMAP on GitHub, or hit <b>Give feedback</b> in the footer.</div>';
}

function renderQuestList(slug) {
  const b = questBounties()[slug];
  if (!b) return renderQuests();
  const rows = b.list.map((x) => '<li><a href="' + x.href + '">' + esc(x.name) + '</a>' +
    '<a class="wlink" href="' + questWikiUrl(x.name) + '" target="_blank" rel="noopener">edit on wiki ↗</a></li>').join('');
  $('content').innerHTML =
    '<div class="crumb"><a href="#/quests">Database Quest Board</a> › ' + esc(b.title) + '</div>' +
    '<h1>' + esc(b.title) + '</h1>' +
    '<p class="sub">' + b.list.length + ' ' + esc(b.flav) + '</p>' +
    '<div class="note"><b>How to help:</b> ' + esc(b.how) + '</div>' +
    (b.list.length
      ? '<div class="card"><ul class="plain">' + rows + '</ul></div>'
      : '<p class="muted">All done — nothing left on this quest. 🎉</p>');
}

// ---- Auction House (player market from the LiveMNM OCR feed) ----
let AUCTIONS = null;
const aucCoin = (c) => { if (c == null) return null; let x = c; const p = Math.floor(x / 1e6); x %= 1e6; const g = Math.floor(x / 1e4); x %= 1e4; const s = Math.floor(x / 100); x %= 100; return [p ? p + 'p' : '', g ? g + 'g' : '', s ? s + 's' : '', x ? x + 'c' : ''].filter(Boolean).join(' ') || '0c'; };
const aucTag = (i) => i === 'sell' ? '<span class="atag sell">WTS</span>' : i === 'buy' ? '<span class="atag buy">WTB</span>' : i === 'trade' ? '<span class="atag trade">WTT</span>' : i === 'inquiry' ? '<span class="atag pc">PC</span>' : '<span class="atag">?</span>';

// `find` pre-fills the search box — "#/auctions/<item name>" is how item pages link
// straight to an item's listings.
// ---- Trem Market — the Auctions landing page (#/auctions) ----
// One page for three kinds of player: a "What's it worth?" search and a 24-hour pulse
// on top, then tabs — New player (sell or vendor, what's busy, what people want),
// Crafter (margins, materials per stack, crafting requests), Adventurer (coin per
// kill from shared drop logs). Everything comes from data the site already loads;
// the full feed lives at #/auctions/all. Numbers show how many posts back them.
const TM_TABS = ['new', 'crafter', 'adventurer', 'trader'];
const TM_OFFER_DAYS = 2;
// Flip finder price filter, on what you pay the seller (per stack for stacked goods).
const FLIP_BANDS = [['Any', 0, Infinity], ['Under 1s', 0, 100], ['1s to 10s', 100, 1000], ['10s to 1g', 1000, 10000], ['1g and up', 10000, Infinity]];
const roiText = (r) => '<span class="tm-up">+' + (r >= 10 ? Math.round(r * 100).toLocaleString() : Math.round(r * 100)) + '%</span>';
const tmMedian = (p) => { const s = p.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const tmThin = (n) => (n < 5 ? '<span class="tm-thin" title="Fewer than 5 priced posts">thin data</span>' : '');
const tmPrice = (unit, stack, each) => (stack ? coin(unit * stack) + '<span class="per">/stack</span>' + (each ? ' <span class="per">· ' + coin(unit) + ' ea</span>' : '') : coin(unit));
const tmArrow = (m) => (m === 'buyers' ? '<span class="arrow-b" title="More sellers than buyers: price may be soft">↓ buyer’s</span>'
  : m === 'sellers' ? '<span class="arrow-s" title="More buyers than sellers: price is firm">↑ seller’s</span>' : '<span class="muted">→ balanced</span>');

function tmCompute() {
  const A = AUCTIONS || { listings: [], requests: [] };
  const now = A.generatedAt ? new Date(A.generatedAt).getTime() : Date.now();
  const DAY = 864e5, lcOf = (s) => String(s).toLowerCase();
  const L = A.listings.filter((l) => l.server === AUC_SERVER);
  const by = {};
  for (const l of L) {
    const k = lcOf(l.item);
    const e = by[k] || (by[k] = { name: l.item, matched: !!l.matched, stack: l.stack || null, sells: [], sells10: [], buys: [], sellers: new Set(), buyers: new Set(),
      posts: 0, posts24: 0, sidePosts: { sell: 0, buy: 0, other: 0 }, bids: [], asks: [], asks7: [] });
    const t = new Date(l.seen).getTime();
    e.posts++; if (now - t < DAY) e.posts24++;
    e.sidePosts[aucSideOf(l)]++;
    if (l.price != null && l.intent === 'buy' && now - t <= 30 * DAY) e.buys.push(listingUnit(l)); // what buyers offer, 30 days
    if (now - t < 10 * DAY) (l.intent === 'buy' ? e.buyers : e.sellers).add(l.player);
    // Priced offers from the last 2 days, for the Trader tab (older ones are likely gone).
    if (l.price != null && now - t < TM_OFFER_DAYS * DAY && aucSideOf(l) !== 'other') (l.intent === 'buy' ? e.bids : e.asks).push({ u: listingUnit(l), player: l.player, seen: l.seen });
    if (l.price != null && now - t < 7 * DAY && aucSideOf(l) === 'sell') e.asks7.push({ u: listingUnit(l), player: l.player, seen: l.seen }); // for Priciest listings
    if (l.price == null || l.intent === 'buy' || now - t > 30 * DAY) continue;
    e.sells.push(listingUnit(l)); if (now - t < 10 * DAY) e.sells10.push(listingUnit(l));
  }
  for (const e of Object.values(by)) {
    const p = trimOutliers(e.sells);
    e.n = p.length;
    if (p.length) { e.typical = tmMedian(p); e.low = Math.min.apply(null, p); e.high = Math.max.apply(null, p); }
    const r = trimOutliers(e.sells10); e.recent = r.length ? tmMedian(r) : null;
    const bp = trimOutliers(e.buys);
    e.bn = bp.length;
    if (bp.length) { e.bTypical = tmMedian(bp); e.bLow = Math.min.apply(null, bp); e.bHigh = Math.max.apply(null, bp); }
    e.market = e.sellers.size === e.buyers.size ? 'balanced' : e.sellers.size > e.buyers.size ? 'buyers' : 'sellers';
    const it = itemByName[e.name];
    e.vendorPays = it ? regularPrice(it) || null : null;
    e.vendorSells = vendorSellPrice(e.name);
    const b = BETA[lcOf(e.name)]; e.beta = b && (b.PvE || b.PvP) ? (b.PvE || b.PvP).mid : null;
  }
  // Lists only show real items with a wiki page — chat like "WTB copper" names no item,
  // and placeholder entries made from such chat (hasPage false) don't count.
  const realItem = (name) => { const it = itemByName[name]; return !!(it && it.wiki && it.wiki.hasPage !== false); };
  const items = Object.values(by).filter((e) => e.matched && realItem(e.name));
  const priced = (e, min) => e.n >= (min || 3);

  const last24 = L.filter((l) => now - new Date(l.seen).getTime() < DAY);
  const pulse = {
    posts24: last24.length, items24: new Set(last24.map((l) => lcOf(l.item))).size,
    sellers24: new Set(last24.filter((l) => l.intent !== 'buy').map((l) => l.player)).size,
    buyers24: new Set(last24.filter((l) => l.intent === 'buy').map((l) => l.player)).size,
    generatedAt: A.generatedAt,
  };

  const sellOrVendor = items.filter((e) => priced(e) && e.vendorPays > 0 && !e.stack)
    .map((e) => Object.assign({ ratio: e.typical / e.vendorPays }, e)).filter((e) => e.ratio >= 3).sort((a, b) => b.ratio - a.ratio);
  const busy = items.filter((e) => priced(e, 1)).sort((a, b) => b.posts24 - a.posts24 || b.posts - a.posts).slice(0, 8);
  const hot = items.filter((e) => e.buyers.size > e.sellers.size && e.buyers.size >= 2)
    .sort((a, b) => (b.buyers.size - b.sellers.size) - (a.buyers.size - a.sellers.size)).slice(0, 8);

  // Trader tab, from the last 2 days of priced offers on items with 5+ priced posts (so
  // "typical" means something). Offers far off typical are left out as likely misreads —
  // asks under a third of it, bids over 3× it (a split "x4 5s" read as 1s 25c each).
  //  flips:    someone is buying for at least 10% more than someone else is asking
  //  bids:     buyers offering 25%+ over typical — sell to them directly
  //  bargains: sellers asking 30%+ under typical
  const offersOf = (e) => ({ e, bids: e.bids.filter((b) => b.u <= e.typical * 3), asks: e.asks.filter((a) => a.u >= e.typical / 3) });
  const fair = items.filter((e) => priced(e, 5)).map(offersOf);
  const best = (list, better) => list.reduce((m, x) => (!m || better(x, m) ? x : m), null);
  // Flips come from items with 3+ priced posts; the page filters them down (5+ by default).
  const flips = [];
  for (const { e, bids, asks } of items.filter((x) => priced(x, 3)).map(offersOf)) {
    const bid = best(bids, (x, m) => x.u > m.u); if (!bid) continue;
    const ask = best(asks.filter((a) => a.player !== bid.player), (x, m) => x.u < m.u);
    if (ask && bid.u >= ask.u * 1.1) flips.push({ e, bid, ask, gain: bid.u - ask.u, roi: (bid.u - ask.u) / ask.u,
      rank: (bid.u - ask.u) * (e.stack || 1), oldest: Math.min(Date.parse(bid.seen), Date.parse(ask.seen)) });
  }
  flips.sort((a, b) => b.rank - a.rank);
  // Vendor flips: an NPC sells it, players usually ask well over that. Buy from the vendor,
  // post it. Needs no second player, so it's the steadiest kind. Vendor price is ours from
  // game checks (vendor-prices.json) or the wiki's listed price.
  const vendorStocked = items.filter((e) => e.n && vendorBuyPrice(e.name) > 0).length;
  const vendorFlips = items.filter((e) => priced(e, 3)).map((e) => {
    const buy = vendorBuyPrice(e.name); if (!(buy > 0) || e.typical < buy * 1.25) return null;
    const it = itemByName[e.name], vendors = (it && it.wiki && it.wiki.soldBy && it.wiki.soldBy.vendors) || [];
    const bid = best(offersOf(e).bids, (x, m) => x.u > m.u);
    return { e, buy, gain: e.typical - buy, roi: (e.typical - buy) / buy, vendors, bid };
  }).filter(Boolean).sort((a, b) => b.gain * (b.e.stack || 1) - a.gain * (a.e.stack || 1));
  const bigBids = fair.map(({ e, bids }) => ({ e, o: best(bids, (x, m) => x.u > m.u), n: new Set(bids.map((b) => b.player)).size }))
    .filter((r) => r.o && r.o.u >= r.e.typical * 1.25).sort((a, b) => b.o.u / b.e.typical - a.o.u / a.e.typical);
  const bargains = fair.map(({ e, asks }) => ({ e, o: best(asks, (x, m) => x.u < m.u) }))
    .filter((r) => r.o && r.o.u <= r.e.typical * 0.7).sort((a, b) => a.o.u / a.e.typical - b.o.u / b.e.typical);

  // Crafts: the result's typical player price vs making it, each material bought from
  // players, a vendor, or crafted, whichever is cheapest (recipeCost). Needs 5+ priced
  // posts for the result — a thin price times a big batch (500 arrows) makes a misleading
  // headline — and a real price for every material (none unknown or counted free).
  // Everything per item made (a craft that makes 2 bars → the cost of one bar), and per
  // stack for stackable results; ranked by margin per unit as traded (stack or item).
  const seen = new Set(), crafts = [];
  let unpriced = 0; const unpricedMats = {};
  for (const r of RECIPES) {
    const out = by[lcOf(r.result.item)];
    if (!out || !priced(out, 5)) continue;
    const rc = recipeCost(r);
    if (rc.unknown.length || rc.gathered) {
      unpriced++; rc.unknown.forEach((u) => { unpricedMats[u] = (unpricedMats[u] || 0) + 1; });
      continue;
    }
    const qty = r.result.qty || 1, marginEach = out.typical - rc.each, rg = recipeCost(r, 'gather');
    crafts.push({ name: r.result.item, qty, skill: r.tradeskill, trivial: r.trivial, saleEach: out.typical, costEach: rc.each, margin: marginEach,
      costG: rg.each, costGUnknown: rg.unknown.length > 0, // with a material unpriced, a minimum
      rank: marginEach * (out.stack || 1), stack: out.stack, n: out.n, thinMats: rc.thin, parts: rc.parts });
  }
  crafts.sort((a, b) => b.rank - a.rank);
  const profitable = crafts.filter((c) => { if (c.margin <= 0 || seen.has(lcOf(c.name))) return false; seen.add(lcOf(c.name)); return true; }).slice(0, 10);
  const missingPrices = { recipes: unpriced, mats: Object.entries(unpricedMats).sort((a, b) => b[1] - a[1]).map(([n]) => n) };

  const materials = items.filter((e) => e.stack && priced(e)).sort((a, b) => b.n - a.n).slice(0, 12);

  // Priciest listings: the highest ask per item over the last 7 days, per item (not per
  // stack). Where an item has 4+ priced posts, asks over 3× its typical are left out as
  // likely misreads.
  const priciest = items.map((e) => {
    const cap = e.n >= 4 ? e.typical * 3 : Infinity;
    return { e, o: best(e.asks7.filter((a) => a.u <= cap), (x, m) => x.u > m.u) };
  }).filter((r) => r.o).sort((a, b) => b.o.u - a.o.u).slice(0, 12);

  // Farm for coin: coin per kill + each drop's chance × what it sells for. Early Access
  // drop logs where a mob has 15+ shared kills, otherwise the beta logs.
  const squash = (s) => lcOf(s).replace(/[^a-z0-9]/g, '');
  const zoneNames = {}; ((MAPS && MAPS.zones) || []).forEach((z) => { zoneNames[squash(z.name)] = z.name; });
  const levels = mobLevelByName();
  const farm = [];
  const consider = (mob, m, era) => {
    if (!m || (m.kills || 0) < 15 || !m.corpses) return;
    const loot = [];
    for (const [item, cnt] of Object.entries(m.drops || {})) {
      const e = by[lcOf(item)];
      const it = itemByName[item];
      const v = e && priced(e) ? e.typical : (it ? regularPrice(it) : 0);
      if (!v) continue;
      const rate = cnt / m.corpses;
      loot.push({ item, rate, each: v, vendor: !(e && priced(e)), ev: rate * v });
    }
    loot.sort((a, b) => b.ev - a.ev);
    const coinPer = (m.coin || 0) / m.kills;
    const z = Object.entries(m.zones || {}).sort((a, b) => b[1] - a[1])[0];
    farm.push({ mob, era, kills: m.kills, coinPer, ev: coinPer + loot.reduce((s, x) => s + x.ev, 0), loot: loot.slice(0, 3),
      zone: z ? (zoneNames[squash(z[0])] || z[0]) : null, level: levels[lcOf(mob)] });
  };
  const eaMobs = (EA && EA.mobs) || {};
  for (const [mob, m] of Object.entries(eaMobs)) consider(mob, m, 'ea');
  for (const [mob, m] of Object.entries(DATA.mobs || {})) if (!(eaMobs[mob] && eaMobs[mob].kills >= 15)) consider(mob, m, 'beta');
  farm.sort((a, b) => b.ev - a.ev);

  const kills = (set) => Object.values(set || {}).reduce((s, m) => s + (m.kills || 0), 0);
  const coverage = { eaKills: kills(eaMobs), eaMobs: Object.keys(eaMobs).length, betaKills: kills(DATA.mobs), betaMobs: Object.keys(DATA.mobs || {}).length,
    contributors: (EA && EA.contributorCount) || 0 };
  return { by, items, pulse, sellOrVendor, busy, hot, profitable, missingPrices, materials, priciest, farm: farm.slice(0, 8), coverage,
    flips, vendorFlips: vendorFlips.slice(0, 15), vendorStocked, bigBids: bigBids.slice(0, 10), bargains: bargains.slice(0, 10) };
}

async function renderTremMarket() {
  // Only show "Loading" the first time: a search re-renders from loaded data, and a blank
  // flash would throw the page back to the top.
  if (!AUCTIONS) $('content').innerHTML = '<div class="crumb"><a href="#/">MnMdb</a> › auctions</div><h1>Trem Market</h1><p class="sub">Loading the market…</p>';
  await loadAuctionsData();
  const hm = /^auctions\/?(?:\?(.*))?$/.exec(location.hash.replace(/^#\/?/, ''));
  if (!hm) return; // navigated away while loading
  // A search is its own address — #/auctions?item=Copper%20Ore&side=buy — so picking an
  // item loads a fresh page (Back returns to the last one) and a result can be linked.
  const params = new URLSearchParams(hm[1] || '');
  const side = ['sell', 'buy'].includes(params.get('side')) ? params.get('side') : 'all', picked = params.get('item');
  const M = tmCompute(), P = M.pulse;
  const il = (name) => itemLink(name, name);
  const ago = (iso) => { if (!iso) return '—'; const m = Math.round((Date.now() - new Date(iso)) / 6e4); return m < 60 ? m + ' min ago' : m < 2880 ? Math.round(m / 60) + ' hrs ago' : Math.round(m / 1440) + ' days ago'; };
  const table = (head, rows) => '<div class="tm-scroll"><table class="tm-table"><thead><tr>' + head + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
  const empty = (msg) => '<p class="sub">' + msg + '</p>';
  const QUICK = ['Copper Ore', 'Rawhide Backpack', 'Cloth Scraps', 'Wool Scraps', 'Clouded Crystallized Magic', 'Wood'].filter((n) => M.by[n.toLowerCase()] && M.by[n.toLowerCase()].n);
  const icon = {
    new: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 8h12l-1 12H7L6 8z"/><path d="M9 8V6a3 3 0 0 1 6 0v2"/></svg>',
    crafter: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4l6 6-3 3-6-6 3-3z"/><path d="M11 7L4 14v4h4l7-7"/><path d="M3 21h18"/></svg>',
    adventurer: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.5 3.5l6 6L10 20l-6 1 1-6L14.5 3.5z"/><path d="M12 6l6 6"/></svg>',
    trader: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h14l-3-3"/><path d="M20 16H6l3 3"/></svg>',
  };
  // Trader tab cells: a price as players trade it, who posted it and how long ago, and
  // links to everyone buying / selling that item on the listings page.
  const tp = tmPrice;
  const who = (o) => '<div class="tm-mats">' + esc(o.player) + ' · ' + esc(aucAgo(o.seen)) + '</div>';
  const sideLink = (name, side, text) => '<a href="#/auctions/' + encodeURIComponent(name) + '?side=' + side + '">' + text + '</a>';
  const vsTypical = (u, typ) => { const d = Math.round((u / typ - 1) * 100); return '<span class="' + (d > 0 ? 'tm-up' : 'arrow-b') + '">' + (d > 0 ? '+' : '−') + Math.abs(d) + '%</span>'; };
  const tab = (id, title, who) => '<button class="tm-tab" role="tab" id="tm-t-' + id + '" aria-controls="tm-p-' + id + '" data-tab="' + id + '">' + icon[id] + title + '<span class="tm-who">' + who + '</span></button>';

  const sovRows = (rows) => rows.map((e) => '<tr><td>' + il(e.name) + tmThin(e.n) + '</td><td class="num coin">' + coin(e.typical) + '</td><td class="num coin muted">' + coin(e.vendorPays) +
    '</td><td class="num"><span class="tm-up">' + (e.ratio >= 100 ? '100×+' : Math.round(e.ratio) + '×') + '</span></td></tr>').join('');
  const sovHead = '<th>Item</th><th class="num">Players pay</th><th class="num">Vendor pays</th><th></th>';
  // Typical price as two columns: per stack first (how bulk goods trade; — for things
  // that don't stack), then per item.
  const dash = '<span class="muted">—</span>';
  const eachCols = (e) => '<td class="num coin">' + (e.n && e.stack ? coin(e.typical * e.stack) : dash) + '</td><td class="num coin">' + (e.n ? coin(e.typical) : dash) + '</td>';
  const eachHead = '<th class="num">Per stack</th><th class="num">Each</th>';
  const hotRows = M.hot.map((e) => '<tr><td>' + il(e.name) + '</td><td class="num tm-up">' + e.buyers.size + '</td><td class="num">' + e.sellers.size + '</td>' + eachCols(e) + '</tr>').join('');
  const hotHead = '<th>Item</th><th class="num">Buying</th><th class="num">Selling</th>' + eachHead;
  const C = M.coverage;

  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › ' + (picked ? '<a href="#/auctions">auctions</a> › ' + esc(picked) : 'auctions') + '</div>' +
    '<h1>Trem Market</h1>' +
    '<p class="sub">What things sell for on <b>' + AUC_SERVER + '</b>, read from player auctions on the <a href="https://www.twitch.tv/livemnm" target="_blank" rel="noopener">LiveMNM stream ↗</a>. Updated every 6 hours; other servers will price differently.</p>' +

    '<section class="tm-check" aria-labelledby="tm-q-label">' +
      '<div class="tm-check-h"><label id="tm-q-label" for="tm-q">What’s it worth?</label>' +
      '<span class="sub">Search any item to see what players pay, what a vendor pays, and whether to post it.</span></div>' +
      '<form class="tm-search" id="tm-form" role="search" autocomplete="off">' +
        '<div class="tm-search-box"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.6-3.6"/></svg>' +
        '<input id="tm-q" type="search" placeholder="Search an item, e.g. Copper Ore or Rawhide Backpack" aria-describedby="tm-q-label">' +
        '<button class="tm-go" type="submit">Search</button></div>' +
        '<div class="tm-sugg" id="tm-sugg" hidden></div>' +
      '</form>' +
      '<div class="tm-side-row"><span class="muted">Show prices from</span><div class="auc-seg tm-side" role="group" aria-label="Show sellers, buyers or both">' +
        [['all', 'Both'], ['sell', 'Sellers (WTS)'], ['buy', 'Buyers (WTB)']].map(([id, label]) =>
          '<button type="button" class="toggle-btn' + (id === side ? ' is-on' : '') + '" data-side="' + id + '" aria-pressed="' + (id === side) + '">' + label + '</button>').join('') + '</div></div>' +
      (QUICK.length ? '<div class="tm-quick"><span class="muted">Popular:</span>' + QUICK.map((n) => '<button type="button" data-pick="' + esc(n) + '">' + esc(n) + '</button>').join('') + '</div>' : '') +
      '<div class="tm-answer" id="tm-answer"></div>' +
    '</section>' +

    '<section class="tm-pulse" aria-label="Market pulse, last 24 hours">' +
      [[P.posts24.toLocaleString(), 'auction posts in 24 hrs'], [P.items24.toLocaleString(), 'different items listed'],
       [P.sellers24 + ' / ' + P.buyers24, 'sellers / buyers posting'], [ago(P.generatedAt), 'last update · next within 6 hrs']]
        .map(([v, k]) => '<div class="tm-tile"><div class="v">' + v + '</div><div class="k">' + k + '</div></div>').join('') +
    '</section>' +

    '<section aria-labelledby="tm-tabs-title">' +
      '<div class="tm-tabs-h"><h2 id="tm-tabs-title">How do you play?</h2><span class="sub">Pick one to see the market from that angle.</span></div>' +
      '<div class="tm-tabs" role="tablist">' + tab('new', 'New player', 'Sell smart, don’t overpay') + tab('crafter', 'Crafter', 'Margins, mats, top prices') + tab('adventurer', 'Adventurer', 'What to farm for coin') + tab('trader', 'Trader', 'Flips, buyers, bargains') + '</div>' +

      '<div role="tabpanel" id="tm-p-new" aria-labelledby="tm-t-new" class="tm-grid">' +
        '<div class="tm-card tm-wide"><h2>Sell it or vendor it?</h2><p class="tm-why">Loot players pay far more for than a vendor does. Post these on /auction instead of selling them to an NPC.</p>' +
          (M.sellOrVendor.length ? table(sovHead, sovRows(M.sellOrVendor.slice(0, 10))) : empty('Not enough priced posts yet.')) + '</div>' +
        '<div class="tm-card"><h2>Most traded right now</h2><p class="tm-why">The typical asking price, so you can spot a bad deal.</p>' +
          table('<th>Item</th>' + eachHead + '<th class="num">Posts 24h</th>', M.busy.map((e) => '<tr><td>' + il(e.name) + tmThin(e.n) + '</td>' + eachCols(e) + '<td class="num">' + e.posts24 + '</td></tr>').join('')) + '</div>' +
        '<div class="tm-card"><h2>People are buying</h2><p class="tm-why">More buyers than sellers over the last 10 days. Hang on to these.</p>' +
          (M.hot.length ? table(hotHead, hotRows) : empty('No strong demand right now.')) + '</div>' +
      '</div>' +

      '<div role="tabpanel" id="tm-p-crafter" aria-labelledby="tm-t-crafter" class="tm-grid" hidden>' +
        '<div class="tm-card tm-wide"><h2>Profitable crafts</h2><p class="tm-why">Per stack of 20 for things players trade by the stack (bars, ore, herbs, fish…), with one item under it; per item for everything else. Each figure is what it sells for minus making it, with every material bought from <b>players</b>, a <b>vendor</b>, or made yourself (<b>make</b>), whichever is cheapest. A recipe that makes 2 bars splits the cost across both. Assumes every combine succeeds. <b>gathered</b> = the same if you mine, harvest and loot what you can yourself, paying only for the rest (like vendor molds). <span class="tm-thin">thin data</span> = the result or a material price comes from fewer than 5 posts.</p>' +
          (M.profitable.length ? table('<th>Make</th><th>Skill</th><th class="num">Trivial</th><th class="num">Sells for</th><th class="num">Cost to make</th><th class="num">Margin</th>',
            M.profitable.map((c) => {
              // Things that trade by the stack (bars, ore, herbs, fish…) lead with the stack
              // price — how they're actually bought and sold — with one item under it.
              const p = (x, sign) => (sign && x >= 0 ? '+' : '') + coin(x);
              const two = (v, cls, sign) => c.stack
                ? '<span class="' + cls + '">' + p(v * c.stack, sign) + '</span><span class="per">/stack</span><div class="per">' + p(v, sign) + ' ea</div>'
                : '<span class="' + cls + '">' + p(v, sign) + '</span><span class="per"> ea</span>';
              // If you gather your own mats (per stack where the price leads with a stack).
              // A material with no price yet makes the cost a minimum (+?) and the margin a maximum.
              const u = c.costGUnknown;
              const gl = (v, sign) => v == null ? '' : '<div class="cost-g" title="Gathering, mining and looting what you can yourself' + (u ? '; a material has no price yet' : '') + '">gathered ' +
                (sign && u ? 'up to ' : '') + (sign ? p(c.stack ? v * c.stack : v, sign) : coinMin(c.stack ? v * c.stack : v, u)) + (c.stack ? '/stack' : '') + '</div>';
              return '<tr><td>' + il(c.name) + tmThin(Math.min(c.n, c.thinMats ? 0 : c.n)) +
                '<div class="tm-mats">' + c.parts.map(({ item, qty, p }) => qty + '× ' + esc(item) + ' <span class="cost-how cost-' + p.how + '">' + COST_HOW[p.how] + '</span>').join(', ') +
                (c.qty > 1 ? ' → ' + c.qty + ' per craft' : '') + '</div></td>' +
                '<td>' + esc(c.skill) + '</td><td class="num">' + (c.trivial != null ? c.trivial : '—') + '</td>' +
                '<td class="num coin">' + two(c.saleEach, '', false) + '</td><td class="num coin">' + two(c.costEach, 'muted', false) + gl(c.costG, false) + '</td>' +
                '<td class="num coin">' + two(c.margin, 'tm-up', true) + gl(c.costG == null ? null : c.saleEach - c.costG, true) + '</td></tr>';
            }).join('')) : empty('Not enough priced recipes yet.')) +
          (M.missingPrices.recipes ? '<p class="tm-why">' + M.missingPrices.recipes + ' more recipe' + (M.missingPrices.recipes === 1 ? '' : 's') + ' with a priced result left out because a material has no price yet' +
            (M.missingPrices.mats.length ? ', mostly ' + M.missingPrices.mats.slice(0, 4).map(esc).join(', ') : '') + '. Click an item for its full cost breakdown.</p>' : '') + '</div>' +
        '<div class="tm-card"><h2>Materials board</h2><p class="tm-why">Typical price per stack of 20 and each. The arrow compares the last 10 days with the 30-day typical.</p>' +
          table('<th>Material</th>' + eachHead + '<th class="num">10 days</th>', M.materials.map((e) => {
            const d = e.recent != null && e.typical ? (e.recent - e.typical) / e.typical : 0;
            const tr = Math.abs(d) < 0.08 ? '<span class="muted">→ steady</span>' : d > 0 ? '<span class="arrow-s">↑ ' + Math.round(d * 100) + '%</span>' : '<span class="arrow-b">↓ ' + Math.round(-d * 100) + '%</span>';
            return '<tr><td>' + il(e.name) + tmThin(e.n) + '</td>' + eachCols(e) + '<td class="num">' + tr + '</td></tr>';
          }).join('')) + '</div>' +
        '<div class="tm-card"><h2>Priciest listings</h2><p class="tm-why">The most expensive things up for sale on ' + AUC_SERVER + ' this week: the highest ask for each item.</p>' +
          (M.priciest.length ? table('<th>Item</th><th class="num">Asking</th>',
            M.priciest.map((r) => '<tr><td>' + il(r.e.name) + (r.e.n >= 2 ? '<div class="tm-mats">usually ' + coin(r.e.typical) + '</div>' : '') + '</td>' +
              '<td class="num coin">' + coin(r.o.u) + who(r.o) + '</td></tr>').join(''))
            : empty('Nothing priced listed this week.')) + '</div>' +
      '</div>' +

      '<div role="tabpanel" id="tm-p-adventurer" aria-labelledby="tm-t-adventurer" class="tm-grid" hidden>' +
        '<div class="tm-card tm-wide tm-cta"><div class="tm-cta-main"><h2>Help fill in Early Access</h2>' +
          '<p>Farm estimates come from drop logs players share from MnM Map. So far <b>' + C.contributors + ' player' + (C.contributors === 1 ? ' has' : 's have') + '</b> shared <b>' +
          C.eaKills.toLocaleString() + ' Early Access kills</b> across ' + C.eaMobs + ' mobs; anything thinner still uses beta logs (' + C.betaKills.toLocaleString() + ' kills, ' + C.betaMobs + ' mobs).</p>' +
          '<ol class="tm-steps"><li><b>Install MnM Map</b>, our free Windows companion app.</li><li><b>Say yes to “Share with MnMdb”</b> when it asks (or turn it on under Drop Tracker).</li><li><b>Play as usual.</b> It shares your kill, drop and harvest counts every 30 minutes. No chat logs, no account details.</li></ol></div>' +
          '<div class="tm-cta-side"><a class="tm-dl" href="https://github.com/Boisteroux/mnm-tools/releases/latest" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11"/><path d="M7 10l5 5 5-5"/><path d="M5 20h14"/></svg>Download MnM Map</a>' +
          '<span class="sub">Windows 10/11 · free</span></div></div>' +
        '<div class="tm-card tm-wide"><h2>Farm for coin</h2><p class="tm-why">Estimated value per kill: coin dropped plus each drop’s chance × what it sells for today. Tagged by where the drop rates come from.</p>' +
          (M.farm.length ? M.farm.map((f) => '<div class="tm-mob"><div class="tm-mob-h"><span><b>' + mobLink(f.mob) + '</b> <span class="tm-era ' + f.era + '">' + (f.era === 'ea' ? 'Early Access' : 'beta') + '</span></span>' +
            '<span class="tm-ev coin">≈ ' + coin(f.ev) + ' <span class="per">/kill</span></span></div>' +
            '<div class="sub">' + (f.zone ? zoneLink(f.zone) : 'zone unknown') + (f.level != null ? ' · level ' + f.level : '') + ' · ' + coin(f.coinPer) + ' coin per kill · from ' + f.kills.toLocaleString() + ' logged kills</div>' +
            '<div class="tm-loot">' + f.loot.map((l) => '<span>' + esc(l.item) + ' · ' + (Math.round(l.rate * 1000) / 10) + '% × ' + coin(l.each) + (l.vendor ? ' (vendor)' : '') + '</span>').join('') + '</div></div>').join('')
            : empty('Not enough drop logs yet.')) + '</div>' +
        '<div class="tm-card"><h2>Don’t vendor these</h2><p class="tm-why">Drops worth far more to players than to an NPC.</p>' +
          (M.sellOrVendor.filter((e) => e.n >= 5).length ? table(sovHead, sovRows(M.sellOrVendor.filter((e) => e.n >= 5).slice(0, 6))) : empty('Not enough priced posts yet.')) + '</div>' +
        '<div class="tm-card"><h2>Seller’s market</h2><p class="tm-why">Buyers outnumber sellers. A good time to sell if you have them.</p>' +
          (M.hot.length ? table(hotHead, hotRows) : empty('No strong demand right now.')) + '</div>' +
      '</div>' +

      '<div role="tabpanel" id="tm-p-trader" aria-labelledby="tm-t-trader" class="tm-grid" hidden>' +
        '<div class="tm-card tm-wide"><h2>Flip finder</h2><p class="tm-why">Someone is buying for more than someone else is asking. Buy from the seller, sell to the buyer, keep the gap. ' +
          'From posts in the last ' + TM_OFFER_DAYS + ' days, so whisper both before you trade; they may have sold already. The older of the two posts is the one to worry about.</p>' +
          '<div class="tm-filters">' +
            '<label>Price <select id="flip-band">' + FLIP_BANDS.map((b, i) => '<option value="' + i + '">' + b[0] + '</option>').join('') + '</select></label>' +
            '<label>Backed by <select id="flip-posts"><option value="3">3+ posts</option><option value="5">5+ posts</option><option value="10">10+ posts</option></select></label>' +
            '<span class="muted" id="flip-count"></span></div>' +
          '<div id="flip-table" class="tm-flips"></div></div>' +
        '<div class="tm-card tm-wide"><h2>Vendor flips</h2><p class="tm-why">An NPC sells it for much less than players usually ask. Buy from the vendor, post it, keep the difference. ' +
          'No second player needed, so these are the steadiest flips. The vendor price is what we’ve checked in game or the wiki’s listed price; yours may differ a little.</p>' +
          (M.vendorFlips.length ? table('<th>Item</th><th class="num">Vendor sells</th><th class="num">Players ask</th><th class="num">Gap</th><th class="num">Return</th><th class="num">Best buyer now</th>',
            M.vendorFlips.map((v) => '<tr><td>' + il(v.e.name) + tmThin(v.e.n) +
                (v.vendors.length ? '<div class="tm-mats">from ' + v.vendors.slice(0, 2).map(esc).join(', ') + (v.vendors.length > 2 ? ' +' + (v.vendors.length - 2) + ' more' : '') + '</div>' : '') + '</td>' +
              '<td class="num coin">' + tp(v.buy, v.e.stack) + '</td><td class="num coin">' + tp(v.e.typical, v.e.stack) + '<div class="tm-mats">' + v.e.n + ' posts</div></td>' +
              '<td class="num coin"><span class="tm-up">+' + tp(v.gain, v.e.stack) + '</span></td><td class="num">' + roiText(v.roi) + '</td>' +
              '<td class="num coin">' + (v.bid ? tp(v.bid.u, v.e.stack) + who(v.bid) : dash) + '</td></tr>').join(''))
            : empty('Players have posted prices for ' + M.vendorStocked + ' item' + (M.vendorStocked === 1 ? '' : 's') + ' we know an NPC sells, and none go for well over the vendor price yet (25%+, from 3+ posts). This grows as more vendor prices are added.')) + '</div>' +
        '<div class="tm-card"><h2>Buyers paying over typical</h2><p class="tm-why">The best offer on each item, 25% or more above what it usually sells for. Message them to sell direct.</p>' +
          (M.bigBids.length ? table('<th>Item</th><th class="num">Offering</th><th class="num">vs typical</th>',
            M.bigBids.map((r) => '<tr><td>' + il(r.e.name) + '<div class="tm-mats">' + sideLink(r.e.name, 'buy', r.n === 1 ? '1 buyer' : r.n + ' buyers') + '</div></td>' +
              '<td class="num coin">' + tp(r.o.u, r.e.stack) + who(r.o) + '</td><td class="num">' + vsTypical(r.o.u, r.e.typical) + '<div class="tm-mats">' + tp(r.e.typical, r.e.stack) + '</div></td></tr>').join(''))
            : empty('No one is paying over typical right now.')) + '</div>' +
        '<div class="tm-card"><h2>Listed under typical</h2><p class="tm-why">The cheapest ask on each item, 30% or more below what it usually sells for.</p>' +
          (M.bargains.length ? table('<th>Item</th><th class="num">Asking</th><th class="num">vs typical</th>',
            M.bargains.map((r) => '<tr><td>' + il(r.e.name) + '<div class="tm-mats">' + sideLink(r.e.name, 'sell', 'all sellers') + '</div></td>' +
              '<td class="num coin">' + tp(r.o.u, r.e.stack) + who(r.o) + '</td><td class="num">' + vsTypical(r.o.u, r.e.typical) + '<div class="tm-mats">' + tp(r.e.typical, r.e.stack) + '</div></td></tr>').join(''))
            : empty('Nothing listed well under typical right now.')) + '</div>' +
        '<div class="tm-card tm-wide"><p class="tm-why">Typical = the middle asking price over 30 days, from items with 5+ priced posts. Offers far from it (under a third, or over 3×) are left out as likely misreads. ' +
          'Want every buyer for one item? Open it on the <a href="#/auctions/all?side=buy">listings page with Buying (WTB)</a> selected.</p></div>' +
      '</div>' +
    '</section>' +

    '<footer class="tm-foot"><a class="tm-browse" href="#/auctions/all">Browse all listings →</a>' +
      '<div>' + AUC_SERVER + ' only, the server the LiveMNM stream shows. Prices are typical asks after removing outliers; anything from fewer than 5 posts is tagged <span class="tm-thin">thin data</span>. Ore, wood, herbs, fish, scraps and bone chips are priced per stack of 20, as players trade them.</div></footer>';

  // Tabs (remembered per browser)
  const show = (t) => {
    TM_TABS.forEach((x) => { $('tm-t-' + x).setAttribute('aria-selected', String(x === t)); $('tm-p-' + x).hidden = x !== t; });
    try { localStorage.setItem('mnmdb-tm-tab', t); } catch {}
  };
  document.querySelectorAll('.tm-tab').forEach((b) => b.addEventListener('click', () => show(b.dataset.tab)));
  let start = 'new'; try { const s = localStorage.getItem('mnmdb-tm-tab'); if (TM_TABS.includes(s)) start = s; } catch {}
  show(start);

  // Flip finder: every flip, sortable by column, filtered by price and how many posts
  // back the typical price. The view is remembered per browser.
  const FLIP_COLS = [
    ['gap', 'Gap', (f) => f.rank], ['roi', 'Return', (f) => f.roi],
    ['act', 'Activity', (f) => f.e.posts24 * 1000 + f.e.sellers.size + f.e.buyers.size], ['age', 'Oldest post', (f) => f.oldest],
  ];
  let fv = { sort: 'gap', band: 0, posts: 5 };
  try { fv = Object.assign(fv, JSON.parse(localStorage.getItem('mnmdb-flip-view') || '{}')); } catch {}
  const flipTable = () => {
    const band = FLIP_BANDS[fv.band] || FLIP_BANDS[0], col = FLIP_COLS.find((c) => c[0] === fv.sort) || FLIP_COLS[0];
    const rows = M.flips.filter((f) => { const pay = f.ask.u * (f.e.stack || 1); return f.e.n >= fv.posts && pay >= band[1] && pay < band[2]; })
      .sort((a, b) => col[2](b) - col[2](a));
    const th = (id) => { const c = FLIP_COLS.find((x) => x[0] === id), on = fv.sort === id;
      return '<th class="num" aria-sort="' + (on ? 'descending' : 'none') + '"><button class="tm-sort' + (on ? ' on' : '') + '" data-sort="' + id + '">' + c[1] + (on ? ' ▾' : '') + '</button></th>'; };
    $('flip-count').textContent = rows.length + ' of ' + M.flips.length + ' flip' + (M.flips.length === 1 ? '' : 's');
    $('flip-table').innerHTML = !M.flips.length ? empty('No flips in the last ' + TM_OFFER_DAYS + ' days.')
      : !rows.length ? empty('No flips match these filters. Try a wider price range or fewer posts.')
      : table('<th>Item</th><th class="num">Buy from</th><th class="num">Sell to</th>' + th('gap') + th('roi') + th('act') + th('age') + '<th class="num">Typical</th>',
        rows.map((f) => '<tr><td>' + il(f.e.name) + tmThin(f.e.n) + '<div class="tm-mats">' + sideLink(f.e.name, 'sell', 'all sellers') + ' · ' + sideLink(f.e.name, 'buy', 'all buyers') + '</div></td>' +
          '<td class="num coin">' + tp(f.ask.u, f.e.stack) + who(f.ask) + '</td><td class="num coin">' + tp(f.bid.u, f.e.stack) + who(f.bid) + '</td>' +
          '<td class="num coin"><span class="tm-up">+' + tp(f.gain, f.e.stack) + '</span></td><td class="num">' + roiText(f.roi) + '</td>' +
          '<td class="num">' + f.e.posts24 + ' today<div class="tm-mats">' + f.e.sellers.size + ' selling · ' + f.e.buyers.size + ' buying</div></td>' +
          '<td class="num">' + esc(aucAgo(new Date(f.oldest).toISOString())) + '</td>' +
          '<td class="num coin muted">' + tp(f.e.typical, f.e.stack) + '<div class="tm-mats">' + f.e.n + ' posts</div></td></tr>').join(''));
    $('flip-table').querySelectorAll('.tm-sort').forEach((b) => b.addEventListener('click', () => { fv.sort = b.dataset.sort; saveFlip(); }));
  };
  const saveFlip = () => { try { localStorage.setItem('mnmdb-flip-view', JSON.stringify(fv)); } catch {} flipTable(); };
  $('flip-band').value = String(fv.band); $('flip-posts').value = String(fv.posts);
  $('flip-band').addEventListener('change', (ev) => { fv.band = +ev.target.value; saveFlip(); });
  $('flip-posts').addEventListener('change', (ev) => { fv.posts = +ev.target.value; saveFlip(); });
  flipTable();

  // What's it worth? — every item seen at auction on this server
  const names = M.items.slice().sort((a, b) => b.posts - a.posts);
  // Every search is its own address (see `params` above): picking an item, or switching
  // between sellers and buyers, navigates there and the page loads afresh.
  const go = (name, s) => {
    const qs = new URLSearchParams();
    if (name) qs.set('item', name);
    if (s && s !== 'all') qs.set('side', s);
    const hash = '#/auctions' + (qs.toString() ? '?' + qs.toString() : '');
    if (location.hash === hash) renderTremMarket(); else location.hash = hash;
  };
  // Best match for typed text: exact name, else initials ("bcm"), else the busiest item
  // whose name contains it (see nameMatch).
  const matches = (text) => names.filter((e) => nameMatch(text, e.name)).sort((a, b) => nameRank(text, a.name) - nameRank(text, b.name));
  const findItem = (text) => { const t = String(text || '').trim().toLowerCase(); return t ? M.by[t] || matches(t)[0] : null; };
  const answer = (e, example) => {
    const box = $('tm-answer');
    if (!e.n && !e.bn) {
      box.innerHTML = '<div class="sub">' + il(e.name) + ' has been posted ' + e.posts + ' time' + (e.posts === 1 ? '' : 's') + ', but never with a price yet. ' +
        '<a href="#/auctions/' + encodeURIComponent(e.name) + '">See the posts →</a></div>';
      return;
    }
    const sp = (x) => coin(e.stack ? x * e.stack : x);
    // One price block per side: typical, range and post count, and a link to those posts.
    const block = (s, tag, label, typ, low, high, n) => {
      const posts = e.sidePosts[s];
      return '<div class="tm-pblock"><div class="sub"><span class="atag ' + s + '">' + tag + '</span> ' + label + '</div>' +
        (n ? '<div class="tm-big coin">' + sp(typ) + (e.stack ? ' <small>/stack of ' + e.stack + '</small>' : '') + '</div>' +
          '<div class="sub">' + (e.stack ? coin(typ) + ' each · ' : '') + (low !== high ? 'range ' + sp(low) + '–' + sp(high) + ' · ' : '') + n + ' priced post' + (n === 1 ? '' : 's') + tmThin(n) + '</div>'
          : '<div class="tm-big muted">No price yet</div>') +
        (posts ? '<div class="sub"><a href="#/auctions/' + encodeURIComponent(e.name) + '?side=' + s + '">see the ' + posts + ' ' + (s === 'buy' ? 'buy offer' : 'listing') + (posts === 1 ? '' : 's') + ' →</a></div>' : '') + '</div>';
    };
    const blocks = (side !== 'buy' ? block('sell', 'WTS', 'Sellers ask', e.typical, e.low, e.high, e.n) : '') +
      (side !== 'sell' ? block('buy', 'WTB', 'Buyers offer', e.bTypical, e.bLow, e.bHigh, e.bn) : '');
    const verdict = !e.n ? '' : e.vendorPays && e.typical >= e.vendorPays * 3 ? '<span class="tm-verdict post">Post it: players pay ' + Math.round(e.typical / e.vendorPays) + '× the vendor</span>'
      : e.vendorPays && e.typical < e.vendorPays * 1.5 ? '<span class="tm-verdict vendor">Just vendor it</span>'
      : e.market === 'sellers' ? '<span class="tm-verdict hot">In demand: buyers outnumber sellers</span>' : '';
    const fact = (k, v, s) => '<div class="tm-fact"><div class="k">' + k + '</div><div class="v">' + v + '</div>' + (s ? '<div class="sub">' + s + '</div>' : '') + '</div>';
    const none = '<span class="muted">No data</span>';
    box.innerHTML =
      '<div class="tm-answer-main"><div class="tm-answer-h">' + (example ? '<span class="tm-example">Example</span>' : '') + '<h2>' + il(e.name) + '</h2>' +
        '<span class="sub">on ' + AUC_SERVER + ' · ' + itemLink(e.name, 'item page and 30-day chart →') + '</span></div>' +
        '<div class="tm-pblocks">' + blocks + '</div>' +
        (verdict ? '<div class="tm-verdict-row">' + verdict + '</div>' : '') + '</div>' +
      '<div class="tm-facts">' +
        fact('Market, 10 days', tmArrow(e.market), e.sellers.size + ' selling · ' + e.buyers.size + ' buying') +
        fact('Vendor pays', e.vendorPays ? coin(e.vendorPays) : none, e.vendorPays ? 'best NPC buy price seen' : '') +
        fact('Vendor sells', e.vendorSells != null ? coin(e.vendorSells) : none, e.vendorSells != null ? 'buy it from an NPC' : '') +
        fact('Beta price', e.beta ? tmPrice(e.beta, e.stack) : none, e.beta ? 'closed beta, for reference' : '') +
      '</div>';
    // A new result slides in, so it's obvious the answer changed.
    box.classList.remove('is-new'); void box.offsetWidth; if (!example) box.classList.add('is-new');
  };
  const q = $('tm-q'), sugg = $('tm-sugg');
  const pick = (name) => { const e = M.by[String(name).toLowerCase()]; if (e) { sugg.hidden = true; go(e.name, side); } };
  q.addEventListener('input', () => {
    const t = q.value.trim().toLowerCase();
    const hits = t ? matches(t).slice(0, 8) : [];
    const price = (e) => side === 'buy' ? (e.bn ? tmPrice(e.bTypical, e.stack) : 'no buy price yet') : (e.n ? tmPrice(e.typical, e.stack) : 'no price yet');
    sugg.innerHTML = hits.map((e) => '<button type="button" data-pick="' + esc(e.name) + '"><span>' + esc(e.name) + '</span><span class="muted">' + price(e) + '</span></button>').join('');
    sugg.hidden = !hits.length;
  });
  q.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') sugg.hidden = true; });
  $('tm-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const text = q.value.trim(); if (!text) { q.focus(); return; }
    const hit = findItem(text);
    if (hit) pick(hit.name); else go(text, side); // the new page says nothing matched
  });
  $('content').querySelectorAll('[data-pick]').forEach((b) => b.addEventListener('click', () => pick(b.dataset.pick)));
  sugg.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pick]'); if (b) pick(b.dataset.pick); });
  document.querySelectorAll('.tm-side [data-side]').forEach((b) => b.addEventListener('click', () => go(picked, b.dataset.side)));
  if (!renderTremMarket.outsideClick) { // close suggestions on any click outside the search (bound once)
    renderTremMarket.outsideClick = true;
    document.addEventListener('click', (ev) => { const s = $('tm-sugg'); if (s && !ev.target.closest('.tm-search')) s.hidden = true; });
  }
  if (picked) {
    const hit = findItem(picked);
    q.value = hit ? hit.name : picked;
    if (hit) answer(hit);
    else {
      $('tm-answer').innerHTML = '<div class="sub">No ' + AUC_SERVER + ' auctions seen for “' + esc(picked) + '” yet. <button type="button" class="tm-linkbtn" id="tm-dbsearch">Search the whole database →</button></div>';
      $('tm-dbsearch').addEventListener('click', () => { $('search').value = picked; route(); });
    }
    const top = $('tm-answer').getBoundingClientRect().top;
    if (top < 0 || top > window.innerHeight * 0.6) $('tm-answer').scrollIntoView({ behavior: 'smooth', block: 'center' });
  } else {
    const first = QUICK[0] || (names.find((e) => e.n) || {}).name;
    if (first) answer(M.by[first.toLowerCase()], true);
  }
}

// Buying / Selling filter for the listings feed. Kept in the address as "?side=buy" or
// "?side=sell" (e.g. #/auctions/Wood?side=buy) so a filtered view can be linked.
let aucSide = 'all';
const AUC_SIDES = [['all', 'All'], ['sell', 'Selling (WTS)'], ['buy', 'Buying (WTB)']];
const aucSideOf = (l) => (l.intent === 'buy' ? 'buy' : l.intent === 'trade' || l.intent === 'inquiry' ? 'other' : 'sell'); // bare posts count as selling
async function renderAuctions(find) {
  const sm = /\?side=(buy|sell)$/i.exec(find || '');
  aucSide = sm ? sm[1].toLowerCase() : 'all';
  if (sm) find = find.slice(0, sm.index);
  if (find === 'all') find = '';
  if (!AUCTIONS) {
    $('content').innerHTML = '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/auctions">Trem Market</a> › all listings</div><h1>All listings</h1><p class="sub">Loading auctions…</p>';
    try { AUCTIONS = await (await fetch('./auctions.json?v=' + aucCacheV())).json(); } catch { AUCTIONS = { listings: [], requests: [], stats: {}, generatedAt: null }; }
  }
  const A = AUCTIONS;
  const priced = A.listings.filter((l) => l.price != null).length;
  const when = A.generatedAt ? new Date(A.generatedAt).toLocaleString() : '—';
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › <a href="#/auctions">Trem Market</a> › all listings</div><h1>All listings</h1>' +
    '<p class="sub">Player buy/sell auctions on the <b>' + AUC_SERVER + '</b> server, read from the <a href="https://www.twitch.tv/livemnm" target="_blank" rel="noopener">LiveMNM stream ↗</a>. ' +
    'This page updates <b>every 6 hours</b>, so listings can be a few hours old — watch the stream for live prices. Other servers will price differently. ' +
    '<span id="auc-meta"></span> Hover an item for its stats.</p>' +
    '<div class="auc-controls"><input id="auc-q" placeholder="Search item or seller…">' +
    '<select id="auc-sort"><option value="new">Newest</option><option value="price">Price (high→low)</option><option value="item">Item name</option></select>' +
    '<div class="auc-seg" role="group" aria-label="Show buyers or sellers">' + AUC_SIDES.map(([id, label]) =>
      '<button type="button" class="toggle-btn' + (id === aucSide ? ' is-on' : '') + '" data-side="' + id + '" aria-pressed="' + (id === aucSide) + '">' + label + '</button>').join('') + '</div>' +
    '<button id="auc-priced" class="toggle-btn" type="button" aria-pressed="false">Prices Only</button></div>' +
    '<div class="auc-cols"><div class="auc-panel"><div class="auc-head">' + AUC_SERVER + ' <span id="auc-live-n" class="muted"></span></div><div id="auc-live"></div></div></div>' +
    '<div class="auc-panel" style="margin-top:16px"><div class="auc-head">🛠 Crafting / gear requests <span class="muted" id="auc-reqn"></span></div><div id="auc-reqs"></div></div>';
  if (find) $('auc-q').value = find;
  ['auc-q', 'auc-sort'].forEach((id) => { const el = $(id); if (el) { el.addEventListener('input', paintAuctions); el.addEventListener('change', paintAuctions); } });
  const pb = $('auc-priced');
  if (pb) pb.addEventListener('click', () => { const on = pb.getAttribute('aria-pressed') !== 'true'; pb.setAttribute('aria-pressed', String(on)); pb.classList.toggle('is-on', on); paintAuctions(); });
  document.querySelectorAll('.auc-seg [data-side]').forEach((b) => b.addEventListener('click', () => {
    aucSide = b.dataset.side;
    document.querySelectorAll('.auc-seg [data-side]').forEach((x) => { const on = x === b; x.classList.toggle('is-on', on); x.setAttribute('aria-pressed', String(on)); });
    // Update the address without re-routing, so the filtered view can be shared.
    const base = location.hash.replace(/\?side=\w+$/i, '');
    try { history.replaceState(null, '', aucSide === 'all' ? base : base + '?side=' + aucSide); } catch {}
    paintAuctions();
  }));
  paintAuctions(); aucReqs(); aucHoverInit(); aucUpdateMeta(); aucAutoRefreshInit();
}
// The listings feed (#/auctions/all or /<item>) — not the Trem Market landing page.
const onAuctionsPage = () => /^auctions\//.test(decodeURIComponent(location.hash.replace(/^#\/?/, '')));
// Header line: counts + how long ago the data was published (kept fresh by the tick).
function aucUpdateMeta() {
  const el = $('auc-meta'); if (!el || !AUCTIONS) return;
  const priced = AUCTIONS.listings.filter((l) => l.price != null).length;
  el.innerHTML = '<b>' + AUCTIONS.listings.length + '</b> listings · ' + priced + ' priced · ' + aucReqRecentCount() +
    ' requests (24h) · updated ' + esc(aucAgo(AUCTIONS.generatedAt) || '—');
}
// Poll for a newer auctions.json; if the data changed, swap it in and repaint —
// but not while the user is mid-hover or typing a search (don't yank the DOM).
async function aucCheckForUpdate() {
  if (!onAuctionsPage()) return;
  const pop = $('auc-pop'), q = $('auc-q');
  if ((pop && pop.classList.contains('show')) || (q && document.activeElement === q)) return;
  try {
    const fresh = await (await fetch('./auctions.json?v=' + aucCacheV())).json();
    if (fresh && fresh.generatedAt && (!AUCTIONS || fresh.generatedAt !== AUCTIONS.generatedAt)) {
      AUCTIONS = fresh;
      paintAuctions(); aucReqs(); aucUpdateMeta();
      const m = $('auc-meta'); if (m) { m.classList.remove('auc-flash'); void m.offsetWidth; m.classList.add('auc-flash'); }
    }
  } catch {}
}
// Keep the page feeling live: every minute refresh the "x ago" times in place
// (no repaint, so hovers aren't disturbed) and every ~3 min check for new data.
// Also checks whenever the tab regains focus. Stops when you leave the page.
let aucRefreshTimer = null, aucRefreshWired = false;
function aucAutoRefreshInit() {
  clearInterval(aucRefreshTimer);
  let ticks = 0;
  aucRefreshTimer = setInterval(() => {
    if (!onAuctionsPage()) { clearInterval(aucRefreshTimer); aucRefreshTimer = null; return; }
    document.querySelectorAll('#content .aw[data-seen]').forEach((c) => { c.textContent = aucAgo(c.getAttribute('data-seen')); });
    aucUpdateMeta();
    if (++ticks % 3 === 0) aucCheckForUpdate();
  }, 60000);
  if (!aucRefreshWired) {
    aucRefreshWired = true;
    const onShow = () => { if (!document.hidden) aucCheckForUpdate(); };
    window.addEventListener('focus', onShow);
    document.addEventListener('visibilitychange', onShow);
  }
}
const AUC_RECENT_N = 50; // recent feed shows this many live rows before compressing older ones
const aucPricedOnly = () => { const b = $('auc-priced'); return !b || b.getAttribute('aria-pressed') === 'true'; };
// Base filter for one server: search + buying/selling (the priced-only toggle is applied by the caller).
function aucBase(server) {
  const q = ($('auc-q').value || '').trim().toLowerCase();
  let rs = AUCTIONS.listings.filter((l) => l.server === server);
  if (aucSide !== 'all') rs = rs.filter((l) => aucSideOf(l) === aucSide);
  if (q) rs = rs.filter((l) => nameMatch(q, l.item) || String(l.player).toLowerCase().includes(q));
  return rs;
}
// "Recent activity" — raw per-post feed, most recent first (a live scrolling
// feed). No-price rows sit in their chronological place, greyed, and only when
// "Priced Listings Only" is off.
function aucRecentRows(server) {
  const pricedOnly = aucPricedOnly(), sort = $('auc-sort').value;
  let rs = aucBase(server);
  if (pricedOnly) rs = rs.filter((l) => l.price != null);
  return rs.sort((a, b) =>
    sort === 'item' ? a.item.localeCompare(b.item) :
    sort === 'price' ? aucUnit(b) - aucUnit(a) : // compare on per-unit price
    (b.seen || '').localeCompare(a.seen || '')); // default: newest first
}
// Per-unit price for a listing (normalized at publish time); 0 if unpriced.
const aucUnit = (l) => l.unit != null ? l.unit : (l.price || 0);
// Collapse a set of listings to one entry per item: sell-price range + how many
// are selling / buying it. Used for the compressed tail of the ticker feed.
function aggregateItems(list) {
  const map = new Map();
  for (const l of list) {
    const k = l.item.toLowerCase();
    let g = map.get(k);
    if (!g) { g = { item: l.item, matched: l.matched, stack: l.stack || null, sellers: new Set(), buyers: new Set(), prices: [], sightings: 0 }; map.set(k, g); }
    g.sightings += (l.count || 1); // total times this item was read — the "most seen" measure
    if (l.intent === 'buy') g.buyers.add(l.player);
    else { g.sellers.add(l.player); if (l.price != null) g.prices.push(listingUnit(l)); } // per-unit, so ranges compare fairly
  }
  return [...map.values()].map((g) => ({
    item: g.item, matched: g.matched, stack: g.stack, sellers: g.sellers.size, buyers: g.buyers.size, sightings: g.sightings,
    low: g.prices.length ? Math.min.apply(null, g.prices) : null,
    high: g.prices.length ? Math.max.apply(null, g.prices) : null,
    priced: g.prices.length > 0,
  }));
}
const aucPriceCell = (priced, low, high, stack) => {
  if (!priced) return '<span class="muted">—</span>';
  const range = (a, b) => (Math.round(a) === Math.round(b) ? esc(coin(a)) : esc(coin(a)) + '–' + esc(coin(b)));
  if (stack) return '<span title="stack of ' + stack + '">' + range(low * stack, high * stack) + '<span class="muted">/stack</span></span> <span class="muted">· ' + range(low, high) + ' ea</span>';
  return range(low, high);
};
// Listing time, in the viewer's local timezone (e.g. "Jul 6, 5:03 PM"), with the
// full timestamp on hover — so you can track when something was posted.
const aucTime = (iso) => { if (!iso) return ''; const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
// Relative "how long ago" — easier to gauge if the seller might still be around.
// The exact timestamp is preserved in the data (seen) and shown on hover.
const aucAgo = (iso) => {
  if (!iso) return '';
  const d = new Date(iso); if (isNaN(d)) return '';
  const s = Math.max(0, Math.round((Date.now() - d.getTime()) / 1000));
  if (s < 60) return 'just now';
  const m = Math.round(s / 60); if (m < 60) return m + ' min ago';
  const h = Math.round(m / 60); if (h < 24) return h + ' hr' + (h === 1 ? '' : 's') + ' ago';
  const dy = Math.round(h / 24); return dy + ' day' + (dy === 1 ? '' : 's') + ' ago';
};
// Bulk tradeskill materials (ore, wood, herbs, fish, scraps…) trade by the stack: auctions.json
// carries each one's stack size, and their prices read "2s/stack · 10c ea" everywhere.
const stackSize = (name) => (AUCTIONS && AUCTIONS.stacks && AUCTIONS.stacks[String(name).toLowerCase()]) || null;
const perStackHtml = (unit, stack) => '<span title="stack of ' + stack + '">' + esc(coin(unit * stack)) + '<span class="muted">/stack</span></span> <span class="muted">· ' + esc(coin(unit)) + ' ea</span>';
// Per-unit price, unrounded for stack listings (2s 50c a stack = 12.5c each) so the
// stack price shown back is exactly what was posted.
const listingUnit = (l) => (l.stack && l.perStack ? l.price / l.stack : l.unit != null ? l.unit : l.price);
// Price cell — shows the per-unit price with an "ea" tag when a quantity/stack was
// listed (the whole-lot total is on hover); otherwise the plain price.
function aucPriceDisplay(l) {
  if (l.price == null) return '<span class="muted">—</span>';
  if (l.stack && l.perStack) return perStackHtml(l.price / l.stack, l.stack);
  const multi = l.perStack || (l.qty && l.qty > 1);
  if (multi && l.unit != null) {
    const q = l.perStack ? 'stack (20)' : '×' + l.qty;
    return esc(aucCoin(l.unit)) + ' <span class="muted" title="' + q + ' = ' + esc(aucCoin(l.price)) + '">ea</span>';
  }
  return esc(l.priceStr || aucCoin(l.price));
}
const aucRecentRowHtml = (l) =>
  '<tr data-item="' + esc(l.item) + '"' + (l.price == null ? ' class="noprice"' : '') + '><td class="at">' + aucTag(l.intent) + (l.assumed ? '<span class="amute" title="intent inferred">?</span>' : '') + '</td>' +
  '<td class="ai">' + (l.matched ? itemLink(l.item, l.item) : esc(l.item)) + (l.qty ? ' <span class="muted">×' + l.qty + '</span>' : '') + '</td>' +
  '<td class="ap">' + aucPriceDisplay(l) + '</td>' +
  '<td class="muted">' + esc(l.player) + '</td>' +
  '<td class="aw muted" data-seen="' + esc(l.seen || '') + '" title="' + esc(aucTime(l.seen)) + '">' + esc(aucAgo(l.seen)) + '</td></tr>';
const aucItemRowHtml = (g) =>
  '<tr data-item="' + esc(g.item) + '"' + (g.priced ? '' : ' class="noprice"') + '>' +
  '<td class="ai">' + (g.matched ? itemLink(g.item, g.item) : esc(g.item)) + '</td>' +
  '<td class="ap">' + aucPriceCell(g.priced, g.low, g.high, g.stack) + '</td>' +
  '<td class="muted">' + g.sellers + ' selling' + (g.buyers ? ' · ' + g.buyers + ' buying' : '') +
  (g.sightings ? ' · <span title="times seen in the feed">seen ' + g.sightings + '×</span>' : '') + '</td></tr>';
const aucTable = (rowsHtml) => '<table class="auc"><tbody>' + rowsHtml + '</tbody></table>';
const AUC_MAX_ITEMS = 250; // cap what the page shows; search still spans the whole published set
const AUC_TOP_ITEMS = 50;  // grouped tail shows only the 50 most-seen items per server
function paintAuctions() {
  const searching = ($('auc-q').value || '').trim().length > 0;
  for (const [srv, id] of [[AUC_SERVER, 'auc-live']]) {
    const rs = aucRecentRows(srv);
    $(id + '-n').textContent = rs.length;
    const recent = rs.slice(0, AUC_RECENT_N), older = rs.slice(AUC_RECENT_N);
    let html = recent.length ? aucTable(recent.map(aucRecentRowHtml).join('')) : '<div class="auc-empty">' + (aucSide === 'buy' ? 'No one is buying this right now.' : aucSide === 'sell' ? 'No one is selling this right now.' : 'No listings.') + '</div>';
    if (older.length) {
      // Rank the grouped tail by how often each item was seen and show only the top
      // 50 — the long low-activity tail past that isn't useful (search still reaches it).
      let agg = aggregateItems(older).sort((a, b) => b.sightings - a.sightings || b.sellers - a.sellers || a.item.localeCompare(b.item));
      if (aucPricedOnly()) agg = agg.filter((g) => g.priced); // keep the grouped tail consistent with the filter
      const total = agg.length;
      if (!searching) agg = agg.slice(0, AUC_TOP_ITEMS);
      if (agg.length) html += '<div class="auc-subhead">Top ' + agg.length + ' most-seen item' + (agg.length === 1 ? '' : 's') +
        (total > agg.length ? ' <span class="muted">(' + (total - agg.length) + ' more — search to find them)</span>' : '') + '</div>' + aucTable(agg.map(aucItemRowHtml).join(''));
    }
    $(id).innerHTML = html;
  }
}
// When a request was last seen (falls back to first-seen for older data).
const aucReqWhen = (r) => new Date(r.lastSeen || r.seen || 0).getTime();
// A short label for a request — its stat/category ask, or the raw text.
const aucReqLabel = (r) => [r.plus && r.plus.length ? '+' + r.plus.join('/') : '', (r.stats || []).join('/'), r.category].filter(Boolean).join(' ') || (r.text || '').trim();
const aucReqRecentCount = () => (AUCTIONS && AUCTIONS.requests || []).filter((r) => aucReqWhen(r) >= Date.now() - 24 * 3600 * 1000).length;
// Requests: a "most requested (last 7 days)" demand summary + the raw feed limited
// to the last 24h. Anything older than a day isn't useful, so it's dropped from the
// live list but still counts toward the weekly demand picture.
function aucReqs() {
  const rq = (AUCTIONS.requests || []);
  const now = Date.now(), day = 24 * 3600 * 1000, week = 7 * day;

  // Most-requested asks over the last 7 days, grouped by their stat/category label
  // and ranked by how many distinct players asked.
  const demand = new Map();
  for (const r of rq) {
    if (aucReqWhen(r) < now - week) continue;
    const key = aucReqLabel(r).toLowerCase(); if (!key) continue;
    let g = demand.get(key);
    if (!g) { g = { label: aucReqLabel(r), players: new Set(), n: 0 }; demand.set(key, g); }
    g.players.add(r.player); g.n++;
  }
  const top = [...demand.values()].sort((a, b) => b.players.size - a.players.size || b.n - a.n).slice(0, 12);
  const topHtml = top.length
    ? '<div class="auc-demand">' + top.map((g) => '<span class="auc-dchip">' + esc(g.label) + ' <b>' + g.players.size + '</b></span>').join('') + '</div>'
    : '<div class="auc-empty">No requests in the last 7 days.</div>';

  // The live feed — last 24h only, newest first.
  const recent = rq.filter((r) => aucReqWhen(r) >= now - day).sort((a, b) => aucReqWhen(b) - aucReqWhen(a));
  const recentHtml = recent.length
    ? '<table class="auc"><tbody>' + recent.map((r) => {
        const t = r.lastSeen || r.seen || '';
        return '<tr><td class="at">' + aucTag(r.intent || 'buy') + '</td><td class="ai">' + esc(aucReqLabel(r)) + '</td><td class="muted">' + esc(r.server) + '</td><td class="muted">' + esc(r.player) +
          '</td><td class="aw muted" data-seen="' + esc(t) + '" title="' + esc(aucTime(t)) + '">' + esc(aucAgo(t)) + '</td></tr>';
      }).join('') + '</tbody></table>'
    : '<div class="auc-empty">No requests in the last 24 hours.</div>';

  $('auc-reqs').innerHTML =
    '<div class="auc-reqsub">Most requested · last 7 days <span class="muted">(number = players asking)</span></div>' + topHtml +
    '<div class="auc-reqsub">Recent · last 24 hours</div>' + recentHtml;
  const rn = $('auc-reqn'); if (rn) rn.textContent = recent.length;
}
function aucPopEl() { let el = $('auc-pop'); if (!el) { el = document.createElement('div'); el.id = 'auc-pop'; document.body.appendChild(el); } return el; }
// Full item stat-card body from a stats-like object — works for auction stats and
// for a plain wiki entry (item.wiki), so the same hover card serves every table.
function statCardInner(s) {
  const sign = (n) => (n > 0 ? '+' : '') + n;
  const chips = (ps) => '<div class="achips">' + ps.map(([k, v]) => '<span class="achip ' + (v < 0 ? 'neg' : 'pos') + '">' + esc(k) + ' ' + sign(v) + '</span>').join('') + '</div>';
  const row = (a) => a.length ? '<div class="arow">' + a.join(' · ') + '</div>' : '';
  const P = [];
  if (s.flags && s.flags.length) P.push('<div class="aflags">' + s.flags.map((f) => '<span class="aflag">' + esc(f) + '</span>').join('') + '</div>');
  if (s.effect) {
    const e = s.effect, extra = [e.trigger || '', e.castTime ? 'Cast ' + esc(e.castTime) : '', e.level ? 'Lvl ' + e.level : ''].filter(Boolean).join(' · ');
    P.push('<div class="arow aeff"><span class="muted">Effect</span> <strong>' + esc(e.name) + '</strong>' + (extra ? ' <span class="muted">(' + esc(extra) + ')</span>' : '') + effectDescHTML(e) + '</div>');
  }
  P.push(row([s.slot ? 'Slot ' + esc(s.slot) : ''].filter(Boolean)));
  if (s.dmg != null || s.delay != null || s.skill) P.push(row([s.dmg != null ? 'DMG ' + s.dmg : '', s.delay != null ? 'Delay ' + s.delay : '', (s.dmg != null && s.delay) ? 'Ratio ' + ratioStr(s.dmg / s.delay) : '', s.skill ? esc(s.skill) : ''].filter(Boolean)));
  const st = Object.entries(s.stats || {}); if (s.ac != null) st.unshift(['AC', s.ac]); if (st.length) P.push(chips(st));
  const vit = []; if (s.hp != null) vit.push(['HP', s.hp]); if (s.mana != null) vit.push(['Mana', s.mana]); if (s.haste != null) vit.push(['Haste', s.haste]);
  if (vit.length) P.push(chips(vit));
  const rz = Object.entries(s.resists || {}); if (rz.length) P.push(chips(rz));
  P.push(row([s.weight != null ? 'Weight ' + s.weight : '', s.size ? 'Size ' + esc(s.size) : '', s.vendor != null ? 'Vendor ' + esc(aucCoin(s.vendor)) : ''].filter(Boolean)));
  if (s.container) P.push('<div class="arow"><span class="muted">Holds</span> ' + s.container.capacity + ' slots' + (s.container.maxSize ? ' · ' + esc(s.container.maxSize) + ' max' : '') + '</div>');
  if (s.class) P.push('<div class="arow"><span class="muted">Class</span> ' + esc(s.class) + '</div>');
  if (s.race) P.push('<div class="arow"><span class="muted">Race</span> ' + esc(s.race) + '</div>');
  if (s.tradeskills && s.tradeskills.length) P.push('<div class="arow"><span class="muted">Used in</span> <span class="ats">' + esc(s.tradeskills.join(', ')) + '</span></div>');
  const src = [];
  const zones = s.zones || s.wikiZones;
  if (zones && zones.length) src.push('Zones: ' + esc(zones.join(', ')));
  if (s.from && s.from.length) src.push('Drops: ' + esc(s.from.join(', ')));
  return P.filter(Boolean).join('') + (src.length ? '<div class="asrc">' + src.join('<br>') + '</div>' : '');
}
// Card for a hovered item name — prefers live auction stats (has a vendor price),
// falls back to the item's wiki entry so it works on every page.
function itemCardHTML(name) {
  const s = (AUCTIONS && AUCTIONS.stats && AUCTIONS.stats[String(name).toLowerCase()]) || (itemByName[name] && itemByName[name].wiki) || null;
  const icon = (s && s.icon) ? '<img src="' + esc(s.icon) + '" alt="">' : '';
  const head = '<div class="aph">' + icon + '<span class="apn">' + esc(name) + '</span></div>';
  if (!s) return head + '<div class="anone">No wiki info yet.</div>';
  const body = statCardInner(s);
  return head + (body.trim() ? body : '<div class="anone">No wiki info yet.</div>');
}
let hoverWired = false;
function cardHoverInit() {
  if (hoverWired) return; hoverWired = true;
  const pop = aucPopEl();
  document.addEventListener('mouseover', (e) => { const tr = e.target.closest && e.target.closest('#content tr[data-item]'); if (tr) { pop.innerHTML = itemCardHTML(tr.dataset.item); pop.classList.add('show'); } else pop.classList.remove('show'); });
  document.addEventListener('mousemove', (e) => { if (!pop.classList.contains('show')) return; const w = pop.offsetWidth || 280, h = pop.offsetHeight || 160; pop.style.left = Math.min(e.clientX + 14, window.innerWidth - w - 10) + 'px'; pop.style.top = Math.min(e.clientY + 14, window.innerHeight - h - 10) + 'px'; });
}
const aucHoverInit = cardHoverInit;   // auctions page
const itemHoverInit = cardHoverInit;  // advanced search + best in slot

// ---- Advanced (stat) search ----
const ADV_STATS = ['STR', 'STA', 'AGI', 'DEX', 'INT', 'WIS', 'CHA', 'AC', 'HP'];
const advStatOf = (w, s) => s === 'AC' ? (w.ac || 0) : s === 'HP' ? (w.hp || 0) : ((w.stats && w.stats[s]) || 0);
// Weapon type = the ItemBox `skill` code, shown/filtered by a readable name.
const WEAPON_TYPES = { SLA: 'Slashing', BLG: 'Blunt', STA: 'Piercing', ARC: 'Archery', H2H: 'Hand to Hand', THR: 'Throwing' };
const weaponType = (w) => (w && w.skill && WEAPON_TYPES[w.skill]) || '';
// Damage-to-delay ratio — a DPS proxy the wiki doesn't list; computed live for every
// weapon that has both a damage and a delay value (higher = more damage per tick).
const weaponRatio = (w) => (w && w.dmg != null && w.delay) ? w.dmg / w.delay : null;
const ratioStr = (r) => r == null ? '' : (Math.round(r * 100) / 100).toFixed(2);
// Items that exist on the wiki but aren't obtainable in-game yet (e.g. mithril
// crafted gear). Flagged by name for now — extend the pattern when more are known.
const UNRELEASED_RE = /mithril/i;
const isUnreleased = (name) => UNRELEASED_RE.test(name || '');
const unreleasedTag = (name) => isUnreleased(name)
  ? ' <span class="tag warn" title="Not in the game yet — exists on the wiki but isn’t obtainable in-game">Not in game</span>' : '';
// A crafted item = the result of a tradeskill recipe. "Not droppable" excludes
// anything a mob drops (observed drops or the wiki's dropper list) — so the CRAFTED
// filter shows only gear you make, not gear that also drops.
const isCraftedResult = (i) => !!recipesByResult[(i.name || '').toLowerCase()];
const isDroppable = (i) => !!((i.droppedBy && i.droppedBy.length) || (i.wiki && i.wiki.from && i.wiki.from.length));

// Lowercased mob name → level (only mobs whose level we know). Built once.
let _mobLevels = null;
function mobLevelByName() {
  if (_mobLevels) return _mobLevels;
  _mobLevels = {};
  // Primary source: wiki levels scraped for every item dropper (keys already lowercase).
  for (const [n, l] of Object.entries(DROP_LEVELS)) if (Number.isFinite(l)) _mobLevels[n] = l;
  // Fall back to the ledger mobs (wiki level or /con estimate) where the scrape had nothing.
  for (const [n, d] of Object.entries(DATA.mobs || {})) { const l = mobLevel(d); if (Number.isFinite(l) && _mobLevels[n.toLowerCase()] == null) _mobLevels[n.toLowerCase()] = l; }
  return _mobLevels;
}
// The lowest-level mob known to drop this item (observed drops + the wiki's "from"
// list). null when no dropper's level is known. Powers the "max mob level" filter —
// a level-20 player can find gear farmable from mobs at or below their level.
function itemMinDropperLevel(i) {
  const ml = mobLevelByName();
  const names = new Set();
  (i.droppedBy || []).forEach((d) => d.mob && names.add(d.mob.toLowerCase()));
  ((i.wiki && i.wiki.from) || []).forEach((n) => names.add(String(n).toLowerCase()));
  let min = Infinity;
  for (const n of names) { const l = ml[n]; if (l != null && l < min) min = l; }
  return min === Infinity ? null : min;
}
// Advanced Search hosts two tools under one page: a stat filter and the
// Best-in-Slot builder. #/bis deep-links straight to the Best-in-slot tab.
function advShowTab(t) {
  const s = $('adv-search-panel'), b = $('adv-bis-panel');
  if (s) s.style.display = t === 'bis' ? 'none' : '';
  if (b) b.style.display = t === 'bis' ? '' : 'none';
  document.querySelectorAll('.adv-tab').forEach((x) => x.classList.toggle('is-on', x.dataset.tab === t));
}
// Wiki slot text is messy — stray HTML entities ("PRIMARY &emsp; Two Handed"),
// typos ("CEHST"), and multi-slot items ("PRIMARY SECONDARY"). Decode + drop the
// handedness words for a plain display fallback; itemSlots() does the canonical
// tokenising (typo-fixing + multi-slot splitting) used for the dropdown + filter.
const cleanSlot = (s) => String(s || '')
  .replace(/&(?:emsp|ensp|nbsp|thinsp|#8195|#8194|#8201|#160);/gi, ' ')
  .replace(/\b(?:one|two)[\s-]*handed\b/gi, ' ')
  .replace(/\s+/g, ' ').trim().toUpperCase();
// Readable canonical slot(s) for an item, e.g. "PRIMARY (2H)" or "CHEST" — falls
// back to the cleaned raw text for odd slots itemSlots doesn't recognise (BAG, etc.).
function slotLabel(w) {
  const { slots, twoH } = itemSlots(w && w.slot);
  const base = [...slots].join(' / ');
  return base ? base + (twoH ? ' (2H)' : '') : cleanSlot(w && w.slot);
}
function renderAdvanced() {
  const tab = decodeURIComponent(location.hash.replace(/^#\/?/, '')).toLowerCase() === 'bis' ? 'bis' : 'search';
  // Canonical single slots for the dropdown; odd slots itemSlots can't map keep their cleaned name.
  const slotSet = new Set();
  for (const i of DATA.items) {
    const w = i.wiki; if (!w || !w.slot) continue;
    const { slots: ss } = itemSlots(w.slot);
    if (ss.size) ss.forEach((s) => slotSet.add(s)); else { const c = cleanSlot(w.slot); if (c) slotSet.add(c); }
  }
  const slots = [...slotSet].filter((s) => s !== 'BARDING').sort(); // BARDING is a stray wiki-only item, not a real gear slot
  const statInputs = ADV_STATS.map((s) => '<label class="adv-stat">' + s + ' ≥ <input type="number" id="adv-' + s + '" min="0" inputmode="numeric"></label>').join('') +
    '<label class="adv-stat" title="Weapon max damage">DMG ≥ <input type="number" id="adv-dmg" min="0" inputmode="numeric"></label>' +
    '<label class="adv-stat" title="Damage-to-delay ratio (weapons)">Ratio ≥ <input type="number" id="adv-ratio" min="0" step="0.05" inputmode="decimal"></label>';
  const statOpt = (id, blank) => '<select id="' + id + '"><option value="">' + blank + '</option>' + BIS_STATS.map((s) => '<option>' + s + '</option>').join('') + '</select>';
  $('content').innerHTML =
    '<div class="crumb"><a href="#/">MnMdb</a> › advanced search</div><h1>Advanced Search</h1>' +
    '<div class="adv-tabs">' +
      '<button class="adv-tab" type="button" data-tab="search">Stat search</button>' +
      '<button class="adv-tab" type="button" data-tab="bis">Best in slot</button>' +
    '</div>' +
    '<div id="adv-search-panel">' +
      '<p class="sub">Filter items by their stats. Leave a field blank to ignore it.</p>' +
      '<div class="adv-controls">' +
        '<input id="adv-name" placeholder="Item name contains…">' +
        '<select id="adv-slot"><option value="">Any slot</option>' + slots.map((s) => '<option>' + esc(s) + '</option>').join('') + '</select>' +
        '<select id="adv-class"><option value="">Any class</option>' + MNM_CLASSES.map((c) => '<option>' + c + '</option>').join('') + '</select>' +
        '<select id="adv-wpntype"><option value="">Any weapon type</option>' + Object.keys(WEAPON_TYPES).map((k) => '<option value="' + k + '">' + esc(WEAPON_TYPES[k]) + '</option>').join('') + '</select>' +
        '<select id="adv-effect"><option value="">Any effect</option><option value="any">Has an effect</option><option value="Click">Clicky</option><option value="Proc">Proc / combat</option><option value="Worn">Worn</option></select>' +
        '<input id="adv-maxlvl" type="number" min="1" inputmode="numeric" placeholder="Max mob level">' +
        '<label class="adv-check"><input type="checkbox" id="adv-magic"> MAGIC</label>' +
        '<label class="adv-check" title="Only tradeskill-crafted items (a recipe result, not dropped by mobs)"><input type="checkbox" id="adv-crafted"> CRAFTED</label>' +
      '</div>' +
      '<div class="adv-stats">' + statInputs + '</div>' +
      '<div id="adv-results"></div>' +
    '</div>' +
    '<div id="adv-bis-panel">' +
      '<p class="sub">Pick a class — its wiki stat priorities fill in with balanced weights. Change any stat or type your own weight next to it (how much that stat counts toward an item’s score), and we assemble the highest-scoring wearable set. Blank a stat to ignore it.</p>' +
      '<div class="adv-controls bis-row1">' +
        '<select id="bis-class"><option value="">Any class</option>' + MNM_CLASSES.map((c) => '<option>' + c + '</option>').join('') + '</select>' +
        '<input id="bis-maxlvl" type="number" min="1" inputmode="numeric" placeholder="Max Mob Level">' +
        '<select id="bis-depth" title="Build one best set, or list the top few items per slot"><option value="1">Best set</option><option value="3">Top 3 per slot</option><option value="5">Top 5 per slot</option></select>' +
        '<select id="bis-wpn-method" title="How to rank weapons: by your stat priorities, by damage-to-delay ratio (a DPS proxy), or by raw max damage"><option value="stats">Weapon: stats</option><option value="ratio">Weapon: best ratio</option><option value="maxdmg">Weapon: max damage</option></select>' +
      '</div>' +
      '<div class="adv-controls bis-row2">' +
        [1, 2, 3].map((n) => '<span class="bis-prow">' + statOpt('bis-p' + n, 'Priority ' + n + '…') +
          '<label class="bis-wlab">× <input type="number" id="bis-w' + n + '" class="bis-w" min="0" step="0.1" inputmode="decimal" value="' + BIS_WEIGHT_PRESETS.balanced[n - 1] + '"></label></span>').join('') +
      '</div>' +
      '<div id="bis-results"></div>' +
    '</div>';
  ['adv-name', 'adv-slot', 'adv-class', 'adv-wpntype', 'adv-effect', 'adv-maxlvl', 'adv-magic', 'adv-crafted', 'adv-dmg', 'adv-ratio'].concat(ADV_STATS.map((s) => 'adv-' + s))
    .forEach((id) => { const el = $(id); if (el) el.addEventListener('input', paintAdvanced); });
  ['bis-p1', 'bis-p2', 'bis-p3', 'bis-depth', 'bis-wpn-method'].forEach((id) => { const el = $(id); if (el) el.addEventListener('change', paintBis); });
  ['bis-w1', 'bis-w2', 'bis-w3', 'bis-maxlvl'].forEach((id) => { const el = $(id); if (el) el.addEventListener('input', paintBis); });
  // Picking a class auto-fills its suggested stats AND resets their weights to the
  // balanced default (not locked — change either after). Runs before the repaint.
  const bc = $('bis-class');
  if (bc) bc.addEventListener('change', () => {
    const d = CLASS_STATS[bc.value], bal = BIS_WEIGHT_PRESETS.balanced;
    if (d) for (const n of [1, 2, 3]) { $('bis-p' + n).value = d[n - 1] || ''; $('bis-w' + n).value = bal[n - 1]; }
    paintBis();
  });
  document.querySelectorAll('.adv-tab').forEach((b) => b.addEventListener('click', () => advShowTab(b.dataset.tab)));
  advShowTab(tab);
  paintAdvanced(); paintBis();
}
function paintAdvanced() {
  const name = ($('adv-name').value || '').trim().toLowerCase();
  const slot = ($('adv-slot').value || '').toUpperCase();
  const cls = ($('adv-class').value || '').trim().toUpperCase();
  const wpnType = $('adv-wpntype').value; // ItemBox skill code, e.g. 'SLA'
  const eff = $('adv-effect').value;
  const maxlvlRaw = $('adv-maxlvl').value;
  const maxlvl = maxlvlRaw !== '' ? +maxlvlRaw : null;
  const ratioRaw = $('adv-ratio').value;
  const ratioMin = ratioRaw !== '' ? +ratioRaw : null;
  const dmgRaw = $('adv-dmg').value;
  const dmgMin = dmgRaw !== '' ? +dmgRaw : null;
  const magic = $('adv-magic').checked;
  const crafted = $('adv-crafted').checked;
  const mins = {};
  for (const s of ADV_STATS) { const v = $('adv-' + s).value; if (v !== '') mins[s] = +v; }
  const anyFilter = name || slot || cls || wpnType || eff || maxlvl != null || ratioMin != null || dmgMin != null || magic || crafted || Object.keys(mins).length;
  const box = $('adv-results');
  if (!anyFilter) { box.innerHTML = '<p class="sub">Enter a filter above to search.</p>'; return; }
  const results = DATA.items.map((i) => ({ i, dropLvl: maxlvl != null ? itemMinDropperLevel(i) : null })).filter(({ i, dropLvl }) => {
    const w = i.wiki; if (!w) return false;
    if (name && !i.name.toLowerCase().includes(name)) return false;
    if (slot) { const ss = itemSlots(w.slot); if (!ss.slots.has(slot) && cleanSlot(w.slot) !== slot) return false; }
    if (cls && !bisClassFits(w, cls)) return false; // the class or ALL — matches the BiS rule
    if (wpnType && (w.skill || '') !== wpnType) return false;
    if (ratioMin != null) { const r = weaponRatio(w); if (r == null || r < ratioMin) return false; }
    if (dmgMin != null) { if (w.dmg == null || w.dmg < dmgMin) return false; }
    if (eff) { if (!w.effect) return false; if (eff !== 'any' && (w.effect.trigger || '') !== eff) return false; }
    if (maxlvl != null && (dropLvl == null || dropLvl > maxlvl)) return false; // farmable from a mob at/below this level
    if (magic && !(w.flags && w.flags.includes('MAGIC'))) return false;
    if (crafted && !(isUnreleased(i.name) || (isCraftedResult(i) && !isDroppable(i)))) return false; // a recipe result that no mob drops — plus not-yet-in-game crafted gear like mithril
    for (const s in mins) if (advStatOf(w, s) < mins[s]) return false;
    return true;
  }).sort((a, b) => {
    if (ratioMin != null) { const ra = weaponRatio(a.i.wiki) || 0, rb = weaponRatio(b.i.wiki) || 0; if (ra !== rb) return rb - ra; } // best ratio first when filtering by it
    if (dmgMin != null) { const da = a.i.wiki.dmg || 0, db = b.i.wiki.dmg || 0; if (da !== db) return db - da; } // then highest DMG when filtering by it
    return maxlvl != null ? (a.dropLvl - b.dropLvl) || a.i.name.localeCompare(b.i.name) : a.i.name.localeCompare(b.i.name);
  });
  const cols = Object.keys(mins);
  const showEff = !!eff, showLvl = maxlvl != null, showWpn = ratioMin != null || dmgMin != null || !!wpnType;
  const shown = results.slice(0, 200);
  box.innerHTML = '<p class="sub">' + results.length + ' match' + (results.length === 1 ? '' : 'es') + (results.length > 200 ? ' — showing 200' : '') +
      (showLvl ? ' · dropped by mobs ≤ L' + maxlvl + ' (whose level we know)' : '') +
      (dmgMin != null ? ' · DMG ≥ ' + dmgMin : '') +
      (ratioMin != null ? ' · DMG/Delay ratio ≥ ' + ratioStr(ratioMin) : '') +
      (crafted ? ' · crafted (tradeskill) items only' : '') + '</p>' +
    (shown.length ? '<div class="card"><table><thead><tr><th>Item</th><th>Slot</th><th>Class</th>' + (showEff ? '<th>Effect</th>' : '') + (showLvl ? '<th class="num">Drop lvl</th>' : '') + (showWpn ? '<th>Weapon</th><th class="num">DMG</th><th class="num">Ratio</th>' : '') + cols.map((c) => '<th class="num">' + c + '</th>').join('') + '</tr></thead><tbody>' +
      shown.map(({ i, dropLvl }) => { const w = i.wiki; const r = weaponRatio(w); return '<tr data-item="' + esc(i.name) + '"><td>' + itemLink(i.id, i.name) + (w.flags && w.flags.includes('MAGIC') ? ' <span class="tag good">MAGIC</span>' : '') + unreleasedTag(i.name) + '</td>' +
        '<td class="sample">' + esc(slotLabel(w) || '—') + '</td><td class="sample">' + esc(w.class || '—') + '</td>' +
        (showEff ? '<td class="sample">' + (w.effect ? esc(w.effect.name) + (w.effect.trigger ? ' <span class="tag good">' + esc(w.effect.trigger) + '</span>' : '') : '—') + '</td>' : '') +
        (showLvl ? '<td class="num">' + (dropLvl != null ? 'L' + dropLvl : '—') + '</td>' : '') +
        (showWpn ? '<td class="sample">' + (weaponType(w) || '—') + '</td><td class="num">' + (w.dmg != null ? w.dmg : '—') + '</td><td class="num">' + (r != null ? ratioStr(r) : '—') + '</td>' : '') +
        cols.map((c) => '<td class="num">' + advStatOf(w, c) + '</td>').join('') + '</tr>'; }).join('') +
      '</tbody></table></div>' : '');
  itemHoverInit();
}

// ---- Best in Slot (subjective, weighted by your stat priorities) ----
// Equipment slots and how many of each you can wear. Weapons are handled apart
// (2-hander vs main-hand + off-hand). Order = how they render, head → feet.
const BIS_SLOTS = [
  { key: 'HEAD', label: 'Head', n: 1 }, { key: 'FACE', label: 'Face', n: 1 }, { key: 'EAR', label: 'Ears', n: 2 },
  { key: 'NECK', label: 'Neck', n: 1 }, { key: 'SHOULDERS', label: 'Shoulders', n: 1 }, { key: 'BACK', label: 'Back', n: 1 },
  { key: 'CHEST', label: 'Chest', n: 1 }, { key: 'SHIRT', label: 'Shirt', n: 1 }, { key: 'WRIST', label: 'Wrists', n: 2 },
  { key: 'HANDS', label: 'Hands', n: 1 }, { key: 'FINGER', label: 'Rings', n: 2 }, { key: 'WAIST', label: 'Waist', n: 1 },
  { key: 'LEGS', label: 'Legs', n: 1 }, { key: 'FEET', label: 'Feet', n: 1 }, { key: 'RANGE', label: 'Range', n: 1 },
];
// Wiki slot text is messy (multi-slot, typos, stray HTML entities). Map tokens to
// canonical slots. TWO/HANDED marks a 2-hander (blocks the off-hand).
const SLOT_NORM = {
  HEAD: 'HEAD', FACE: 'FACE', EAR: 'EAR', EARRING: 'EAR', NECK: 'NECK', SHOULDER: 'SHOULDERS', SHOULDERS: 'SHOULDERS',
  BACK: 'BACK', CLOAK: 'BACK', CHEST: 'CHEST', CHES: 'CHEST', CEHST: 'CHEST', SHIRT: 'SHIRT', WRIST: 'WRIST', WRISTS: 'WRIST',
  HAND: 'HANDS', HANDS: 'HANDS', FINGER: 'FINGER', RING: 'FINGER', WAIST: 'WAIST', WAISTE: 'WAIST', BELT: 'WAIST',
  LEGS: 'LEGS', LEG: 'LEGS', FEET: 'FEET', BOOTS: 'FEET', PRIMARY: 'PRIMARY', SECONDARY: 'SECONDARY', RANGE: 'RANGE', AMMO: 'AMMO',
};
function itemSlots(str) {
  const s = String(str || '');
  const twoH = /two\s*hand|2\s*h(and)?\b/i.test(s);
  const toks = s.replace(/&[a-z]+;/gi, ' ').toUpperCase().split(/[^A-Z]+/).filter(Boolean);
  const slots = new Set();
  for (const t of toks) if (SLOT_NORM[t]) slots.add(SLOT_NORM[t]);
  return { slots, twoH };
}
// Priority stats offered (attributes, defenses, resists).
const BIS_STATS = ['STR', 'STA', 'AGI', 'DEX', 'INT', 'WIS', 'CHA', 'AC', 'HP', 'MANA', 'MR', 'FR', 'CR', 'PR', 'DR'];
const BIS_RESISTS = new Set(['MR', 'FR', 'CR', 'PR', 'DR', 'COR', 'ER', 'HR']);
function bisStatVal(w, s) {
  if (!w) return 0;
  if (s === 'AC') return w.ac || 0;
  if (s === 'HP') return w.hp || 0;
  if (s === 'MANA') return w.mana || 0;
  if (BIS_RESISTS.has(s)) return (w.resists && w.resists[s]) || 0;
  return (w.stats && w.stats[s]) || 0;
}
// The 18 real classes (the class field also carries OCR/parse junk — these are the
// tokens that appear on hundreds of items; everything else is noise).
const MNM_CLASSES = ['ARC', 'BRD', 'BST', 'CLR', 'DRU', 'ELE', 'ENC', 'FTR', 'INQ', 'MNK', 'NEC', 'PAL', 'RNG', 'ROG', 'SHD', 'SHM', 'SPB', 'WIZ'];
// Each class's [primary, secondary, tertiary] stats per the M&M wiki — auto-filled
// when you pick a class (you can still change them; not locked).
const CLASS_STATS = {
  ARC: ['DEX', 'STR', 'AGI'], BRD: ['CHA', 'DEX', 'STR'], BST: ['STR', 'AGI', 'WIS'],
  CLR: ['WIS', 'STR', 'STA'], DRU: ['WIS', 'CHA', 'AGI'], ELE: ['INT', 'STA'],
  ENC: ['INT', 'CHA'], FTR: ['STR', 'STA', 'AGI'], INQ: ['STA', 'INT', 'CHA'],
  MNK: ['AGI', 'DEX', 'STR'], NEC: ['INT', 'DEX'], PAL: ['STA', 'WIS', 'STR'],
  RNG: ['DEX', 'WIS', 'AGI'], ROG: ['DEX', 'AGI'], SHD: ['STR', 'INT', 'STA'],
  SHM: ['WIS', 'STA', 'DEX'], SPB: ['DEX', 'INT', 'STR'], WIZ: ['INT', 'STR', 'DEX'],
};
// Weighting presets for how much the 2nd/3rd priorities count vs the 1st (always 1).
// Default per-stat weights (balanced) auto-filled when a class is chosen; each is
// editable per priority row, so the old preset picker is gone.
const BIS_WEIGHT_PRESETS = { balanced: [1, 0.7, 0.5] };
// Classes that can dual-wield (equip a weapon in the off-hand). Everyone else can
// only put a shield / off-hand item there. Best guess from archetypes — tell me to
// adjust. Non-listed casters/priests/knights (WIZ/CLR/PAL/SHD/…) do NOT dual-wield.
const DUAL_WIELD = new Set(['FTR', 'RNG', 'ROG', 'MNK', 'BRD', 'BST', 'SPB', 'ARC']);
// Strict class check: an item is usable only if its class list names this class or
// is ALL. Items with NO class listed are treated as not-usable when a class is
// chosen (so e.g. plate with no class data can't land on a wizard).
function bisClassFits(w, cls) {
  if (!cls) return true;
  const c = (w.class || '').toUpperCase();
  if (!c) return false;
  if (c.includes('ALL')) return true;
  return new RegExp('\\b' + cls + '\\b').test(c);
}
// An item that can only be equipped once — M&M's UNIQUE flag, or the classic LORE
// "only one" flag. Such an item may fill at most one slot in a built set (so it
// can't sit on both wrists, or be dual-wielded in main + off hand).
function bisNoDup(w) {
  const f = (w && w.flags) || [];
  return f.includes('UNIQUE') || f.includes('LORE');
}
// Weapons can be ranked three ways (the "Weapon priority" picker): 'stats' = the
// same weighted stat score as armor; 'ratio' = damage-to-delay (a DPS proxy — for
// dual-wield the two hands' ratios sum, matching combined DPS); 'maxdmg' = raw max
// damage on the item. Candidates carry dmg/delay so the metric is cheap to read.
function bisWpnMetric(cand, method) {
  if (!cand) return 0;
  if (method === 'ratio') return cand.delay ? (cand.dmg || 0) / cand.delay : 0;
  if (method === 'maxdmg') return cand.dmg || 0;
  return cand.sc; // 'stats'
}
// Pick the best-scoring wearable items for every slot, given a class + ordered
// priorities. `depth` = how many candidates to keep per slot (1 = build one
// equippable set; >1 = a top-N browse list). `wpnMethod` ranks weapons (see
// bisWpnMetric). Returns { mode, groups, weapon }: `groups` is one entry per armor
// slot with a ranked `picks` array; `weapon` carries the best two-hander AND the
// best main-hand + off-hand so the caller can show a 2H-vs-dual-wield comparison.
// In set mode a non-unique item may repeat across a slot's copies (two rings, two
// kukris) but a UNIQUE/LORE item is used at most once across the whole set.
function computeBis(cls, priorities, weights, maxlvl, depth, wpnMethod) {
  depth = Math.max(1, depth || 1);
  wpnMethod = wpnMethod || 'stats';
  const score = (w) => priorities.reduce((s, p, idx) => s + (weights[idx] || 0) * bisStatVal(w, p), 0);
  const canDualWield = !cls || DUAL_WIELD.has(cls);
  const armor = {}; // slotKey -> [{ item, sc }]
  const wpn = { primary: [], secondary: [], twoH: [] };
  for (const i of DATA.items) {
    const w = i.wiki; if (!w || !w.slot || !bisClassFits(w, cls)) continue;
    // Drop-level filter: exclude items we KNOW drop only from mobs above the cap
    // (unknown-level items are kept — we can't rule them out yet).
    if (maxlvl != null) { const dl = itemMinDropperLevel(i); if (dl != null && dl > maxlvl) continue; }
    const parsed = itemSlots(w.slot);
    const slots = parsed.slots;
    // Two-handed can live in the slot text ("PRIMARY TWO HANDED") OR the separate
    // `handed` field ("Two Handed") — check both, or a 2H lands in the 1H pile.
    const twoH = parsed.twoH || /two\s*hand|2\s*h(?:and)?\b/i.test(w.handed || '');
    if (!slots.size) continue;
    const sc = score(w);
    const wc = { item: i, sc, dmg: w.dmg, delay: w.delay }; // weapon candidate: carries dmg/delay for ratio/maxdmg
    for (const s of slots) {
      if (s === 'PRIMARY') (twoH ? wpn.twoH : wpn.primary).push(wc);
      else if (s === 'SECONDARY') {
        if (twoH) continue;                                   // a 2-hander can't go in the off-hand
        if (canDualWield || w.dmg == null) wpn.secondary.push(wc); // non-dual-wielders: shields/off-hand only (no weapon)
      } else (armor[s] = armor[s] || []).push({ item: i, sc });
    }
  }
  const bySc = (a, b) => b.sc - a.sc;
  const byMetric = (a, b) => bisWpnMetric(b, wpnMethod) - bisWpnMetric(a, wpnMethod);

  if (depth > 1) {
    // Browse: the top `depth` candidates per slot (each pile already holds one entry
    // per item, so a plain sort + slice is already distinct).
    const groups = BIS_SLOTS.map((def) => ({ label: def.label, n: def.n, picks: (armor[def.key] || []).slice().sort(bySc).slice(0, depth) }));
    const wsort = (a) => a.slice().sort(byMetric).slice(0, depth);
    const weapon = { canDualWield, method: wpnMethod, twoH: wsort(wpn.twoH), primary: wsort(wpn.primary), secondary: wsort(wpn.secondary) };
    weapon.twoHMetric = bisWpnMetric(weapon.twoH[0], wpnMethod);
    weapon.dualMetric = bisWpnMetric(weapon.primary[0], wpnMethod) + bisWpnMetric(weapon.secondary[0], wpnMethod);
    weapon.recommend = (weapon.twoHMetric === 0 && weapon.dualMetric === 0) ? null : (weapon.twoHMetric >= weapon.dualMetric ? '2h' : 'dual');
    return { mode: 'browse', groups, weapon };
  }

  // Best set (depth === 1): fill each slot allowing a non-unique item to repeat
  // across its copies, but a UNIQUE/LORE item only once across the whole set.
  const usedUnique = new Set();
  const pickAllowed = (list, used) => {
    for (const cand of list) { if (bisNoDup(cand.item.wiki) && used.has(cand.item.name)) continue; return cand; }
    return null;
  };
  const groups = [];
  for (const def of BIS_SLOTS) {
    const list = (armor[def.key] || []).slice().sort(bySc);
    const picks = [];
    for (let c = 0; c < def.n; c++) {
      const chosen = pickAllowed(list, usedUnique);
      if (chosen && bisNoDup(chosen.item.wiki)) usedUnique.add(chosen.item.name);
      picks.push(chosen || null);
    }
    groups.push({ label: def.label, n: def.n, picks });
  }
  // Weapons: the 2-hander and the main + off-hand pair are alternatives (only one is
  // worn), so evaluate each against the armor uniques independently (dual on a copy
  // of the set). A unique main-hand can't also be the off-hand; a non-unique one can.
  const best2H = pickAllowed(wpn.twoH.slice().sort(byMetric), usedUnique);
  const dualUsed = new Set(usedUnique);
  const bestMain = pickAllowed(wpn.primary.slice().sort(byMetric), dualUsed);
  if (bestMain && bisNoDup(bestMain.item.wiki)) dualUsed.add(bestMain.item.name);
  const bestOff = pickAllowed(wpn.secondary.slice().sort(byMetric), dualUsed);
  const weapon = { canDualWield, method: wpnMethod, twoH: best2H ? [best2H] : [], primary: bestMain ? [bestMain] : [], secondary: bestOff ? [bestOff] : [] };
  weapon.twoHMetric = bisWpnMetric(best2H, wpnMethod);
  weapon.dualMetric = bisWpnMetric(bestMain, wpnMethod) + bisWpnMetric(bestOff, wpnMethod);
  weapon.recommend = (weapon.twoHMetric === 0 && weapon.dualMetric === 0) ? null : (weapon.twoHMetric >= weapon.dualMetric ? '2h' : 'dual');
  return { mode: 'set', groups, weapon };
}
// Drop-level tag shown on each BiS row when a Max Mob Level is set. Colour tracks
// how the item's lowest known dropper level sits against the cap: green = well
// within, amber = right near the cap, muted "L?" = dropper level unknown (kept in
// the set but unconfirmed). All shown known items are already ≤ the cap.
function bisDropTag(item, maxlvl) {
  const dl = itemMinDropperLevel(item);
  if (dl == null) return ' <span class="tag" title="Dropper level unknown — kept in the set but not confirmed at or below your Max Mob Level (' + maxlvl + ')">L?</span>';
  const near = dl > maxlvl - 5;
  return ' <span class="tag ' + (near ? 'warn' : 'good') + '" title="Lowest known dropper is level ' + dl + ' — ' + (near ? 'near' : 'well within') + ' your Max Mob Level (' + maxlvl + ')">≤' + maxlvl + ' · L' + dl + '</span>';
}
function paintBis() {
  const cls = ($('bis-class').value || '').toUpperCase();
  // Each priority row carries its own editable weight; skip rows with no stat so
  // priorities and weights stay index-aligned for computeBis.
  const priorities = [], weights = [];
  for (const n of [1, 2, 3]) {
    const stat = $('bis-p' + n).value; if (!stat) continue;
    const wv = $('bis-w' + n).value;
    priorities.push(stat); weights.push(wv !== '' ? +wv : 0);
  }
  const maxlvlRaw = $('bis-maxlvl').value;
  const maxlvl = maxlvlRaw !== '' ? +maxlvlRaw : null;
  const depth = Math.max(1, +(($('bis-depth') || {}).value) || 1);
  const wpnMethod = (($('bis-wpn-method') || {}).value) || 'stats';
  const box = $('bis-results');
  if (!priorities.length) { box.innerHTML = '<p class="sub">Choose at least one stat priority to build a set.</p>'; return; }
  const { groups, weapon } = computeBis(cls, priorities, weights, maxlvl, depth, wpnMethod);

  // One table row; `item` may be null (empty slot). `badge` trails the slot label;
  // `info` trails the item cell (used for the weapon damage/delay/ratio tag).
  const row = (slotLabel, item, sc, badge, info) =>
    '<tr' + (item ? ' data-item="' + esc(item.name) + '"' : ' class="noprice"') + '>' +
    '<td class="sample">' + esc(slotLabel) + (badge || '') + '</td>' +
    '<td>' + (item ? itemLink(item.id, item.name) +
        (item.wiki.flags && item.wiki.flags.includes('MAGIC') ? ' <span class="tag good">MAGIC</span>' : '') +
        (bisNoDup(item.wiki) ? ' <span class="tag" title="Only one can be equipped">UNIQUE</span>' : '') +
        unreleasedTag(item.name) +
        (info || '') +
        (maxlvl != null ? bisDropTag(item, maxlvl) : '') : '<span class="muted">— none —</span>') + '</td>' +
    priorities.map((p) => '<td class="num">' + (item ? (bisStatVal(item.wiki, p) || '') : '') + '</td>').join('') +
    '<td class="num">' + (item ? Math.round(sc * 10) / 10 : '') + '</td></tr>';
  // Weapon damage tag: dmg · delay · ratio, so the damage numbers are visible whatever
  // the ranking method is.
  const wpnTag = (cand) => {
    if (!cand) return '';
    const w = cand.item.wiki, bits = [];
    if (w.dmg != null) bits.push(w.dmg + ' dmg');
    if (w.delay != null) bits.push(w.delay + ' dly');
    if (w.dmg != null && w.delay) bits.push('r' + (w.dmg / w.delay).toFixed(2));
    return bits.length ? ' <span class="tag" title="Damage · delay · damage-to-delay ratio">' + bits.join(' · ') + '</span>' : '';
  };
  const head = '<tr><th>Slot</th><th>Item</th>' + priorities.map((p) => '<th class="num">' + p + '</th>').join('') + '<th class="num">Score</th></tr>';
  const bestBadge = ' <span class="tag good" title="Higher combined weapon score than the alternative setup">✓ best</span>';
  const mLabel = wpnMethod === 'ratio' ? 'ratio' : wpnMethod === 'maxdmg' ? 'max dmg' : 'stats';
  const mFmt = (v) => wpnMethod === 'ratio' ? v.toFixed(2) : wpnMethod === 'maxdmg' ? Math.round(v) : Math.round(v * 10) / 10;
  const weaponCmp = ' · weapon by ' + mLabel + ': 2H ' + mFmt(weapon.twoHMetric) + ' vs 1H ' + mFmt(weapon.dualMetric);
  const weightNote = ' · weights: ' + priorities.map((p, idx) => esc(p) + ' ×' + weights[idx]).join(', ') +
    (maxlvl != null ? ' · excluding items known to drop above L' + maxlvl : '');

  let rowsHtml = '', subHtml = '', noteHtml = '';
  if (depth === 1) {
    // ---- Best set: one equippable set, with a total. ----
    const setPicks = []; // only the items that count toward the total (recommended weapon)
    for (const g of groups) {
      for (let i = 0; i < g.n; i++) {
        const pick = g.picks[i];
        rowsHtml += row(g.label + (g.n > 1 ? ' ' + (i + 1) : ''), pick ? pick.item : null, pick ? pick.sc : 0);
        if (pick) setPicks.push(pick);
      }
    }
    // Weapons: always show BOTH the 2H option and the 1H (main + off) option, and
    // badge whichever combined score is higher — only the winner feeds the total.
    const rec2h = weapon.recommend === '2h', recDual = weapon.recommend === 'dual';
    const w2 = weapon.twoH[0], wp = weapon.primary[0], ws = weapon.secondary[0];
    rowsHtml += row('Primary (2H)', w2 ? w2.item : null, w2 ? w2.sc : 0, rec2h ? bestBadge : '', wpnTag(w2));
    rowsHtml += row('Primary (1H)', wp ? wp.item : null, wp ? wp.sc : 0, recDual ? bestBadge : '', wpnTag(wp));
    rowsHtml += row(weapon.canDualWield ? 'Off-hand (1H)' : 'Off-hand', ws ? ws.item : null, ws ? ws.sc : 0, '', wpnTag(ws));
    if (rec2h) { if (w2) setPicks.push(w2); } else { if (wp) setPicks.push(wp); if (ws) setPicks.push(ws); }

    const totalScore = setPicks.reduce((s, r) => s + r.sc, 0);
    const totalStat = {}; priorities.forEach((p) => { totalStat[p] = setPicks.reduce((s, r) => s + bisStatVal(r.item.wiki, p), 0); });
    rowsHtml += '<tr class="bis-total"><td></td><td><b>Set total</b></td>' +
      priorities.map((p) => '<td class="num"><b>' + (totalStat[p] || 0) + '</b></td>').join('') +
      '<td class="num"><b>' + Math.round(totalScore * 10) / 10 + '</b></td></tr>';
    subHtml = setPicks.length + ' slots filled' + (cls ? ' for <b>' + esc(cls) + '</b>' : '') + weightNote + weaponCmp;
    noteHtml = 'Highest-scoring <b>mix</b> of your chosen stats per slot — an item wins if its weighted total beats the rest, so a high 2nd-priority item can outrank a slightly better 1st. A <span class="tag">UNIQUE</span> item fills only one slot (never both wrists / hands); non-unique items may repeat. The weapon row marked <b>✓ best</b> feeds the set total; the other is shown so you can weigh a two-hander against dual-wielding. The <b>Score</b> column is always the stat score, even when weapons are ranked by ratio or max damage. Hover any item for its full stats.';
  } else {
    // ---- Top-N browse: the top `depth` candidates per slot (not one equippable set). ----
    const block = (label, picks, infoFn) => {
      let h = '';
      for (let i = 0; i < depth; i++) { const p = picks[i]; h += row(label + ' #' + (i + 1), p ? p.item : null, p ? p.sc : 0, '', infoFn && p ? infoFn(p) : ''); }
      return h;
    };
    for (const g of groups) rowsHtml += block(g.label, g.picks);
    rowsHtml += block('Two-hand', weapon.twoH, wpnTag);
    rowsHtml += block('Main-hand', weapon.primary, wpnTag);
    rowsHtml += block(weapon.canDualWield ? 'Off-hand' : 'Off-hand / shield', weapon.secondary, wpnTag);
    subHtml = 'Top ' + depth + ' per slot' + (cls ? ' for <b>' + esc(cls) + '</b>' : '') + weightNote + ' · weapons ranked by ' + mLabel;
    noteHtml = 'The top ' + depth + ' items for each slot — armor by your weighted stat mix, weapons by <b>' + mLabel + '</b>. A browse view, not one equippable set (rings and ears list their own top ' + depth + ', and weapons list two-hand, main-hand and off-hand options separately). Hover any item for its full stats.';
  }
  box.innerHTML = '<p class="sub">' + subHtml + '</p>' +
    '<div class="card"><table>' + head + '<tbody>' + rowsHtml + '</tbody></table></div>' +
    '<p class="note">' + noteHtml + '</p>';
  itemHoverInit();
}

// Raid Planner (mnm-raid/): its own script + stylesheet, fetched only when a #/raid route
// opens, so the ~1.5k-line editor never weighs on the rest of the site.
let raidLoading = null;
function openRaid(h) {
  if (window.MnmRaid) return window.MnmRaid.route(h);
  $('content').innerHTML = '<p class="loading">Loading raid planner…</p>';
  raidLoading = raidLoading || new Promise((res, rej) => {
    const v = '?v=' + Date.now(); // same cache-bust as styles.css: Pages caches hard
    const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'mnm-raid/mnm-raid.css' + v; document.head.appendChild(l);
    const s = document.createElement('script'); s.src = 'mnm-raid/mnm-raid.js' + v; s.onload = res; s.onerror = rej; document.head.appendChild(s);
  });
  raidLoading.then(() => {
    if (decodeURIComponent(location.hash.replace(/^#\/?/, '')) === h) window.MnmRaid.route(h); // still on this route?
  }, () => { raidLoading = null; $('content').innerHTML = '<p class="loading">Couldn’t load the raid planner.</p>'; });
}

function route() {
  const q = $('search').value.trim();
  // The auctions page shows two side-by-side markets — give it a wider content
  // column so PvP/PvE don't get squeezed (they stack on narrow screens via CSS).
  const hashPath = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  document.body.classList.toggle('page-wide', !q && (hashPath === 'auctions' || hashPath.startsWith('auctions/') || hashPath.startsWith('auctions?') || hashPath === 'market' || hashPath.startsWith('market/')));
  document.body.classList.toggle('page-raid', !q && (hashPath === 'raid' || hashPath.startsWith('raid/')));
  if (q) return renderSearch(q);
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  if (h === 'items' || h === 'mobs' || h === 'gathering') return renderBrowse(h);
  if (h === 'tradeskills') return renderTradeskills();
  if (h === 'vendors') return renderVendors();
  if (h === 'bestiary') return renderBestiary();
  if (h === 'maps') return renderMapsList();
  // Auction House: a browsable list of the day's published listings (the feed is
  // published every 6 hours, not live — the page says so). Prices also sit on item pages.
  // #/auctions is the Trem Market landing page; #/auctions/all the full feed; and
  // #/auctions/<item> the feed filtered to one item (linked from item pages).
  if (h === 'auctions' || h.startsWith('auctions?')) return renderTremMarket(); // ?item=…&side=… = a search
  if (h.startsWith('auctions/')) return renderAuctions(h.slice(9)); // "all" (optionally ?side=…) = no item filter
  if (h === 'atlas') return renderAtlasWorld();
  if (h === 'advanced' || h === 'bis') return renderAdvanced();
  if (h === 'moderate') return renderModerate();
  if (h === 'raid' || h.startsWith('raid/')) return openRaid(h);
  if (h === 'quests') return renderQuests();
  if (h.startsWith('quests/')) return renderQuestList(h.slice(7));
  if (h.startsWith('vendor/')) return renderVendor(h.slice(7));
  if (h.startsWith('map/')) return renderMapView(h.slice(4));
  if (h === 'market') return renderMarket('');
  if (h.startsWith('market/')) return renderMarket(h.slice(7));
  if (h.startsWith('item/')) return renderItem(h.slice(5));
  if (h.startsWith('mob/')) return renderMob(h.slice(4));
  if (h.startsWith('zone/')) return renderZone(h.slice(5));
  if (h.startsWith('node/')) return renderNode(h.slice(5));
  if (h.startsWith('tradeskill/')) return renderTradeskill(h.slice(11));
  renderHome();
}

// ---- Init ----

async function loadWikiStats() {
  // Optional — merged in if present; never fatal if missing
  try {
    const w = await (await fetch('./wiki.json')).json();
    if (w && w.items) {
      DATA.items.forEach((i) => { if (w.items[i.name]) i.wiki = w.items[i.name]; });
      // Add wiki-only items (e.g. gems you've never looted) so they get pages too
      const have = new Set(DATA.items.map((i) => i.name));
      for (const [name, wd] of Object.entries(w.items)) {
        if (!have.has(name)) {
          DATA.items.push({ id: wd.linkId || slugify(name), name, droppedBy: [], prices: [], harvested: 0, zones: [], wiki: wd });
        }
      }
    }
    if (w && w.mobs) Object.keys(DATA.mobs).forEach((m) => { if (w.mobs[m]) DATA.mobs[m].wiki = w.mobs[m]; });
    if (w && w.nodes) NODES = w.nodes;
    if (w && w.recipes) {
      RECIPES = w.recipes;
      RECIPES.forEach((r) => { const k = r.result.item.toLowerCase(); (recipesByResult[k] = recipesByResult[k] || []).push(r); });
    }
  } catch {}
  // Merge in manually-confirmed recipes (recipe-overrides.json) for items the wiki gets
  // wrong, leaves empty, or has no page for — read off the in-game anvil. An override
  // replaces any wiki recipe for the same result, so our data wins and survives a re-scrape.
  try {
    const ov = await (await fetch('./recipe-overrides.json')).json();
    const overrides = (ov && ov.recipes) || [];
    const overridden = new Set(overrides.map((r) => r.result.item.toLowerCase()));
    RECIPES = RECIPES.filter((r) => !overridden.has(r.result.item.toLowerCase())).concat(overrides);
    recipesByResult = {};
    RECIPES.forEach((r) => { const k = r.result.item.toLowerCase(); (recipesByResult[k] = recipesByResult[k] || []).push(r); });
  } catch {}
  // Fill in recipe trivials we've reverse-engineered from in-game crafting colours
  // where the wiki has none — our own observations beat the wiki's "?".
  try {
    RECIPE_OBS = await (await fetch('./recipe-observations.json')).json();
    applyTrivialEstimates(RECIPES, RECIPE_OBS);
  } catch {}
  // Fill in mob levels estimated from in-game /con colour where the wiki has none.
  try {
    const ml = await (await fetch('./mob-levels.json')).json();
    applyMobLevels(DATA.mobs, ml);
  } catch {}
  // Wiki levels for every item dropper — powers the "max mob level" drop filter
  // (Advanced Search + Best-in-Slot). Far more mobs than the ledger alone knows.
  try { DROP_LEVELS = (await (await fetch('./mob-levels-wiki.json')).json()) || {}; _mobLevels = null; } catch {}
  try {
    const v = await (await fetch('./vendors.json')).json();
    VENDORS = (v && v.vendors) || [];
    vendorsSelling = {};
    VENDORS.forEach((vn) => (vn.sells || []).forEach((n) => { (vendorsSelling[n] = vendorsSelling[n] || []).push(vn); }));
  } catch {}
  // Vendor prices checked in game, for things the wiki has no price for (molds, settings…).
  // They win over the wiki's price and feed crafting costs.
  try {
    const vp = await (await fetch('./vendor-prices.json')).json();
    VENDOR_PRICES = {};
    for (const [n, c] of Object.entries((vp && vp.prices) || {})) if (c > 0) VENDOR_PRICES[n.toLowerCase()] = c;
  } catch {}
  // Live player prices come from the LiveMNM auction feed (auctions.json). The old
  // manual trade log (trades.json) is beta-era data and is no longer loaded — it would
  // leak pre-Early-Access prices into crafting economics. Priced listings go into
  // TRADES so item pages, crafting economics and movers reflect the live market.
  TRADES = {};
  try { BETA = ((await (await fetch('./auctions-beta.json')).json()) || {}).items || {}; } catch {}
  try {
    AUCTIONS = AUCTIONS || await (await fetch('./auctions.json?v=' + aucCacheV())).json();
    for (const l of (AUCTIONS && AUCTIONS.listings) || []) {
      if (l.price == null) continue; // only priced listings inform value
      const k = String(l.item).toLowerCase();
      // Use the per-unit price so a "x4 for 48s" listing values the item at 12s, not 48s
      // (and a 2s stack of ore at 10c each).
      (TRADES[k] = TRADES[k] || []).push({ item: l.item, price: listingUnit(l), side: l.intent === 'buy' ? 'buy' : 'sell', date: l.seen, server: l.server });
    }
  } catch {}
  try {
    MAPS = await (await fetch('./maps.json')).json();
  } catch {}
  try {
    const qj = await (await fetch('./quests.json')).json();
    QUESTS = (qj && qj.quests) || [];
  } catch {}
  try {
    SPELLS = (await (await fetch('./spells.json')).json()).spells || {};
  } catch {}
}
// Spell/ability details (from the wiki) an item's proc/effect refers to, by name.
let SPELLS = {};
const spellFor = (effect) => (effect && effect.name && SPELLS[effect.name.toLowerCase()]) || null;
// A one-line "what it does" for an item's effect, from the matched wiki spell page.
function effectDescHTML(effect) {
  const sp = spellFor(effect);
  if (!sp || !sp.description) return '';
  const bits = [sp.mana && sp.mana !== '0' ? 'Mana ' + esc(sp.mana) : '', sp.castTime ? 'Cast ' + esc(sp.castTime) : '', sp.range ? esc(sp.range) : '', sp.duration && !/instant/i.test(sp.duration) ? esc(sp.duration) : ''].filter(Boolean);
  return '<div class="eff-desc"><em>' + esc(sp.description) + '</em>' + (bits.length ? ' <span class="muted">(' + bits.join(' · ') + ')</span>' : '') + '</div>';
}

fetch('./data.json')
  .then((r) => r.json())
  .then(async (d) => {
    DATA = d;
    // Drop the "party_split" pseudo-mob — a party coin-split mis-logged as a kill,
    // not a real mob (also fixed at the source in tracker/ledger-parser.js). Guards
    // older data.json and any friend-contributed data that still carries it.
    if (DATA.mobs) Object.keys(DATA.mobs).forEach((k) => { if (/^party[_ ]?split$/i.test(k)) delete DATA.mobs[k]; });
    // Early Access set (optional — absent or empty until logs are published). Anything
    // seen only in Early Access gets an empty beta record so its page and links resolve;
    // the era blocks on each page then show where the numbers came from.
    try { EA = (await (await fetch('./data-ea.json')).json()) || EA; } catch {}
    EA.items = EA.items || []; EA.mobs = EA.mobs || {};
    EA_ITEMS = {}; EA.items.forEach((i) => { EA_ITEMS[i.name] = i; });
    const betaNames = new Set(DATA.items.map((i) => i.name));
    EA.items.forEach((i) => { if (!betaNames.has(i.name)) DATA.items.push({ id: i.id, gameId: i.gameId, name: i.name, droppedBy: [], prices: i.prices || [], harvested: 0, zones: i.zones || [] }); });
    Object.entries(EA.mobs).forEach(([k, v]) => { if (!DATA.mobs[k] && !/^party[_ ]?split$/i.test(k)) DATA.mobs[k] = { kills: 0, drops: {}, zones: Object.assign({}, v.zones), coin: 0, corpses: 0 }; });
    await loadWikiStats();
    DATA.items.forEach((i) => { nameToId[i.name] = i.id; itemByName[i.name] = i; });
    HARVEST_NODES = DATA.harvestNodes || [];
    resNodes = {};
    HARVEST_NODES.forEach((node) => node.yields.forEach((y) => {
      (resNodes[y.res] = resNodes[y.res] || []).push({ node: node.name, pulls: node.pulls, count: y.count, rate: y.rate });
    }));
    NODE_RICH = new Set();
    nodeDrops = {};
    DATA.items.forEach((i) => ((i.wiki && i.wiki.from) || []).forEach((f) => {
      const m = /^Rich\s+(.+)/i.exec(f); if (m) NODE_RICH.add(m[1]);
      if (NODES[f] || isNodeName(f)) { const k = collapseNode(f); (nodeDrops[k] = nodeDrops[k] || new Set()).add(i.name); }
    }));
    // Which wiki node(s) each harvest cluster represents — by its BULK anchors only
    // (rate ≥ 40%), so a rare gem shared between veins doesn't mis-map the cluster.
    harvestWikiNodes = {};
    HARVEST_NODES.forEach((node) => {
      const set = new Set();
      node.yields.filter((y) => y.rate >= 0.4).forEach((y) => {
        const it = itemByName[y.res];
        ((it && it.wiki && it.wiki.from) || []).forEach((f) => { if (NODES[f] || isNodeName(f)) set.add(collapseNode(f)); });
      });
      harvestWikiNodes[node.name] = set;
    });
    const when = d.generatedAt ? new Date(d.generatedAt).toLocaleDateString() : '';
    $('data-meta').textContent = 'Drop data: ' + (EA.events || 0).toLocaleString() + ' Early Access events' +
      (EA.generatedAt ? ' (updated ' + new Date(EA.generatedAt).toLocaleDateString() + ')' : '') +
      ' · ' + (d.events || 0).toLocaleString() + ' beta events (frozen ' + when + ') · ' + DATA.items.length + ' items';
    // Players sharing from MnM Map: counted, and named only if they opted in to credit.
    if (EA.contributorCount) {
      const named = (EA.contributors || []).map((c) => c.character).filter(Boolean);
      $('data-meta').textContent += ' · Early Access data shared by ' + EA.contributorCount + ' player' + (EA.contributorCount === 1 ? '' : 's') +
        (named.length ? ', thanks to ' + named.slice(0, 12).join(', ') + (named.length > 12 ? ' and ' + (named.length - 12) + ' more' : '') : '');
    }
    window.addEventListener('hashchange', () => {
      // Clicking a result navigates (changes the hash) — clear the search so the
      // page shows instead of the search results staying stuck over it.
      $('search').value = '';
      $('search').blur();
      route();
    });
    $('search').addEventListener('input', () => {
      // typing searches; clearing returns to the current hash view
      route();
    });
    route();
    refreshMe(); // confirm admin/trusted powers from the API (after the first render)
  })
  .catch((e) => {
    $('content').innerHTML = '<h1>Could not load data</h1><p class="muted">' + esc(e.message) + '</p>';
  });

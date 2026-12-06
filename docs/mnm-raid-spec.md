# mnm-raid — spec (draft v0.2)

A tool on **mnm-db.com** for drawing boss strategies for *Monsters & Memories*: pick an
encounter, build the raid's groups (roles and/or specific classes), write the strategy,
and draw top-down positioning as a sequence of **steps** whose tokens animate between
positions. **v1 target: raidplan.io**: step-based plans, arena backgrounds, class tokens.
MnM fights are slower than WoW's, so steps plus simple movement are enough.
raidstrats.gg (animation libraries, timelines) is out of scope for the foreseeable future.
xivplan (open source, inspired by raidplan) is a useful UI reference; check its license before reusing any code.

> Hand this file to Claude Code **one phase at a time** ("Implement Phase 1 of
> docs/mnm-raid-spec.md"). Each phase ends in a working, testable state. Do not
> start a phase until the previous one's acceptance criteria pass.

---

## 1. Goals and non-goals

**Goals**
- A raid leader can build a plan for one encounter in under 10 minutes.
- Works for anything from one 6-player group to an uncapped world-boss raid.
- Plans can be shared to Discord as a link, and stay private unless their owner makes them public.
- Phones can view and play back any plan they have access to.

**Non-goals (for now)**
- WoW or any other game. WoW tools are only a source of ideas; use **no** Blizzard assets.
- Editing on phones (view only).
- Live collaboration where several people edit at once (Phase 5 at the earliest).
- Fight timelines driven by combat logs.

## 2. Where it lives (follow CLAUDE.md conventions)

- Route `#/raid` (list), `#/raid/new`, `#/raid/<id>` (view), `#/raid/<id>/edit`.
- The editor is **not** added to `mnmdb/app.js` (already ~4,900 lines). It lives in
  `mnmdb/mnm-raid/mnm-raid.js` + `mnmdb/mnm-raid/mnm-raid.css`, loaded only when a
  plan route is opened. `app.js` gets the route hooks and a nav link.
- Plain vanilla JS and **SVG** rendering. No framework, no build step, no runtime dependencies.
  SVG chosen over canvas because: free hit-testing/drag, crisp at any zoom on
  phones, and it serialises straight to PNG for export.
- Backend (Phase 2+): new routes and D1 tables in the existing Worker (`api/`), reusing
  its Discord login and admin/moderation.

## 3. Data

### 3.1 Classes and roles — `mnmdb/mnm-raid/classes.json` (hand-authored)

```json
{ "roles": [
    { "id": "tank",    "label": "Tank",       "shape": "shield",  "color": "#3b82f6" },
    { "id": "healer",  "label": "Healer",     "shape": "cross",   "color": "#22c55e" },
    { "id": "support", "label": "Support/CC", "shape": "star",    "color": "#a855f7" },
    { "id": "dps",     "label": "DPS",        "shape": "sword",   "color": "#ef4444" } ],
  "classes": [
    { "id": "inquisitor", "label": "Inquisitor", "roles": ["tank"], "icon": "icons/inquisitor.svg", "color": "#..." } ] }
```

Classes and their default roles (confirmed by the owner). `roles` is an array so a class can
later take more than one role:

| Role | Classes |
|------|---------|
| Tank | Fighter, Inquisitor, Paladin, Shadow Knight |
| Healer | Cleric, Druid, Shaman |
| Support/CC | Bard, Enchanter |
| DPS | Archer, Beastmaster, Elementalist, Monk, Necromancer, Ranger, Rogue, Spellblade, Wizard |

Icons: simple original SVG glyphs drawn for this tool. Do not use the game's official icons
unless the developers give permission.

### 3.2 Encounters — `mnmdb/mnm-raid/encounters.json` (hand-authored)

This is an **explicit exception** to the "data files are generated" rule. Add a note to
CLAUDE.md saying so. Encounters are entered by hand as they are released.

```json
{ "id": "example-boss",
  "name": "Example Boss",
  "zone": "Infested Crypt",          // matches mnmdb zone names → link to zone page
  "type": "group" | "raid" | "world",
  "groups": { "min": 1, "recommended": 2, "max": null },   // null = uncapped
  "requires": [ { "class": "inquisitor", "count": 1, "why": "Picks up the add" } ],
  "abilities": [ { "id": "fear", "name": "Fear", "desc": "...", "cooldown": "~45s" } ],
  "arenas": [ { "id": "main", "label": "Main room", "image": "maps/infested_crypt.avif",
                "crop": [x, y, w, h] } ],
  "notes": "..." }
```

**Custom encounters:** a plan can define its own encounter inline (same shape). That way
a raid leader can plan a fight before it's added to `encounters.json`.

### 3.3 Arena backgrounds

In priority order:
1. **Our own maps** in `mnmdb/maps/*.avif` (21 zones), optionally cropped to the room.
2. **MnM Atlas** artwork. ⚠ The site currently shows the Atlas only through its
   `<iframe>` embed. You can't draw on an iframe, so mnm-raid needs the image files.
   Getting them is technically easy. The blocker is permission: it's the Atlas's artwork,
   and it would be republished on a public site. **Use Atlas art only once its maintainer
   agrees,** in whatever form they offer (files, a stable image URL, or a crop of their
   export). Until then, link to the Atlas from the encounter.
3. **Uploaded image** (Phase 2: stored in R2, max 2 MB, re-encoded to webp/avif).
4. **Shape arena**: plain circle/rectangle/custom polygon drawn in the tool.

### 3.4 Plan document (the saved format)

The plan stores a **snapshot** of the encounter and the classes it uses, so later edits to
`encounters.json` never break old plans.

```json
{ "v": 1,
  "id": "k3J9xQ",                       // server id (Phase 2); local plans use "local-<uuid>"
  "title": "Example Boss — 2-group kite strat",
  "encounter": { ...snapshot... },
  "arena": { "kind": "image"|"shape", "src": "...", "crop": [...], "w": 1000, "h": 1000 },
  "overview": "markdown — the whole strategy write-up",
  "roster": {
    "groups": [ { "id": "g1", "name": "Group 1", "color": "#...",
                  "slots": [ { "id": "p1", "role": "tank", "class": "inquisitor"|null, "name": "Zak"|null } ] } ] },
  "objects": [            // everything placeable; positions live in steps, not here
    { "id": "p1", "kind": "player" },                 // refers to roster slot
    { "id": "boss", "kind": "boss", "label": "Example Boss" },
    { "id": "a1", "kind": "add", "label": "Shade" },
    { "id": "z1", "kind": "zone", "shape": "circle"|"cone"|"line"|"rect", "color": "#f00", "label": "Fear AoE" },
    { "id": "t1", "kind": "text", "text": "Camp here" },
    { "id": "m1", "kind": "marker", "icon": "skull"|"star"|"x"|"1".."8" },
    { "id": "r1", "kind": "arrow" } ],
  "steps": [
    { "id": "s1", "title": "Pull",
      "trigger": { "type": "start"|"time"|"hp"|"ability"|"manual", "value": "1:30"|"50"|"fear"|null },
      "notes": "markdown — what this step means",
      "duration": 1.5,                                  // seconds to animate INTO this step
      "state": { "p1": { "x": 420, "y": 610 },          // object present in this step
                 "z1": { "x": 500, "y": 500, "r": 120, "rot": 0 },
                 "r1": { "points": [[x,y],[x,y]] } } } ] }
```

Coordinates are in **arena units (0–1000 on the longer side)**, so they don't depend on image size.
An object missing from a step's `state` is not shown in that step.

## 4. Features

### 4.1 Encounter and roster setup
- Pick an encounter from `encounters.json` (search by name or zone), or create a custom one.
- Group count defaults to `groups.recommended`. A warning appears below `min` (or above `max`).
- Each slot can be **role only** ("any tank"), **class** ("Inquisitor"), or class plus a player name.
- **Requirement check:** list every `requires` rule with ✓/✗ ("Needs 1 Inquisitor — missing").
- Quick-fill presets: "standard group" (1 tank, 1 healer, 4 dps-ish). Presets live in classes.json.
- **Group labels:** groups can be renamed ("Healer group", "DPS 1", "Kite team") and colored.
- **Large raids:** a group can be shown as **one group token** (a circle with the group's
  short label) instead of 6 player tokens. You can switch per group and per step. This keeps world-boss
  plans readable.

### 4.2 Canvas editor (desktop)
- Toolbar: select, player/group token, boss, add, zone (circle/cone/line/rect), arrow,
  text, marker. Unplaced roster slots sit in a side tray; drag them onto the arena.
- Select one or many (shift-click, drag-box, or "select group N") → drag moves them all.
- Zones: resize handles, rotation for cones and lines, color, opacity, label.
- Pan/zoom (wheel, pinch), snap-to-grid toggle, undo/redo (≥50 levels), keyboard
  delete/duplicate/arrow-nudge.
- Token look: role shape + class icon, colored ring for the group, small name label.

### 4.3 Steps and animation
- A step strip along the bottom: add, duplicate (the default way to make the next step), reorder, delete.
- Each step has a **title**, **trigger** chip (`1:30` / `Boss 50%` / `after Fear` /
  `on call`), **notes**, and **duration**.
- Playback: play/pause, previous/next, scrub, speed 0.5×–2×, loop.
- Between steps every object present in both steps moves along a straight line
  (ease-in-out). Objects that appear or disappear fade in or out. Zones also animate
  radius and rotation.
- **Ability triggers:** a step whose trigger is an encounter ability shows that ability's name
  and description in a banner during playback ("Fear — everyone run to the north wall").
- Later (not Phase 1): paths for each token with waypoints (curved kite routes).

### 4.4 Strategy text — both kinds
- **Overview** (one per plan): the full write-up. Setup, assignments, loot or consumable
  notes. Markdown.
- **Step notes** (one per step): short, shown beside the arena while that step is
  selected or playing. They answer "what's happening right now".
- **Overlay captions:** during playback, the current step's notes appear as a caption box
  on the arena (draggable, can be collapsed, and shown in PNG/video exports). This is the visual
  step-by-step walkthrough.
- **Linking the overview to steps:** a step can show a section of the overview instead of
  its own notes. Pick a heading from the overview; that section becomes the step's
  caption. The text is written once and appears in both places.
- **Auto walkthrough:** the overview viewer has a "Step by step" section, generated from
  the steps in order (title, trigger, notes, small thumbnail).
- Markdown subset only (headings, bold, lists, links). Sanitise on render.

### 4.5 Viewer (all devices, the only mode on phones)
- Arena + step strip + playback + the current step's notes; the overview is in a collapsible panel.
- Phone layout: arena full-width on top, notes below, big playback buttons.
- Highlight mode: tap a group or a class to dim everyone else ("where do *I* stand").

## 5. Saving, sharing, privacy

| Who | Can do |
|-----|--------|
| Anyone, no login | Create and edit plans **saved in their browser** (localStorage). Export/import `.mnmraid.json`. |
| Logged in with Discord | Save to the server, get a short link, set visibility, add editors, **fork**. Forking is the natural point to ask for login: viewing an unlisted link never needs it. |

**Visibility** (per plan):
- `private`: only the owner and named editors (must be logged in to view).
- `unlisted` **(default for shared plans)**: anyone with the link can view. The id is random and
  unguessable. This is what fits "share a link in our Discord, but keep it private".
- `public`: listed in a gallery (Phase 4, uses the existing moderation).

⚠ **Trade-off to accept:** an unlisted link pasted in Discord can be forwarded to anyone.
True "guild members only" needs the Discord `guilds` OAuth scope. The Worker currently
asks only for `identify`, so viewers would have to log in and the server would check guild
membership. That is the optional **guild visibility** in Phase 4.

**Forking:** "Copy to my plans" on any plan you can view. The copy records `forked_from`.

**Co-editing (Phase 2):** the owner adds editors by Discord username. Saves use a `version`
number. A save based on an older version is rejected, and the user picks *reload* or *save as copy*.
No real-time editing.

## 6. API (Phase 2) — additions to `api/`

```sql
CREATE TABLE plans (
  id TEXT PRIMARY KEY,               -- 10-char random base62
  owner TEXT NOT NULL,               -- discord user id
  title TEXT NOT NULL, encounter_id TEXT,
  visibility TEXT NOT NULL DEFAULT 'unlisted',
  body TEXT NOT NULL,                -- plan JSON, ≤ 512 KB
  version INTEGER NOT NULL DEFAULT 1,
  forked_from TEXT, created_at INTEGER, updated_at INTEGER);
CREATE TABLE plan_editors (plan_id TEXT, user_id TEXT, PRIMARY KEY (plan_id, user_id));
```

Routes: `GET /plans/mine`, `GET /plans/:id`, `POST /plans`, `PUT /plans/:id` (with
`version`), `DELETE /plans/:id`, `POST /plans/:id/fork`, `PUT /plans/:id/editors`,
`POST /plans/upload` (arena image → R2). Rate-limit writes. Validate the JSON shape and size.

## 7. Discord-friendly links (Phase 3)

The site is a static SPA on GitHub Pages with hash routes, so Discord can't show a preview
for a particular plan. Fix: the Worker serves `GET /p/:id`. It returns HTML with
OpenGraph tags (title, encounter, step count, an image of step 1) and immediately
redirects browsers to `https://mnm-db.com/#/raid/:id`. Private plans get a generic
card that reveals nothing.

## 8. Export
- Phase 2: **roster import by paste/CSV** (`name, class[, group]`), auto-assigning roles from
  classes.json. This is cheap and works with whatever your guild tool can export.
- Phase 3: **PNG** of the current step (SVG → canvas), plus "all steps" as a contact sheet.
- Phase 4: **video** of the playback. Prefer **WebM/MP4 via MediaRecorder** over GIF:
  smaller, sharper, and Discord plays them inline. GIF is optional, only if someone asks.

## 9. Phases

**Phase 1 — Local planner (no backend).** Sections 2, 3.1–3.4, 4.1–4.5. Save to
localStorage, import/export JSON. Seed `encounters.json` with 1–2 real encounters and
one custom example.
*Accept when:* a 2-group plan with 5 steps, zones, arrows and notes can be built, saved,
reloaded, exported, imported, and played back smoothly on desktop and on a phone in the viewer.

**Phase 2 — Accounts and sharing.** Section 5 (private/unlisted, editors, fork,
version conflicts), Section 6, uploaded arena images.
*Accept when:* a plan made logged-out can be "saved to account"; an unlisted link opens
for a logged-out viewer; a private one doesn't; two editors saving in turn get a
conflict prompt instead of losing work.

**Phase 3 — Discord and images.** Section 7 link previews, PNG export, encounter browser
page listing the plans for each encounter (yours plus ones shared with you).

**Phase 4 — Community.** Public gallery and moderation, video export, guild-only
visibility, waypoint paths, **cogm roster sync** if possible (see Open questions).

**Phase 5 — maybe.** Live collaboration (Cloudflare Durable Objects).

## 10. Open questions (owner to answer before or during Phase 1)
1. ~~Class list and roles~~: confirmed.
2. Which 1–2 encounters to seed Phase 1 with, and their abilities and requirements?
3. Will the MnM Atlas maintainer allow its artwork to be used as plan backgrounds?
4. **cogm** (https://cogm.app/), the guild's raid/DKP tool. Unverified: a third-party listing
   describes it as a Discord-linked guild manager with DKP and a Discord bot, mainly
   for Black Desert Online. No public API or export has been confirmed. Ask cogm whether
   it can export rosters (characters, classes, roles, raid signups) as CSV/JSON or via an API.
   If it can't, the Phase 2 paste/CSV import is the fallback.
5. Nav placement on mnm-db.com and the feature's public name ("Raid Planner"? "Strats"?).

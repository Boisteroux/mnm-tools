"""Redraws the Nyxx platform image at 4x. The source art is ~460 px wide, so the stone floor is
repainted as crisp bricks (colour and shading from the original) and the rest is upscaled.
--wall picks how the low wall around the west side is treated:
  redraw  (default, published) floor and wall repainted in the in-game stone: olive-grey mottled
          flagstones, wall blocks, octagonal obelisks on the wall
  keep    upscaled original (the floor stops where the original's dark shadows start)
  sharpen original wall with local contrast, floor bricks run up to it, dark outer outline
  ink     original wall, floor bricks run up to it, dark outer outline and light inner lip
Usage: python3 scripts/redraw-nyxx-platform.py <source.png> <out.webp> [--wall keep|sharpen|redraw|ink]"""
import sys, math, numpy as np, cv2
from PIL import Image, ImageFilter
S = 4
args = [a for a in sys.argv[1:] if not a.startswith('--')]
WALL = sys.argv[sys.argv.index('--wall') + 1] if '--wall' in sys.argv else 'redraw'  # the published image
if WALL in args: args.remove(WALL)
src = Image.open(args[0]).convert('RGB')
W, H = src.size
a = np.asarray(src).astype(np.float32)
hsv = cv2.cvtColor(np.asarray(src), cv2.COLOR_RGB2HSV)
ell = lambda r: cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
def largest(m):
  n, lab, st, _ = cv2.connectedComponentsWithStats(m)
  m = (lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
  c, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
  return cv2.drawContours(np.zeros_like(m), c, -1, 1, -1)
box = np.zeros((H, W), np.uint8); box[20:335, 110:300] = 1
up = lambda m, interp=cv2.INTER_CUBIC: cv2.resize(m.astype(np.float32), (W * S, H * S), interpolation=interp)
base = np.asarray(src.resize((W * S, H * S), Image.LANCZOS).filter(ImageFilter.UnsharpMask(radius=3, percent=80, threshold=2))).astype(np.float32)

# Masks (source pixels). Platform = the grey, unsaturated area (wall + posts + floor).
plat = largest(cv2.morphologyEx((hsv[..., 1] < 75).astype(np.uint8) & box, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8)))
plat = cv2.morphologyEx(plat, cv2.MORPH_CLOSE, ell(2))
yy, xx = np.mgrid[0:H, 0:W]
east = ((xx > 228) & (yy > 58) & (yy < 300)).astype(np.uint8)  # the rock side: no wall there
if WALL == 'keep':
  # Floor = the lighter grey only, so the original's wall and its shadows stay as they were.
  m = ((hsv[..., 1] < 60) & (hsv[..., 2] > 70) & (hsv[..., 2] < 175)).astype(np.uint8) & box
  floor = cv2.erode(cv2.morphologyEx(largest(cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))), cv2.MORPH_CLOSE, ell(3)), np.ones((2, 2), np.uint8))
  floorU = up(floor, cv2.INTER_LINEAR)
else:
  # Work at 4x: smooth outline of the platform without its posts, the wall a band inside it.
  core = (cv2.GaussianBlur(up(cv2.morphologyEx(plat, cv2.MORPH_OPEN, ell(5))), (0, 0), 3) > 0.5).astype(np.uint8)
  eastU = up(east, cv2.INTER_NEAREST).astype(np.uint8)
  WW = 38  # wall width at 4x (about 10 source px)
  inner = cv2.erode(core, ell(WW))
  inner = np.where(eastU > 0, core, inner).astype(np.uint8)  # no wall on the rock side
  inner = (cv2.GaussianBlur(inner.astype(np.float32), (0, 0), 2) > 0.5).astype(np.uint8)
  wallU = (core & (1 - inner)).astype(np.uint8)
  floorU = inner.astype(np.float32)

# Floor bricks: columns of tall stones in running bond, like the original, shaded like it (softly).
fm = cv2.resize(floorU, (W, H)) > 0.5
mean_col = a[fm & (hsv[..., 2] > 70)].mean(0)
lum = cv2.GaussianBlur(a.mean(2), (0, 0), 6 if WALL == 'keep' else 10)
shade = cv2.resize(lum / a[fm & (hsv[..., 2] > 70)].mean(), (W * S, H * S), interpolation=cv2.INTER_CUBIC)
shade = np.clip(shade, 0.55, 1.25) if WALL == 'keep' else np.clip(0.55 + 0.45 * shade, 0.8, 1.15)
bw, bh, mort = 7 * S, 11 * S, 3
rng = np.random.default_rng(7)
tex = np.zeros((H * S, W * S, 3), np.float32); tex[:] = mean_col * 0.5  # mortar
fy, fx = np.mgrid[0:bh - mort, 0:bw - mort].astype(np.float32)
hw, hh = (bw - mort) / 2, (bh - mort) / 2
d = np.maximum(np.abs(fx - hw + 0.5) - (hw - 7), 0) ** 2 + np.maximum(np.abs(fy - hh + 0.5) - (hh - 7), 0) ** 2
alpha = np.clip(7.5 - np.sqrt(d), 0, 1)[..., None]
bevel = (1 + 0.10 * np.clip(1 - fx / 5, 0, 1) + 0.10 * np.clip(1 - fy / 5, 0, 1)
         - 0.14 * np.clip(1 - (bw - mort - 1 - fx) / 5, 0, 1) - 0.14 * np.clip(1 - (bh - mort - 1 - fy) / 5, 0, 1))[..., None]
for ci, x0 in enumerate(range(-bw, W * S + bw, bw)):
  off = (bh // 2) * (ci % 2) + int(rng.integers(-3, 4))
  for y0 in range(-bh - off, H * S + bh, bh):
    tile = mean_col * rng.uniform(0.84, 1.12) + rng.normal(0, 1, 3)
    tile = tile * bevel * (1 + rng.normal(0, 0.035, (bh - mort, bw - mort, 1)))
    ys, xs = max(y0, 0), max(x0, 0); ye, xe = min(y0 + bh - mort, H * S), min(x0 + bw - mort, W * S)
    if ye <= ys or xe <= xs: continue
    sy, sx = ys - y0, xs - x0
    t = tile[sy:sy + ye - ys, sx:sx + xe - xs]; al = alpha[sy:sy + ye - ys, sx:sx + xe - xs]
    tex[ys:ye, xs:xe] = tex[ys:ye, xs:xe] * (1 - al) + t * al
if WALL == 'redraw':
  # Flagstones as in game (in-game screenshot): olive-grey, mottled with lichen, in columns running
  # north-south with stones of varying length, dark mortar.
  STONE = np.array([100, 99, 85], np.float32)
  tex[:] = np.array([52, 49, 40], np.float32)
  def noise(sig, seed): return cv2.GaussianBlur(np.random.default_rng(seed).normal(0, 1, (H * S, W * S)).astype(np.float32), (0, 0), sig)
  n1, n2 = noise(10, 1), noise(3, 2); n1 /= n1.std(); n2 /= n2.std()
  mottle = 1 + 0.05 * n1 + 0.10 * np.clip(n2 - 1.2, 0, 2)  # broad tone + lighter lichen spots
  cw = 9 * S
  for ci, x0 in enumerate(range(-cw, W * S + cw, cw)):
    y0 = -int(rng.integers(0, 16 * S))
    while y0 < H * S:
      L = int(rng.integers(10, 19)) * S
      ys, xs = max(y0, 0), max(x0, 0); ye, xe = min(y0 + L - mort - 1, H * S), min(x0 + cw - mort - 1, W * S)
      if ye > ys and xe > xs:
        sh, sw = y0 + L - mort - 1 - y0, cw - mort - 1
        gy, gx = np.mgrid[0:sh, 0:sw].astype(np.float32)
        dd = np.maximum(np.abs(gx - sw / 2) - (sw / 2 - 6), 0) ** 2 + np.maximum(np.abs(gy - sh / 2) - (sh / 2 - 6), 0) ** 2
        al = np.clip(6.5 - np.sqrt(dd), 0, 1)[..., None]
        bev = (1 + 0.09 * np.clip(1 - gx / 6, 0, 1) + 0.09 * np.clip(1 - gy / 6, 0, 1) - 0.15 * np.clip(1 - (sw - 1 - gx) / 6, 0, 1) - 0.15 * np.clip(1 - (sh - 1 - gy) / 6, 0, 1))[..., None]
        tile = (STONE * rng.uniform(0.86, 1.1) * np.array([1, 1, rng.uniform(0.95, 1.05)])) * bev
        sy, sx = ys - y0, xs - x0
        t, a_ = tile[sy:sy + ye - ys, sx:sx + xe - xs], al[sy:sy + ye - ys, sx:sx + xe - xs]
        tex[ys:ye, xs:xe] = tex[ys:ye, xs:xe] * (1 - a_) + t * a_
      y0 += L
  tex *= mottle[..., None]
tex *= shade[..., None]
mk = cv2.GaussianBlur(floorU, (0, 0), 1.2)[..., None]
out = base * (1 - mk) + tex * mk

if WALL != 'keep':
  DARK = np.array([16, 16, 18], np.float32)
  def edge(m, r, s=0.9): return cv2.GaussianBlur(cv2.morphologyEx(m, cv2.MORPH_GRADIENT, ell(r)).astype(np.float32), (0, 0), s)[..., None]
  noeast = 1 - cv2.dilate(eastU, ell(6))[..., None]
  outer = edge(core, 2) * noeast
  Wm = cv2.GaussianBlur(wallU.astype(np.float32), (0, 0), 1.0)[..., None]
  # Posts: evenly spaced along the wall's centre line (the source's knobs are too blurred to place
  # one by one), from its north end round to its south end.
  mid = cv2.erode(core, ell(WW // 2))
  cs, _ = cv2.findContours(mid, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
  c = max(cs, key=len)[:, 0, :]
  c = c[(wallU[np.clip(c[:, 1], 0, H * S - 1), np.clip(c[:, 0], 0, W * S - 1)] > 0) & (eastU[c[:, 1], c[:, 0]] == 0)]
  ang = np.arctan2(c[:, 1] - 185 * S, 270 * S - c[:, 0]); c = c[np.argsort(ang)]  # order round the arc, north to south
  c = c[np.r_[True, np.hypot(*np.diff(c, axis=0).T) < 40]]  # drop strays that jump across
  seg = np.r_[0, np.cumsum(np.hypot(*np.diff(c, axis=0).T))]
  NP = 9
  P = [tuple(c[np.argmin(np.abs(seg - t))]) for t in np.linspace(seg[-1] * 0.02, seg[-1] * 0.98, NP)]
  if WALL == 'sharpen':
    lab = cv2.cvtColor(np.clip(base, 0, 255).astype(np.uint8), cv2.COLOR_RGB2LAB); lab[..., 0] = cv2.createCLAHE(2.5, (16, 16)).apply(lab[..., 0])
    A0 = cv2.cvtColor(lab, cv2.COLOR_LAB2RGB).astype(np.float32); A0 = A0 + (A0 - cv2.GaussianBlur(A0, (0, 0), 3))
    out = out * (1 - Wm) + A0 * Wm
    out = out * (1 - outer * 0.8) + DARK * outer * 0.8
  elif WALL == 'ink':
    out = out * (1 - Wm) + base * Wm
    out = out * (1 - outer * 0.9) + DARK * outer * 0.9
    lip = edge(inner, 2) * noeast
    out = out * (1 - lip * 0.55) + np.array([30, 32, 34]) * lip * 0.55
  else:  # redraw
    dist = cv2.distanceTransform(wallU, cv2.DIST_L2, 5)
    prof = np.sin(np.clip(dist / (WW / 2), 0, 1) * math.pi / 2)  # rounded top: dark at the edges, lit along the middle
    wall = np.zeros_like(out); wall[:] = np.array([104, 101, 85], np.float32)
    wall *= (0.5 + 0.65 * prof)[..., None] * mottle[..., None]
    # blocks: a dark joint every ~70 px around the arc
    gy, gx = np.mgrid[0:H * S, 0:W * S].astype(np.float32)
    arc = np.arctan2(gy - 185 * S, 300 * S - gx) * 130 * S
    wall[(np.abs(((arc / 70) % 1) - 0.5) > 0.465)] *= 0.45
    out = out * (1 - Wm) + wall * Wm
    out = out * (1 - outer * 0.9) + DARK * outer * 0.9
    lip = edge(inner, 1) * noeast
    out = out * (1 - lip * 0.7) + np.array([30, 28, 22]) * lip * 0.7
    # Obelisks (the spiked pillars on the wall, seen from above): octagonal, four-sided point,
    # lit from the north-west, with a shadow cast south-east.
    for (X, Y) in P:
      X, Y = int(X), int(Y); R0 = 24
      octo = lambda r, dx=0, dy=0: np.array([[X + dx + r * math.cos(math.pi / 8 + k * math.pi / 4), Y + dy + r * math.sin(math.pi / 8 + k * math.pi / 4)] for k in range(8)], np.int32)
      sh = out.copy(); cv2.fillPoly(sh, [octo(R0 + 2, 8, 10)], (20, 19, 16), cv2.LINE_AA); out = out * 0.4 + sh * 0.6
      cv2.fillPoly(out, [octo(R0 + 3)], (36, 34, 28), cv2.LINE_AA)
      for k in range(8):
        a1, a2 = math.pi / 8 + k * math.pi / 4, math.pi / 8 + (k + 1) * math.pi / 4
        mid = (a1 + a2) / 2; lit = 0.72 + 0.38 * math.cos(mid - math.radians(225))
        tri = np.array([[X, Y], [X + R0 * math.cos(a1), Y + R0 * math.sin(a1)], [X + R0 * math.cos(a2), Y + R0 * math.sin(a2)]], np.int32)
        cv2.fillPoly(out, [tri], tuple(float(c) for c in np.array([112, 108, 92]) * lit), cv2.LINE_AA)
      cv2.polylines(out, [octo(R0)], True, (22, 21, 18), 2, cv2.LINE_AA)
Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(args[1], quality=88, method=6)
print('saved', args[1], WALL)

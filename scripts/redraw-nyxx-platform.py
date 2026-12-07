"""Redraws the Nyxx platform image at 4x. The source art is ~460 px wide, so the stone floor is
repainted as crisp bricks (colour and shading from the original) and the rest is upscaled.
--wall picks how the low wall around the west side is treated:
  keep    upscaled original (the floor stops where the original's dark shadows start)
  sharpen original wall with local contrast, floor bricks run up to it, dark outer outline
  redraw  wall repainted as coping stones with round posts, crisp outline
  ink     original wall, floor bricks run up to it, dark outer outline and light inner lip
Usage: python3 scripts/redraw-nyxx-platform.py <source.png> <out.webp> [--wall keep|sharpen|redraw|ink]"""
import sys, math, numpy as np, cv2
from PIL import Image, ImageFilter
S = 4
args = [a for a in sys.argv[1:] if not a.startswith('--')]
WALL = sys.argv[sys.argv.index('--wall') + 1] if '--wall' in sys.argv else 'keep'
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
    wall = np.zeros_like(out); wall[:] = np.array([96, 102, 108], np.float32)
    wall *= (0.45 + 0.7 * prof)[..., None]
    wall *= 1 + 0.05 * cv2.GaussianBlur(rng.normal(0, 1, (H * S, W * S)).astype(np.float32), (0, 0), 2)[..., None]
    out = out * (1 - Wm) + wall * Wm
    out = out * (1 - outer * 0.9) + DARK * outer * 0.9
    lip = edge(inner, 1) * noeast
    out = out * (1 - lip * 0.7) + np.array([24, 25, 27]) * lip * 0.7
    # coping joints halfway between posts
    for (x1, y1), (x2, y2) in zip(P, P[1:]):
      mx, my = (x1 + x2) / 2, (y1 + y2) / 2; tx, ty = x2 - x1, y2 - y1; L = math.hypot(tx, ty); nx, ny = -ty / L, tx / L
      cv2.line(out, (int(mx - nx * WW * 0.6), int(my - ny * WW * 0.6)), (int(mx + nx * WW * 0.6), int(my + ny * WW * 0.6)), (22, 23, 25), 3, cv2.LINE_AA)
  if WALL == 'redraw':
    for (X, Y) in P:
      X, Y = int(X), int(Y)
      cv2.circle(out, (X + 3, Y + 4), 20, (12, 12, 14), -1, cv2.LINE_AA)
      cv2.circle(out, (X, Y), 19, (70, 74, 80), -1, cv2.LINE_AA); cv2.circle(out, (X, Y), 19, (14, 14, 16), 3, cv2.LINE_AA)
      cv2.circle(out, (X - 6, Y - 6), 6, (150, 154, 160), -1, cv2.LINE_AA)
Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(args[1], quality=88, method=6)
print('saved', args[1], WALL)

"""Redraws the Nyxx platform image at 4x: the source art is ~460 px wide, so the stone floor is
repainted as crisp bricks (colour and shading taken from the original) and the rest is upscaled.
Usage: python3 scripts/redraw-nyxx-platform.py <source.png> mnmdb/maps/nyxx_platform.webp"""
import sys, numpy as np, cv2
from PIL import Image, ImageFilter
S = 4
src = Image.open(sys.argv[1]).convert('RGB')
W, H = src.size
a = np.asarray(src).astype(np.float32)
base = src.resize((W * S, H * S), Image.LANCZOS).filter(ImageFilter.UnsharpMask(radius=3, percent=80, threshold=2))
# Stone floor: grey (low saturation), mid-dark, inside the platform's box; largest blob, holes filled.
hsv = cv2.cvtColor(np.asarray(src), cv2.COLOR_RGB2HSV)
m = ((hsv[..., 1] < 60) & (hsv[..., 2] > 70) & (hsv[..., 2] < 175)).astype(np.uint8)
box = np.zeros_like(m); box[25:330, 120:290] = 1; m &= box
m = cv2.morphologyEx(m, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8))
n, lab, st, _ = cv2.connectedComponentsWithStats(m)
m = (lab == 1 + np.argmax(st[1:, cv2.CC_STAT_AREA])).astype(np.uint8)
m = cv2.morphologyEx(m, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8))
cnts, _ = cv2.findContours(m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
m = cv2.drawContours(np.zeros_like(m), cnts, -1, 1, -1)
m = cv2.erode(m, np.ones((2, 2), np.uint8))  # stay inside the rim
# Shading: the original's blurred brightness over the floor (keeps the shadow along the rim).
lum = cv2.GaussianBlur(a.mean(2), (0, 0), 6)
mean_col = a[m > 0].mean(0)
shade = cv2.resize(lum / a[m > 0].mean(), (W * S, H * S), interpolation=cv2.INTER_CUBIC)
# Bricks: columns of tall stones in running bond, like the original.
bw, bh, mort = 7 * S, 11 * S, 3
rng = np.random.default_rng(7)
tex = np.zeros((H * S, W * S, 3), np.float32)
tex[:] = mean_col * 0.5  # mortar
yy, xx = np.mgrid[0:bh - mort, 0:bw - mort].astype(np.float32)
hw, hh = (bw - mort) / 2, (bh - mort) / 2
# rounded-rect alpha and a soft bevel: lighter top-left, darker bottom-right
d = np.maximum(np.abs(xx - hw + 0.5) - (hw - 7), 0) ** 2 + np.maximum(np.abs(yy - hh + 0.5) - (hh - 7), 0) ** 2
alpha = np.clip(7.5 - np.sqrt(d), 0, 1)[..., None]
bevel = (1 + 0.10 * np.clip(1 - xx / 5, 0, 1) + 0.10 * np.clip(1 - yy / 5, 0, 1)
         - 0.14 * np.clip(1 - (bw - mort - 1 - xx) / 5, 0, 1) - 0.14 * np.clip(1 - (bh - mort - 1 - yy) / 5, 0, 1))[..., None]
for ci, x0 in enumerate(range(-bw, W * S + bw, bw)):
  off = (bh // 2) * (ci % 2) + int(rng.integers(-3, 4))
  for y0 in range(-bh - off, H * S + bh, bh):
    tone = mean_col * rng.uniform(0.84, 1.12) + rng.normal(0, 1, 3)
    grain = 1 + rng.normal(0, 0.035, (bh - mort, bw - mort, 1))
    tile = tone * bevel * grain
    ys, xs = max(y0, 0), max(x0, 0); ye, xe = min(y0 + bh - mort, H * S), min(x0 + bw - mort, W * S)
    if ye <= ys or xe <= xs: continue
    sy, sx = ys - y0, xs - x0
    t = tile[sy:sy + ye - ys, sx:sx + xe - xs]; al = alpha[sy:sy + ye - ys, sx:sx + xe - xs]
    tex[ys:ye, xs:xe] = tex[ys:ye, xs:xe] * (1 - al) + t * al
tex *= np.clip(shade, 0.55, 1.25)[..., None]
# Composite with an antialiased mask.
mk = cv2.GaussianBlur(cv2.resize(m.astype(np.float32), (W * S, H * S), interpolation=cv2.INTER_LINEAR), (0, 0), 1.2)[..., None]
out = np.asarray(base).astype(np.float32) * (1 - mk) + tex * mk
Image.fromarray(np.clip(out, 0, 255).astype(np.uint8)).save(sys.argv[2], quality=88, method=6)
print('saved', (W * S, H * S), 'floor bbox', cv2.boundingRect(m))

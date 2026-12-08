import os, re, glob, json, io, struct
import numpy as np
from PIL import Image
import xml.etree.ElementTree as ET
K = "/workspace/logo-ia/final-kit"
PAL = {"ink": (11, 20, 38), "paper": (245, 247, 250), "green": (8, 145, 127), "amber": (245, 158, 11), "black": (0, 0, 0), "white": (255, 255, 255)}
errs = []; n = 0
def err(m): errs.append(m)
def frac(a, col, tol=6): return (np.abs(a[..., :3].astype(int) - np.array(col)).max(-1) <= tol)
pngs = sorted(glob.glob(K + "/**/*.png", recursive=True))
for f in pngs:
    rel = os.path.relpath(f, K)
    if "clear-space" in rel or rel == "OVERVIEW.png": continue
    im = Image.open(f); n += 1
    if im.mode != "RGBA": err(f"{rel}: mode {im.mode}")
    a = np.array(im.convert("RGBA")); h, w = a.shape[:2]
    m = re.search(r"/png/(\d+)/", f)
    if m and (w, h) != (int(m.group(1)),) * 2: err(f"{rel}: size {w}x{h}")
    m = re.search(r"-(\d+)x(\d+)\.png$", f)
    if m and (w, h) != (int(m.group(1)), int(m.group(2))): err(f"{rel}: size {w}x{h}")
    m = re.search(r"-(1024|400)\.png$", f)
    if m and (w, h) != (int(m.group(1)),) * 2: err(f"{rel}: size {w}x{h}")
    m = re.search(r"/lockups/png/(\d+)w/", f)
    if m and w != int(m.group(1)): err(f"{rel}: width {w}")
    if a[..., 3].max() == 0: err(f"{rel}: EMPTY")
    name = os.path.basename(f)
    corners = [a[0, 0, 3], a[0, -1, 3], a[-1, 0, 3], a[-1, -1, 3]]
    if re.search(r"transparent|mono|safari", name) or name.startswith("android-chrome"):
        if max(corners) != 0 and not name.startswith("android-chrome"): err(f"{rel}: expected transparent corners {corners}")
        if name.startswith("android-chrome") and max(corners) != 0: err(f"{rel}: rounded corners not transparent")
    elif re.search(r"lightbg|darkbg|apple-touch|maskable|avatar|og-|favicon-\d+", name):
        if re.search(r"favicon-\d+", name): pass
        elif min(corners) != 255: err(f"{rel}: expected opaque corners {corners}")
    # coverage
    cov = (a[..., 3] > 128).mean()
    if re.search(r"transparent|mono", name) and not (0.12 < cov < 0.85): err(f"{rel}: odd coverage {cov:.2f}")
    # palette purity for big, non-mono renders (anti-aliasing excluded by tolerance)
    if w >= 512 and not re.search(r"mono|safari", name):
        op = a[..., 3] == 255; tot = op.sum(); ok = np.zeros_like(op)
        for c in ("ink", "paper", "green", "amber"): ok |= frac(a, PAL[c])
        share = (ok & op).sum() / tot
        if share < 0.93: err(f"{rel}: palette share {share:.3f}")
    # state check
    if re.search(r"icon-proved|icon-violation|icon-inconclusive", name) and not re.search(r"mono", name):
        has_g = (frac(a, PAL["green"], 30) & (a[..., 3] > 200)).sum() > 0
        has_a = (frac(a, PAL["amber"], 30) & (a[..., 3] > 200)).sum() > 0
        if "proved" in name and not (has_g and not has_a): err(f"{rel}: proved state colours wrong g={has_g} a={has_a}")
        if "violation" in name and not (has_a and not has_g): err(f"{rel}: violation state colours wrong g={has_g} a={has_a}")
        if "inconclusive" in name and (has_g or has_a): err(f"{rel}: inconclusive must have no state colour g={has_g} a={has_a}")
print("PNG checked:", n)
# SVG sanity
svgs = sorted(glob.glob(K + "/**/*.svg", recursive=True)); allc = set()
for f in svgs:
    rel = os.path.relpath(f, K); t = open(f).read()
    try: ET.fromstring(t)
    except Exception as e: err(f"{rel}: XML {e}")
    for bad in ("<image", "<text", "gradient", "font-family", "filter"): 
        if bad in t: err(f"{rel}: contains {bad}")
    cols = set(c.upper() for c in re.findall(r'fill(?:="|:)(#[0-9A-Fa-f]{6})', t)); allc |= cols
    ok = {"#0B1426", "#F5F7FA", "#08917F", "#F59E0B", "#000000", "#FFFFFF"}
    if cols - ok: err(f"{rel}: off-palette {cols - ok}")
print("SVG checked:", len(svgs), "colours used:", sorted(allc))
# ICO
d = open(K + "/favicon/favicon.ico", "rb").read(); res, typ, cnt = struct.unpack("<HHH", d[:6]); sizes = []
for i in range(cnt):
    wd, hd, _, _, _, bpp, ln, off = struct.unpack("<BBBBHHII", d[6 + 16 * i: 22 + 16 * i]); im = Image.open(io.BytesIO(d[off:off + ln])); sizes.append((wd, im.size, im.mode))
print("ICO:", sizes)
if [s[0] for s in sizes] != [16, 32, 48] or any(s[1] != (s[0], s[0]) for s in sizes): err("ICO sizes wrong")
json.load(open(K + "/favicon/site.webmanifest"))
# maskable safe zone: all non-ink pixels inside circle r=0.40*S
mk = np.array(Image.open(K + "/favicon/maskable-icon-512x512.png").convert("RGB")).astype(int); S = 512
ys, xs = np.where(np.abs(mk - np.array(PAL["ink"])).max(-1) > 40); rmax = np.hypot(xs - S / 2 + .5, ys - S / 2 + .5).max()
print(f"maskable: farthest mark pixel = {rmax / S:.3f} of side (limit 0.40)")
if rmax / S > 0.40: err("maskable outside safe zone")
# avatars circle safe
for nm in ("dark", "light"):
    av = np.array(Image.open(f"{K}/social/viz-avatar-{nm}-1024.png").convert("RGB")).astype(int); bgc = av[0, 0]
    ys, xs = np.where(np.abs(av - bgc).max(-1) > 40); print(f"avatar {nm}: farthest = {np.hypot(xs - 512, ys - 512).max() / 1024:.3f}")
# 16px legibility: ink body + paper features + green eye must survive
for st, var in (("proved", "lightbg"), ("violation", "lightbg"), ("proved", "darkbg")):
    a = np.array(Image.open(f"{K}/icon/png/16/viz-icon-{st}-{var}.png").convert("RGB")).astype(int)
    lum = a.mean(-1); mark = a[lum < 200] if var == "lightbg" else a[lum > 60]
    g = (frac(a, PAL["green"], 60)).sum(); am = frac(a, PAL["amber"], 60).sum()
    sd = np.unique((lum // 32).astype(int)).size
    print(f"16px {st}-{var}: green px={g} amber px={am} tonal bands={sd} contrast={lum.max() - lum.min():.0f}")
    if st == "proved" and g < 2: err("16px proved: green eye lost")
    if st == "violation" and am < 2: err("16px violation: amber lid lost")
print("TOTAL files:", sum(len(fs) for _, _, fs in os.walk(K)))
print("ERRORS:", len(errs)); [print(" -", e) for e in errs[:40]]

# kit_lib.py — shared helpers for the VIZ final kit (hand-built SVG, no API)
import sys, io, os, re
sys.path.insert(0, "/workspace/logo-ia")
import cairosvg
from PIL import Image
from shapely.ops import unary_union
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.boundsPen import BoundsPen
import r4_marks as M
INK, PAPER, GREEN, AMBER = M.INK, M.PAPER, M.GREEN, M.AMBER
BLACK, WHITE = "#000000", "#FFFFFF"
KIT = "/workspace/logo-ia/final-kit"
FD = "/workspace/logo-ia/r2/fonts"
SG_VF = FD + "/SpaceGrotesk-VF.ttf"
os.makedirs(KIT + "/fonts", exist_ok=True)
def _inst(w):
    fn = f"{KIT}/_scratch/SpaceGrotesk-{w}.ttf"; os.makedirs(os.path.dirname(fn), exist_ok=True)
    if not os.path.exists(fn): instancer.instantiateVariableFont(TTFont(SG_VF), {"wght": w}).save(fn)
    return TTFont(fn)
class Face:
    def __init__(self, wght): self.f = _inst(wght); self.gs = self.f.getGlyphSet(); self.cmap = self.f.getBestCmap()
    def path(self, txt, tracking=0):
        x = 0; parts = []; bs = []
        for ch in txt:
            g = self.gs[self.cmap[ord(ch)]]
            pen = SVGPathPen(self.gs); g.draw(TransformPen(pen, (1, 0, 0, -1, x, 0))); parts.append(pen.getCommands())
            b = BoundsPen(self.gs); g.draw(TransformPen(b, (1, 0, 0, -1, x, 0))); 
            if b.bounds: bs.append(b.bounds)
            x += g.width + tracking
        return " ".join(parts), (min(b[0] for b in bs), min(b[1] for b in bs), max(b[2] for b in bs), max(b[3] for b in bs))
SB = Face(600); MD = Face(500)
# ---- mark geometry (from the R4 generator, option 1 = fiel-B4s1)
STATES = ("proved", "violation", "inconclusive")
GEO = {st: M.OPTIONS["1"](st) for st in STATES}
def o1_small(state):
    """optical-size master for <=48px: same skull/tufts/V/eye layout, heavier V and bigger eyes so it survives 16px."""
    from shapely.geometry import Point, box
    H = M.head(); vtx = (512, 800)
    V = M.band([(286, 290), vtx, (738, 290)], w=80).intersection(box(0, 340, 1024, 1024))
    le = Point(292, 604).buffer(56); re = Point(732, 604).buffer(56)
    body = H.difference(V).difference(le)
    if state == "proved": return [(body.difference(re), "body"), (re, "green")]
    if state == "inconclusive": return [(body.difference(re.intersection(box(0, 604, 1024, 1024))), "body")]
    lid = M.capsule(732, 604, 2.5 * 56, 80)
    return [(body.difference(lid), "body"), (lid, "amber")]
GEO_S = {st: o1_small(st) for st in STATES}
_all = unary_union([g for st in GEO.values() for g, _ in st])
MX0, MY0, MX1, MY1 = _all.bounds          # mark bounds in 1024-space
MW, MH = MX1 - MX0, MY1 - MY0
MCX, MCY = (MX0 + MX1) / 2, (MY0 + MY1) / 2
EYE_D = 100.0                              # eye diameter = "x" unit of the clear-space system
RMAX = max(((x - MCX) ** 2 + (y - MCY) ** 2) ** 0.5 for g, _ in GEO["proved"] + GEO["violation"] for p in ([g] if g.geom_type == "Polygon" else list(g.geoms)) for x, y in p.exterior.coords)
def f2(v): return f"{v:.2f}".rstrip("0").rstrip(".")
def mark_paths(state, body, green=GREEN, amber=AMBER, mono=False, small=False):
    """paths in 1024-space. body = fill for body; mono=True drops green/amber layers (eyes become holes)."""
    out = []
    for g, role in (GEO_S if small else GEO)[state]:
        if g.is_empty: continue
        if role == "body": col = body
        elif mono: continue
        else: col = green if role == "green" else amber
        out.append(f'<path fill="{col}" fill-rule="evenodd" d="{M.path_d(g)}"/>')
    return "".join(out)
def place(inner, cx, cy, scale, tx, ty):
    """put 1024-space inner so that point (cx,cy) lands at (tx,ty) scaled."""
    return f'<g transform="translate({f2(tx - cx * scale)} {f2(ty - cy * scale)}) scale({f2(scale) if scale>=1 else ("%.5f" % scale)})">{inner}</g>'
def svg_doc(vb, body, title, bg=None, size=None):
    x, y, w, h = vb; bgr = f'<rect x="{f2(x-4)}" y="{f2(y-4)}" width="{f2(w+8)}" height="{f2(h+8)}" fill="{bg}"/>' if bg else ""
    sz = size or (w, h)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{f2(x)} {f2(y)} {f2(w)} {f2(h)}" width="{f2(sz[0])}" height="{f2(sz[1])}" role="img" aria-label="{title}"><title>{title}</title>{bgr}{body}</svg>'
def to_png(svg, w, h=None, path=None):
    data = cairosvg.svg2png(bytestring=svg.encode(), output_width=w, output_height=h or w)
    im = Image.open(io.BytesIO(data)).convert("RGBA")
    if path: im.save(path, "PNG", optimize=True)
    return im
def save(path, text):
    os.makedirs(os.path.dirname(path), exist_ok=True); open(path, "w").write(text)
def mkdir(p): os.makedirs(p, exist_ok=True); return p
# variants: name -> (bg, body colour, mono)
VAR = {
    "lightbg": (PAPER, INK, False), "darkbg": (INK, PAPER, False),
    "transparent-ink": (None, INK, False), "transparent-paper": (None, PAPER, False),
    "mono-black": (None, BLACK, True), "mono-white": (None, WHITE, True),
}
def icon_svg(state, var, pad=0.08, title=None, small=False):
    bg, body, mono = VAR[var]
    S = 1024; sc = S * (1 - 2 * pad) / max(MW, MH)
    inner = place(mark_paths(state, body, mono=mono, small=small), MCX, MCY, sc, S / 2, S / 2)
    return svg_doc((0, 0, S, S), inner, title or f"VIZ {state}", bg=bg)

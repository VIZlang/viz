import math, os, json
from shapely.geometry import Polygon, Point, LineString, box, MultiPolygon
from shapely.ops import unary_union
from shapely import affinity
INK, PAPER, GREEN, AMBER = "#0B1426", "#F5F7FA", "#08917F", "#F59E0B"
W = 40  # module = stroke width
OUT = "/workspace/logo-ia/r4/final"; os.makedirs(OUT, exist_ok=True)
def arc(cx, cy, r, a0, a1, n=48):
    return [(cx + r * math.cos(math.radians(a0 + (a1 - a0) * i / n)), cy + r * math.sin(math.radians(a0 + (a1 - a0) * i / n))) for i in range(n + 1)]
def quad(p0, p1, p2, n=24):
    return [((1-t)**2*p0[0]+2*(1-t)*t*p1[0]+t*t*p2[0], (1-t)**2*p0[1]+2*(1-t)*t*p1[1]+t*t*p2[1]) for t in [i/n for i in range(n+1)]]
def lerp(a, b, t): return (a[0] + (b[0]-a[0])*t, a[1] + (b[1]-a[1])*t)
def head(L=200, R=824, T=300, B=900, rc=176, tip=(150, 172), a1=196, a2=252, c1=(176, 290), c2=(250, 262)):
    # rounded-square skull + two tapered, slightly curved ear tufts growing out of the top corner arcs
    sk = Polygon(arc(R - rc, T + rc, rc, -90, 0) + arc(R - rc, B - rc, rc, 0, 90) + arc(L + rc, B - rc, rc, 90, 180) + arc(L + rc, T + rc, rc, 180, 270))
    cx, cy = L + rc, T + rc
    ap = lambda d: (cx + rc * math.cos(math.radians(d)), cy + rc * math.sin(math.radians(d)))
    def tuft(sign):
        mx = lambda p: (p[0] if sign > 0 else L + R - p[0], p[1])
        b1 = mx(ap(a1)); b2 = mx(ap(a2)); tp = mx(tip)
        back = [mx(ap(a2 - (a2 - a1) * i / 12)) for i in range(1, 12)]
        inner = [mx((cx + (rc - 30) * math.cos(math.radians(d)), cy + (rc - 30) * math.sin(math.radians(d)))) for d in (a1, a2)]
        pts = quad(b1, mx(c1), tp) + quad(tp, mx(c2), b2)[1:] + back
        return Polygon(pts).buffer(0)
    return unary_union([sk, tuft(1), tuft(-1)]).buffer(0)
def band(points, w=W, cap=2, join=2):  # cap 2=flat, join 2=mitre
    return LineString(points).buffer(w / 2, cap_style=cap, join_style=join, mitre_limit=6)
def capsule(cx, cy, length, thick, ang=0):
    g = LineString([(cx - length/2 + thick/2, cy), (cx + length/2 - thick/2, cy)]).buffer(thick/2, cap_style=1)
    return affinity.rotate(g, ang, origin=(cx, cy))
def path_d(geom):
    polys = [geom] if geom.geom_type == "Polygon" else list(geom.geoms)
    d = []
    for p in polys:
        for ring in [p.exterior] + list(p.interiors):
            c = list(ring.coords); d.append("M" + " L".join(f"{x:.1f} {y:.1f}" for x, y in c[:-1]) + "Z")
    return " ".join(d)
def svg(layers, title):
    body = "".join(f'<path fill="{col}" fill-rule="evenodd" d="{path_d(g)}"/>' for g, col in layers if not g.is_empty)
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024"><title>{title}</title>{body}</svg>'
# ---------- options: each returns dict state -> list of (geom, role); roles: body, green, amber
def o1(state):  # faithful polished B4_s1
    H = head(); vtx = (512, 800)
    V = band([(286, 290), vtx, (738, 290)], w=42).intersection(box(0, 300 + 40, 1024, 1024))
    le = Point(304, 600).buffer(50); re = Point(720, 600).buffer(50)
    body = H.difference(V).difference(le)
    if state == "proved": return [(body.difference(re), "body"), (re, "green")]
    if state == "inconclusive": return [(body.difference(re.intersection(box(0, 600, 1024, 1024))), "body")]  # half-closed: only the lower half stays open
    lid = capsule(720, 600, 2.4 * 50, 0.8 * W)
    return [(body.difference(lid), "body"), (lid, "amber")]
def o2(state):  # state graph: eyes are the two nodes, V is the transition between them
    H = head(); n1, n2, vtx, r, gap = (322, 500), (702, 500), (512, 780), 56, 24
    E = band([n1, vtx, n2]).difference(Point(n1).buffer(r + gap)).difference(Point(n2).buffer(r + gap))
    le, re = Point(n1).buffer(r), Point(n2).buffer(r)
    if state == "proved": return [(H.difference(E).difference(le).difference(re), "body"), (re, "green")]
    Eright = E.intersection(box(512, 0, 1024, 1024)); Eleft = E.difference(Eright)
    lid = capsule(n2[0], n2[1], 2.2 * r, 0.8 * W)
    body = H.difference(Eleft).difference(le).difference(Eright).difference(lid)
    return [(body, "body"), (Eright, "amber"), (lid, "amber")]
def o3(state):  # split: the V is a negative-space cut whose edges continue the ear tufts
    vtx = (512, 660)
    H = head()
    notch = Polygon([(316 - (350/360)*196, -50), vtx, (1024 - 316 + (350/360)*196, -50)])
    body = H.difference(notch)
    le = Point(304, 640).buffer(48); re = Point(720, 640).buffer(48)
    body = body.difference(le)
    if state == "proved": return [(body.difference(re), "body"), (re, "green")]
    lid = capsule(720, 640, 2.4 * 48, 0.8 * W)
    return [(body.difference(lid), "body"), (lid, "amber")]
def o4(state):  # the guide's symbol literally: two state-dots joined by a down-and-up check stroke
    H = head(); n1, vtx, n2, r, gap = (320, 520), (456, 700), (704, 432), 48, 22
    E = band([n1, vtx, n2]).difference(Point(n1).buffer(r + gap)).difference(Point(n2).buffer(r + gap))
    le, re = Point(n1).buffer(r), Point(n2).buffer(r)
    if state == "proved": return [(H.difference(E).difference(le).difference(re), "body"), (re, "green")]
    seg = E.intersection(box(vtx[0], 0, 1024, 1024)); rest = E.difference(seg)
    lid = capsule(n2[0], n2[1], 2.2 * r, 0.8 * W)
    return [(H.difference(rest).difference(le).difference(seg).difference(lid), "body"), (seg, "amber"), (lid, "amber")]
def o5(state):  # monoline: one constant stroke draws head, tufts and V
    H = head(); outline = H.difference(H.buffer(-W, join_style=2))
    V = band([(352, 440), (512, 740), (672, 440)], cap=1, join=1)
    le = Point(296, 610).buffer(44); re = Point(728, 610).buffer(44)
    ink = unary_union([outline, V, le])
    if state == "proved": return [(ink, "body"), (re, "green")]
    return [(ink, "body"), (capsule(728, 610, 2.4 * 44, 0.8 * W), "amber")]
def arrow_head(tip, direction_deg, size=56, w=W):
    a = math.radians(direction_deg)
    def pt(ang, d): return (tip[0] - d * math.cos(a + ang), tip[1] - d * math.sin(a + ang))
    return LineString([pt(math.radians(38), size), tip, pt(math.radians(-38), size)]).buffer(w/2, cap_style=2, join_style=2, mitre_limit=4)
def o6(state):  # FSM notation: right eye = accepting state (double circle), V = directed edge ->
    H = head(); n1, n2, vtx, r, gap = (336, 476), (688, 476), (512, 716), 52, 26
    ring_o = Point(n2).buffer(r + 22); ring_i = Point(n2).buffer(r + 4)
    E = band([n1, vtx, n2]).difference(Point(n1).buffer(r + gap)).difference(Point(n2).buffer(r + 22 + gap))
    end = E.intersection(Point(n2).buffer(r + 22 + gap + 6)).centroid
    ang = math.degrees(math.atan2(n2[1] - vtx[1], n2[0] - vtx[0]))
    tipp = (n2[0] - (r + 22 + gap) * math.cos(math.radians(ang)), n2[1] - (r + 22 + gap) * math.sin(math.radians(ang)))
    A = arrow_head(tipp, ang)
    E = unary_union([E, A])
    le = Point(n1).buffer(r); dot = Point(n2).buffer(r - 14); ring = ring_o.difference(ring_i)
    if state == "proved":
        return [(H.difference(E).difference(le).difference(ring_o), "body"), (ring, "green"), (dot, "green")]
    Er = E.intersection(box(512, 0, 1024, 1024)); El = E.difference(Er)
    lid = capsule(n2[0], n2[1], 2.4 * r, 0.8 * W)
    return [(H.difference(El).difference(le).difference(Er).difference(lid), "body"), (Er, "amber"), (lid, "amber")]
def o7(state):  # continuous path: one V cut runs through both state-nodes and opens the head into two tufts
    H = head()
    top = (130, -160); vtx = (512, 800); topR = (1024 - 130, -160)
    def on_arm(p0, p1, y): t = (y - p0[1]) / (p1[1] - p0[1]); return (p0[0] + (p1[0]-p0[0]) * t, y)
    nL = on_arm(top, vtx, 540); nR = on_arm(topR, vtx, 540); r, gap = 54, 20
    cut = unary_union([band([top, vtx, topR], w=36), Point(nL).buffer(r), Point(nR).buffer(r + gap)])
    body = H.difference(cut); dotR = Point(nR).buffer(r)
    if state == "proved": return [(body, "body"), (dotR, "green")]
    lid = capsule(nR[0], nR[1], 2.2 * r, 0.8 * W)
    return [(body.difference(lid), "body"), (lid, "amber")]
OPTIONS = {"1": o1, "2": o2, "3": o3, "4": o7}
NAMES = {"1": "fiel-B4s1", "2": "grafo-de-estados", "3": "corte-negativo", "4": "caminho-continuo", "5": "monolinha"}
def render(k, state, mode):
    col = {"body": INK if mode == "light" else PAPER, "green": GREEN, "amber": AMBER}
    return svg([(g, col[role]) for g, role in OPTIONS[k](state)], f"viz owl {k} {state} {mode}")
if __name__ == "__main__":
    import cairosvg
    for k in OPTIONS:
        for st in ("proved", "violation"):
            for mode in ("light", "dark"):
                s = render(k, st, mode); fn = f"{OUT}/{k}_{NAMES[k]}_{st}_{mode}bg"
                open(fn + ".svg", "w").write(s); cairosvg.svg2png(bytestring=s.encode(), write_to=fn + ".png", output_width=1024, output_height=1024)
    print("ok")

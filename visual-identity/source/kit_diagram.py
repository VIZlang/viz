from kit_lockups import *
from PIL import Image, ImageDraw, ImageFont
from sheet import font
def wh(s):
    v = re.search(r'viewBox="[^ ]+ [^ ]+ ([^ ]+) ([^"]+)"', s).groups(); return float(v[0]), float(v[1])
DK = tuple(int(INK[i:i+2], 16) for i in (1, 3, 5)); PP = tuple(int(PAPER[i:i+2], 16) for i in (1, 3, 5)); GR = tuple(int(GREEN[i:i+2], 16) for i in (1, 3, 5)); AM = tuple(int(AMBER[i:i+2], 16) for i in (1, 3, 5))
def diagram(kind, W):
    s, vb = lockup_svg(kind, "lightbg"); vw, vh = vb[2], vb[3]; H = int(W * vh / vw); k = W / vw
    im = to_png(s, W, H).convert("RGB"); d = ImageDraw.Draw(im)
    g = lockup_geom(kind); c = CLEAR * k
    # artwork box + outer (clear space) edge
    d.rectangle([c, c, W - c, H - c], outline=GR, width=3)
    for x in range(0, W, 14): d.line([x, 1, min(x + 7, W), 1], fill=GR, width=3); d.line([x, H - 2, min(x + 7, W), H - 2], fill=GR, width=3)
    for y in range(0, H, 14): d.line([1, y, 1, min(y + 7, H)], fill=GR, width=3); d.line([W - 2, y, W - 2, min(y + 7, H)], fill=GR, width=3)
    f = font(int(26 * W / 1400 + 14))
    for cx, cy in ((c / 2, H / 2), (W - c / 2, H / 2), (W / 2, c / 2), (W / 2, H - c / 2)): d.text((cx, cy), "2x", fill=GR, font=f, anchor="mm")
    # x = eye diameter marker on the green eye
    ex = (720 - MCX + MW / 2 + CLEAR) * k; ey = (600 - MCY + MH / 2 + CLEAR) * k; r = 50 * k
    d.ellipse([ex - r - 6, ey - r - 6, ex + r + 6, ey + r + 6], outline=AM, width=4)
    d.line([ex - r, ey + r + 22 * k, ex + r, ey + r + 22 * k], fill=AM, width=4); d.text((ex, ey + r + 34 * k), "x", fill=AM, font=f, anchor="mt")
    return im
def build(out):
    A = diagram("horizontal", 1300); B = diagram("vertical", 560)
    pad = 40; Wd = 1300 + 560 + 3 * pad; top = 120
    # actual-size minimums
    ms = Image.new("RGB", (Wd - 2 * pad, 260), PP); dm = ImageDraw.Draw(ms); x = 20
    f = font(22)
    items = []
    for px in (16, 32, 48):
        items.append((to_png(icon_svg("proved", "transparent-ink", pad=0.06, small=True), px, px), f"símbolo {px}"))
    s, vb = lockup_svg("horizontal", "transparent-ink"); g = lockup_geom("horizontal"); art = lambda s_: re.sub(r'viewBox="[^"]*"', f'viewBox="0 0 {g["W"]:.0f} {g["H"]:.0f}"', s_, 1)
    inner = lambda s_: re.search(r'</title>(.*)</svg>', s_, re.S).group(1)
    ha = svg_doc((0, 0, g["W"], g["H"]), inner(s), "x")
    for w in (64, 80, 128): items.append((to_png(ha, w, int(round(w * g["H"] / g["W"]))), f"horiz. {w}px"))
    sv, _ = lockup_svg("vertical", "transparent-ink"); gv = lockup_geom("vertical"); va = svg_doc((0, 0, gv["W"], gv["H"]), inner(sv), "x")
    for w in (48,): items.append((to_png(va, w, int(round(w * gv["H"] / gv["W"]))), f"vert. {w}px"))
    for im_, lab in items:
        c = Image.new("RGBA", im_.size, PP + (255,)); c.alpha_composite(im_); ms.paste(c.convert("RGB"), (x, 30)); dm.text((x, 160), lab, fill=DK, font=f); x += max(im_.width, 175) + 30
    H = top + max(A.height, B.height) + 60 + 30 + ms.height + pad
    sh = Image.new("RGB", (Wd, H), (226, 230, 236)); d = ImageDraw.Draw(sh)
    d.text((pad, 30), "VIZ — espaço de respeito e tamanhos mínimos", fill=DK, font=font(44))
    d.text((pad, 86), "x = diâmetro do olho · espaço de respeito = 2x em todos os lados (símbolo sozinho: 1x)", fill=(70, 80, 95), font=font(24))
    sh.paste(A, (pad, top)); sh.paste(B, (2 * pad + 1300, top))
    y = top + max(A.height, B.height) + 40
    d.text((pad, y), "Tamanhos mínimos (tamanho real, 1 px = 1 px)", fill=DK, font=font(26)); sh.paste(ms, (pad, y + 40))
    sh.save(out); print(sh.size)
if __name__ == "__main__": build(KIT + "/lockups/clear-space-and-min-size.png")

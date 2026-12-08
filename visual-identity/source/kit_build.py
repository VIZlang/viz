import json, zipfile, struct
from kit_lockups import *
SIZES = [16, 32, 48, 64, 128, 256, 512, 1024]
def wh(s):
    v = re.search(r'viewBox="[^ ]+ [^ ]+ ([^ ]+) ([^"]+)"', s).groups(); return float(v[0]), float(v[1])
# ================= icon/
for st in STATES:
    for var in VAR:
        name = f"viz-icon-{st}-{var}"
        big = icon_svg(st, var, pad=0.08, title=f"VIZ {st}")
        save(f"{KIT}/icon/svg/{name}.svg", big)
        sm = icon_svg(st, var, pad=0.06, title=f"VIZ {st} (small sizes)", small=True)
        save(f"{KIT}/icon/svg-small/{name}-small.svg", sm)
        for px in SIZES:
            src = sm if px <= 48 else big
            mkdir(f"{KIT}/icon/png/{px}"); to_png(src, px, px, f"{KIT}/icon/png/{px}/{name}.png")
# ================= lockups/
LW = {"horizontal": [2000, 1000, 500], "vertical": [1200, 600, 300]}
for kind in LW:
    for var in VAR:
        s, vb = lockup_svg(kind, var, title="VIZ")
        name = f"viz-lockup-{kind}-{var}"; save(f"{KIT}/lockups/svg/{name}.svg", s)
        for w in LW[kind]:
            h = int(round(w * vb[3] / vb[2])); mkdir(f"{KIT}/lockups/png/{w}w"); to_png(s, w, h, f"{KIT}/lockups/png/{w}w/{name}.png")
# ================= favicon/
FV = f"{KIT}/favicon"; mkdir(FV)
def tile_svg(S, bgcol, body, pad, radius=0.0, small=False, scale_to=None, full=False):
    """square tile of size S (viewBox 0 0 S S). mark scaled by pad, or by safe-circle (scale_to = fraction of S for RMAX)."""
    sc = (S * scale_to / RMAX) if scale_to else S * (1 - 2 * pad) / max(MW, MH)
    inner = place(mark_paths("proved", body, small=small), MCX, MCY, sc, S / 2, S / 2)
    rect = f'<rect width="{S}" height="{S}" rx="{S*radius:.1f}" fill="{bgcol}"/>' if bgcol else ""
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {S} {S}" width="{S}" height="{S}"><title>VIZ</title>{rect}{inner}</svg>'
# favicon.svg: transparent, adapts to light/dark tabs (small-size master)
S = 1024; sc = S * (1 - 2 * 0.04) / max(MW, MH)
paths = mark_paths("proved", "@@B@@", small=True).replace('fill="@@B@@"', 'class="b"')
fav = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="32" height="32"><title>VIZ</title>'
       f'<style>.b{{fill:{INK}}}@media (prefers-color-scheme:dark){{.b{{fill:{PAPER}}}}}</style>' + place(paths, MCX, MCY, sc, 512, 512) + '</svg>')
fav = fav.replace('fill="#08917F" fill-rule', 'fill="#08917F" fill-rule')
save(f"{FV}/favicon.svg", fav)
# favicon.ico: ink rounded tile + paper mark (works on any tab colour), small-size master
ico_imgs = {}
for px in (16, 32, 48):
    t = tile_svg(1024, INK, PAPER, 0.12, radius=0.20, small=True)
    ico_imgs[px] = to_png(t, px, px, f"{FV}/favicon-{px}x{px}.png")
def write_ico(path, imgs):
    datas = []
    for px, im in imgs.items():
        b = io.BytesIO(); im.save(b, "PNG"); datas.append((px, b.getvalue()))
    out = struct.pack("<HHH", 0, 1, len(datas)); off = 6 + 16 * len(datas); body = b""
    for px, d in datas:
        out += struct.pack("<BBBBHHII", px, px, 0, 0, 1, 32, len(d), off + len(body)); body += d
    open(path, "wb").write(out + body)
write_ico(f"{FV}/favicon.ico", ico_imgs)
# apple-touch-icon 180 (full-bleed ink; iOS rounds it)
to_png(tile_svg(1024, INK, PAPER, 0.17), 180, 180, f"{FV}/apple-touch-icon.png")
# android-chrome 192/512 (rounded ink tile on transparent)
for px in (192, 512): to_png(tile_svg(1024, INK, PAPER, 0.17, radius=0.22), px, px, f"{FV}/android-chrome-{px}x{px}.png")
# maskable: full bleed, whole mark inside the 40% safe-zone circle
mk = tile_svg(1024, INK, PAPER, 0, scale_to=0.38)
save(f"{FV}/maskable-icon.svg", mk)
for px in (192, 512): to_png(mk, px, px, f"{FV}/maskable-icon-{px}x{px}.png")
save(f"{FV}/safari-pinned-tab.svg", icon_svg("proved", "mono-black", pad=0.06, small=True))
save(f"{FV}/site.webmanifest", json.dumps({
    "name": "VIZ", "short_name": "VIZ", "description": "viz check — the check that sees",
    "icons": [
        {"src": "/android-chrome-192x192.png", "sizes": "192x192", "type": "image/png", "purpose": "any"},
        {"src": "/android-chrome-512x512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"},
        {"src": "/maskable-icon-192x192.png", "sizes": "192x192", "type": "image/png", "purpose": "maskable"},
        {"src": "/maskable-icon-512x512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable"}],
    "theme_color": INK, "background_color": PAPER, "display": "standalone"}, indent=2) + "\n")
save(f"{FV}/head-snippet.html", f'''<!-- VIZ favicons: copy the files in this folder to the site root -->
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="mask-icon" href="/safari-pinned-tab.svg" color="{GREEN}">
<link rel="manifest" href="/site.webmanifest">
<meta name="theme-color" content="{INK}">
''')
# ================= social/
SO = f"{KIT}/social"; mkdir(SO)
for mode, bgc, body in (("dark", INK, PAPER), ("light", PAPER, INK)):
    av = tile_svg(1024, bgc, body, 0, scale_to=0.40)    # whole mark inside a centred circle -> survives circular crop (X, GitHub)
    save(f"{SO}/viz-avatar-{mode}.svg", av)
    to_png(av, 1024, 1024, f"{SO}/viz-avatar-{mode}-1024.png"); to_png(av, 400, 400, f"{SO}/viz-avatar-{mode}-400.png")
TAG = "the check that sees"
td, (a0, b0, a1, b1) = MD.path(TAG, tracking=0)
for mode, bgc, body in (("light", PAPER, INK), ("dark", INK, PAPER)):
    OW, OH = 1200, 630
    sc = 0.40; mw, mh = MW * sc, MH * sc
    gx = 150; mx0 = gx; my0 = (OH - mh) / 2 - 10
    mark = place(mark_paths("proved", body), MCX, MCY, sc, mx0 + mw / 2, my0 + mh / 2)
    ts = 170 / TH; tx0 = mx0 + mw + 70
    tgs = 36 / (b1 - b0); blk = 170 + 46 + (b1 - b0) * tgs; by0 = my0 + mh / 2 - blk / 2
    word = f'<path transform="translate({f2(tx0 - TX0*ts)} {f2(by0 - TY0*ts)}) scale({ts:.5f})" fill="{body}" d="{WORD_D}"/>'
    tag = f'<path transform="translate({f2(tx0 - a0*tgs)} {f2(by0 + 170 + 46 - b0*tgs)}) scale({tgs:.5f})" fill="{GREEN}" d="{td}"/>'
    og = svg_doc((0, 0, OW, OH), mark + word + tag, "VIZ — " + TAG, bg=bgc)
    save(f"{SO}/viz-og-{mode}.svg", og); to_png(og, 1200, 630, f"{SO}/viz-og-{mode}-1200x630.png")
# fonts used (OFL)
import shutil; shutil.copy(SG_VF, f"{KIT}/fonts/SpaceGrotesk-VF.ttf")
if os.path.exists(FD + "/OFL.txt"): shutil.copy(FD + "/OFL.txt", f"{KIT}/fonts/OFL.txt")
print("built")

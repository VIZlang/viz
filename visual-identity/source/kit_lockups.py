from kit_lib import *
CLEAR = 2 * EYE_D   # clear space = 2x (x = eye diameter)
WORD_D, (TX0, TY0, TX1, TY1) = SB.path("viz", tracking=-6)
TW, TH = TX1 - TX0, TY1 - TY0
def lockup_geom(kind):
    """returns dict: mark scale/origin and text scale/origin in a local coord system with mark top-left at (0,0)"""
    if kind == "horizontal":
        s = 1.0; ts = (0.50 * MH) / TH; gap = 0.20 * MH
        tw = TW * ts; th = TH * ts
        # mark occupies x 0..MW, y 0..MH ; text sits right, optically centred on the skull (+0.06H)
        tx = MW + gap; ty = MH / 2 + 0.06 * MH - th / 2
        W_, H_ = MW + gap + tw, MH
        return dict(ts=ts, mx=0, my=0, tx=tx, ty=ty, W=W_, H=H_, mcx=MW / 2)
    ts = (0.74 * MW) / TW; gap = 0.16 * MH; th = TH * ts; tw = TW * ts
    return dict(ts=ts, mx=0, my=0, tx=(MW - tw) / 2, ty=MH + gap, W=MW, H=MH + gap + th, mcx=MW / 2)
def lockup_svg(kind, var, small=False, title="VIZ"):
    bg, body, mono = VAR[var]; g = lockup_geom(kind); pad = CLEAR
    inner = place(mark_paths("proved", body, mono=mono, small=small), MCX, MCY, 1.0, g["mx"] + MW / 2, g["my"] + MH / 2)
    txt = f'<path transform="translate({f2(g["tx"] - TX0 * g["ts"])} {f2(g["ty"] - TY0 * g["ts"])}) scale({g["ts"]:.5f})" fill="{body}" d="{WORD_D}"/>'
    import math
    vw = math.ceil(g["W"] + 2 * pad); vh = math.ceil(g["H"] + 2 * pad)
    vb = (-pad - (vw - (g["W"] + 2 * pad)) / 2, -pad - (vh - (g["H"] + 2 * pad)) / 2, vw, vh)
    return svg_doc(vb, inner + txt, title + " " + kind, bg=bg), vb

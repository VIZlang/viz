import sys, glob, os, json
from PIL import Image, ImageDraw, ImageFont
def font(sz):
    for p in ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf"]:
        if os.path.exists(p): return ImageFont.truetype(p, sz)
    return ImageFont.load_default()
def sheet(files, out, cols, tile, labels=None, bg=(245,247,250)):
    rows = (len(files) + cols - 1) // cols
    pad, lab = 10, 26
    W = cols * (tile + pad) + pad; H = rows * (tile + lab + pad) + pad
    im = Image.new("RGB", (W, H), (225, 229, 235)); d = ImageDraw.Draw(im); f = font(16)
    for i, fn in enumerate(files):
        r, c = divmod(i, cols); x = pad + c * (tile + pad); y = pad + r * (tile + lab + pad)
        t = Image.open(fn).convert("RGB").resize((tile, tile), Image.LANCZOS)
        im.paste(t, (x, y + lab))
        d.text((x + 2, y + 3), (labels[i] if labels else os.path.splitext(os.path.basename(fn))[0]), fill=(11, 20, 38), font=f)
    im.save(out); print(out, im.size)
if __name__ == "__main__":
    d = "/workspace/logo-ia/r1"
    def files(prefixes):
        fs = []
        for p in prefixes: fs += sorted(glob.glob(f"{d}/{p}_*.png") + glob.glob(f"{d}/{p}_*.jpg"))
        return fs
    os.makedirs(d + "/sheets", exist_ok=True)
    sheet(files(["A1","A2","A3"]), d + "/sheets/dirA.png", 4, 400)
    sheet(files(["B1","B2","B3"]), d + "/sheets/dirB.png", 4, 400)
    sheet(files(["C1","D1","E1"]), d + "/sheets/dirCDE.png", 5, 360)

"""Draws the Windows installer's pictures from scenes.html.

Run it after changing scenes.js or scenes.css in src/install, and commit what it
writes. For each Windows scaling step that's a sheet for installing, a sheet for
removing and a photo. scenes.nsh tells installer.nsi how far down its sheet each
scene is and what it says, and hark.ttf is the headline font. Needs Google
Chrome, Pillow and fontTools.
"""
import html, json, re, subprocess, sys, tempfile
from pathlib import Path
from fontTools.ttLib import TTFont
from PIL import Image

HERE = Path(__file__).resolve().parent
PAGE = (HERE / "scenes.html").as_uri()


def chrome(*args):
    return subprocess.run(
        ["google-chrome", "--headless", "--no-sandbox", "--hide-scrollbars", "--disable-lcd-text",
         "--allow-file-access-from-files", "--virtual-time-budget=4000", *args, PAGE],
        check=True, capture_output=True, text=True,
    ).stdout


says = dict(json.loads(html.unescape(re.search(r"<title>(.*?)</title>", chrome("--dump-dom"), re.S).group(1))))
names = list(says)
photo = names[-1]
sheets = {
    "install": [n for n in names[:-1] if not n.startswith("REMOVE")],
    "remove": ["REMOVE", "REMOVED", "OPEN", "STILL_OPEN"],
}
lines = ["; Written by render.py"]
for sheet, prefix in (("install", "SCENE"), ("remove", "UNSCENE")):
    lines += [f"!define {prefix}_{n} {i}" for i, n in enumerate(sheets[sheet])]
lines.append(f"!define SCENE_{photo} -1")
# Puts the words of the scene numbered $R0 in $R1.
for sheet, prefix in (("install", "SCENE"), ("remove", "UNSCENE")):
    lines += [f"!macro {prefix}_WORDS", '  StrCpy $R1 ""']
    for n in sheets[sheet] + [photo] * (sheet == "install"):
        lines += [f"  ${{If}} $R0 = ${{{prefix}_{n}}}", f'    StrCpy $R1 "{says[n]}"', "  ${EndIf}"]
    lines.append("!macroend")
(HERE / "scenes.nsh").write_text("\n".join([*lines, ""]))

font = TTFont(HERE / "../../../node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff")
font.flavor = None
font.save(HERE / "hark.ttf")

for scale in map(int, sys.argv[1:] or [100, 125, 150, 175, 200]):
    w, h = 680 * scale // 100, 272 * scale // 100
    with tempfile.TemporaryDirectory() as tmp:
        shot = Path(tmp) / "all.png"
        # Chrome keeps some of the window's height for itself.
        chrome(f"--force-device-scale-factor={scale / 100}", f"--window-size=680,{272 * len(names) + 300}", f"--screenshot={shot}")
        page = Image.open(shot).convert("RGB")

    def scene(name):
        top = names.index(name) * h
        return page.crop((0, top, w, top + h))

    for sheet, wanted in sheets.items():
        out = Image.new("RGB", (w, h * len(wanted)))
        for i, name in enumerate(wanted):
            out.paste(scene(name), (0, i * h))
        out.quantize(256, dither=Image.Dither.NONE).save(HERE / f"{sheet}-{scale}.png", optimize=True)
    scene(photo).save(HERE / f"slides-{scale}.jpg", quality=90, subsampling=0, optimize=True)

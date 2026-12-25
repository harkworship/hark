"""Draws background.tiff, the picture in the Mac disk image, from background.html.

It holds the picture twice, for ordinary and for Retina screens. Run it after
changing the page. Needs Google Chrome and Pillow.
"""
import subprocess, tempfile
from pathlib import Path
from PIL import Image

HERE = Path(__file__).resolve().parent
WIDTH, HEIGHT = 680, 440
pictures = []
for scale in (1, 2):
    with tempfile.TemporaryDirectory() as tmp:
        shot = Path(tmp) / "shot.png"
        subprocess.run(
            ["google-chrome", "--headless", "--no-sandbox", "--hide-scrollbars", "--disable-lcd-text",
             "--allow-file-access-from-files", "--virtual-time-budget=4000", f"--force-device-scale-factor={scale}",
             # Chrome keeps some of the window's height for itself.
             f"--window-size={WIDTH},{HEIGHT + 200}", f"--screenshot={shot}", (HERE / "background.html").as_uri()],
            check=True, capture_output=True,
        )
        picture = Image.open(shot).convert("RGB").crop((0, 0, WIDTH * scale, HEIGHT * scale))
    picture.encoderinfo = {"dpi": (72 * scale, 72 * scale), "compression": "tiff_lzw"}
    pictures.append(picture)
pictures[0].save(HERE / "background.tiff", save_all=True, append_images=pictures[1:], dpi=(72, 72), compression="tiff_lzw")

#!/usr/bin/env python3
"""Shrinks presetShapeDefinitions.xml into src/presets.xml.

Usage: compact_presets.py presetShapeDefinitions.xml > src/presets.xml

Source: ECMA-376 Part 1, Annex D, as shipped in LibreOffice core
(oox/source/drawingml/customshapes/presetShapeDefinitions.xml). Keeps each
shape's avLst, gdLst, pathLst and text rectangle. Drops the connection sites
and drag handles, which the converter doesn't use.
"""
import re
import sys
import xml.etree.ElementTree as ET

src = open(sys.argv[1], encoding="utf-8").read()
src = re.sub(r' xmlns="[^"]*"', "", src)
root = ET.fromstring(src)
out = ["<p>"]
for shape in root:
    out.append(f"<{shape.tag}>")
    for part in shape:
        if part.tag in ("avLst", "gdLst", "pathLst", "rect"):
            out.append(ET.tostring(part, encoding="unicode", short_empty_elements=True))
    out.append(f"</{shape.tag}>")
out.append("</p>")
text = "".join(out)
text = re.sub(r">\s+<", "><", text)
text = re.sub(r"\s*/>", "/>", text)
sys.stdout.write(text)

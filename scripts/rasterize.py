#!/usr/bin/env python3
"""Turn docs/images/*.svg into 2x PNGs for the README (needs: pip install cairosvg)."""
import pathlib, sys
import cairosvg

root = pathlib.Path(__file__).resolve().parent.parent / "docs" / "images"
for svg in sorted(root.glob("*.svg")):
    png = svg.with_suffix(".png")
    cairosvg.svg2png(url=str(svg), write_to=str(png), scale=2)
    print("wrote", png.name)

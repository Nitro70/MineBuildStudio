"""Writes a small cottage as an MineBuild Studio autosave, for screenshots and trying the app out.

    python tools/demo_structure.py <data dir>      (then run the app with --data <data dir>)
"""
import json
import os
import sys

cells = {}


def put(x, y, z, block):
    cells[(x, y, z)] = block


def box(x0, y0, z0, x1, y1, z1, block):
    for y in range(y0, y1 + 1):
        for z in range(z0, z1 + 1):
            for x in range(x0, x1 + 1):
                put(x, y, z, block)


# ground, a path to the door, flowers
box(-10, -1, -18, 10, -1, 2, "grass_block")
for z in range(-4, 3):
    put(0, -1, z, "dirt_path")
for x, z, f in [(-3, -2, "poppy"), (-2, -3, "dandelion"), (2, -2, "cornflower"), (3, -3, "oxeye_daisy"),
                (-6, -2, "allium"), (6, -1, "azure_bluet"), (-8, -6, "short_grass"), (8, -12, "short_grass")]:
    put(x, 0, z, f)

# the cottage: cobblestone base, log corners, plank walls, windows, a door
X0, X1, Z0, Z1 = -4, 4, -11, -5
box(X0, 0, Z0, X1, 0, Z1, "cobblestone")
for y in range(1, 5):
    for x in range(X0, X1 + 1):
        for z in range(Z0, Z1 + 1):
            edge_x, edge_z = x in (X0, X1), z in (Z0, Z1)
            if edge_x and edge_z:
                put(x, y, z, "oak_log[axis=y]")
            elif edge_x or edge_z:
                put(x, y, z, "oak_planks")
for x in (-3, -2, 2, 3):
    for y in (2, 3):
        put(x, y, Z1, "glass_pane")
        put(x, y, Z0, "glass_pane")
for z in (-9, -7):
    for y in (2, 3):
        put(X0, y, z, "glass_pane")
        put(X1, y, z, "glass_pane")
put(0, 1, Z1, "oak_door[facing=south,half=lower]")
put(0, 2, Z1, "oak_door[facing=south,half=upper]")
put(-1, 3, Z1 + 1, "lantern")
box(X0, 5, Z0, X1, 5, Z1, "spruce_planks")
for x in range(X0 + 1, X1):
    for z in range(Z0 + 1, Z1):
        cells.pop((x, 5, z), None)

# roof: stairs both ways up to a slab ridge, plank gables
for i, (zs, zn) in enumerate([(-4, -12), (-5, -11), (-6, -10), (-7, -9)]):
    y = 5 + i
    for x in range(X0 - 1, X1 + 2):
        put(x, y, zs, "spruce_stairs[facing=north,half=bottom]")
        put(x, y, zn, "spruce_stairs[facing=south,half=bottom]")
for x in range(X0 - 1, X1 + 2):
    put(x, 9, -8, "spruce_slab[type=bottom]")
for gx in (X0, X1):
    for y, zs, zn in [(6, -6, -10), (7, -7, -9), (8, -8, -8)]:
        for z in range(zn, zs + 1):
            put(gx, y, z, "spruce_planks")

# chimney
box(3, 1, -10, 3, 10, -10, "cobblestone")

# a fence garden and a tree
for x in range(-9, -5):
    put(x, 0, -14, "oak_fence")
    put(x, 0, -9, "oak_fence")
for z in range(-13, -9):
    put(-9, 0, z, "oak_fence")
put(-6, 0, -13, "oak_fence")
for x in range(-8, -6):
    for z in range(-13, -10):
        put(x, -1, z, "farmland[moisture=7]")
        put(x, 0, z, "wheat[age=7]")
box(7, 0, -8, 7, 4, -8, "oak_log[axis=y]")
for x in range(5, 10):
    for z in range(-10, -5):
        for y in range(4, 7):
            if abs(x - 7) + abs(z + 8) + abs(y - 5) <= 3 and (x, y, z) not in cells:
                put(x, y, z, "oak_leaves[persistent=true]")
put(-2, 0, -3, "lantern")

palette, index, flat = [], {}, []
for (x, y, z), b in sorted(cells.items()):
    if b not in index:
        index[b] = len(palette)
        palette.append(b)
    flat += [x, y, z, index[b]]
xs, ys, zs = zip(*cells)
data = {
    "format": "minebuild-studio", "version": 1, "name": "Cottage",
    "info": {"blocks": len(cells), "size": [max(xs) - min(xs) + 1, max(ys) - min(ys) + 1, max(zs) - min(zs) + 1]},
    "marker": [0, 0, 0], "palette": palette, "cells": flat, "session": {"savedName": None, "saved": True},
}
out = sys.argv[1] if len(sys.argv) > 1 else "."
os.makedirs(out, exist_ok=True)
with open(os.path.join(out, "autosave.mbs.json"), "w", encoding="utf-8") as f:
    json.dump(data, f)
print(f"{len(cells)} blocks, {len(palette)} block states -> {os.path.join(out, 'autosave.mbs.json')}")

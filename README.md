# MineBuild Studio

A 3D block editor for Minecraft structures. Build in the app the way you build in Trailmakers: click to
place, drag to fill whole floors and walls, hold a key and use the arrows to draw, copy and paste, turn
and mirror. Then press **Create** and the structure is built in your Minecraft world where you stand,
turned to face the way you look, or export it as a schematic for WorldEdit, Litematica or a structure
block. Schematics from those tools open in the app too.

Up to 0.1.0 it was called AIBuild Studio.

It talks to the game through the [AIBuild](https://github.com/Nitro70/aibuild) mod's MCP port, so the
mod must be installed and the game open. It works on a server without the mod too (AIBuild then
builds with `/setblock` and `/fill`, which needs operator).

Block models, textures and names are read from **your own** Minecraft client jar the first time the app
starts. Nothing from Minecraft is shipped with the app.

![MineBuild Studio with a small cottage](docs/screenshot.png)

**Status (0.3.0):** tested against a stand-in for AIBuild's MCP port (`tools/fake_mcp.py`) and with the
real window in an off-screen self-test; the tests have not run against a real game. The exported schematics were
checked by decoding them again, not yet by loading them in WorldEdit, Litematica or the game. Opening was
tested with real WorldEdit files and with the app's own exports. Reports
welcome.

## Download

Get `MineBuildStudio.exe` from the [Releases](https://github.com/Nitro70/MineBuildStudio/releases) page and
run it. It is one self-contained file: no install, no admin rights. Windows SmartScreen may warn the
first time because the exe is not signed.

## Requirements

- Windows 10 or 11 with the Microsoft Edge WebView2 Runtime (built into Windows 11).
- Minecraft Java with the [AIBuild](https://github.com/Nitro70/aibuild) mod, [0.4.0](https://github.com/Nitro70/aibuild/releases/tag/v0.4.0) or newer (the version with the MCP port).
- The official launcher's `versions` folder, Prism, Modrinth or CurseForge on this PC, so the app can find
  a client jar. Any other jar can be picked in Settings.

## Building in the app

| Do this | To |
|---|---|
| Left click | place a block (or use the current tool) |
| Left drag | fill an area; `↑` `↓` or the wheel while dragging makes it taller |
| Right click | remove a block |
| Right drag / middle drag | turn / pan the camera; `W` `A` `S` `D` `Q` `E` fly |
| Middle click or `Alt` + click | pick the block under the mouse |
| `B` `X` `G` `V` `I` | Build, Erase, Paint, Select, Pick |
| `R` / `F` | turn the block / upside down, other half, other axis |
| `1` to `9` | hotbar slots (drag a block from the list onto a slot) |
| Arrows, `PgUp`, `PgDn` | move the yellow keyboard cursor |
| Hold `Space` + arrows | lay blocks as the cursor moves |
| Hold `Shift` + arrows | stretch a box, then `Enter` fills it, `Del` clears it |
| `Ctrl` + drag or click (Select tool) | add another box to the selection |
| `Shift` + click (Select tool) | select everything from the last block you clicked to this one |
| `Ctrl` + `Shift` + click (Select tool) | add that range as another box |
| `Ctrl+C` `Ctrl+X` `Ctrl+V` | copy, cut, paste (click to place as many copies as you like) |
| `Ctrl` + arrows | move the selected blocks |
| `[` `]` `\` | cut layers away to see inside |
| `Ctrl+Z` `Ctrl+Y` | undo, redo |
| `Ctrl+S` `Ctrl+O` `Ctrl+N` | save, open, new |
| `Ctrl+Enter` | Create in game |
| `Ctrl+E` | export a schematic (the selection, if there is one) |
| `Ctrl+Shift+O`, or drop a file on the window | open a `.schem`, `.litematic` or `.nbt` |
| `H` | all controls |

Blocks face the way you would expect when placed: stairs climb away from the camera, furnaces and chests
face you, logs follow the face you click, torches and signs go on walls, doors and beds bring their other
half. Fences, walls, panes, redstone dust and stair corners join up the way the game will join them.
Every property can also be fixed by hand in the block settings under the block list.

The **Shapes** panel makes boxes, spheres, domes, cylinders, cones, pyramids, arches and rings out of the
chosen block; you then click to place them like a paste.

## Create in game

The blue figure in the view is you. With **Where I stand** the figure's cell goes where your feet are;
with **Where I look** it goes on the block your crosshair points at. With **Turn it to face my direction**
on, the figure's arrow becomes the way you are looking in the game.

- **Clear the space first** empties the structure's whole box (terrain, trees) before building.
- **Speed** 0 builds as fast as the game allows; a number paces it in blocks per tick.
- Big structures are sent in parts that fit AIBuild's limit per build (250,000 blocks by default).
- **Undo last create** puts back what the last Create replaced; **Stop building** cancels a slow build.

## Export a schematic

**Export** in the top bar (or `Ctrl+E`) saves the whole structure or just the selection as:

| Format | For | Load it with |
|---|---|---|
| `.schem` (Sponge schematic v2) | WorldEdit, FastAsyncWorldEdit, Axiom | `//schem load NAME`, then `//paste`. It lands where Create would put it, without the turn; add `-a` to skip the air |
| `.litematic` (version 7) | Litematica | its schematic browser; the file carries a small picture of the build |
| `.nbt` (structure file) | structure blocks and `/place template`, no mods | put it in a world's `generated\minecraft\structures` folder, then `/place template minecraft:NAME` (a structure block loads up to 48 × 48 × 48) |

The Save As dialog starts in WorldEdit's or Litematica's own schematics folder when your game has one.
Fences, panes, walls, redstone and stair corners are saved already joined, the way they look in the app.
Files are marked with the data version of the Minecraft jar the app reads.

## Open a schematic

**Open a file** (in the Open window, `Ctrl+Shift+O`, or drop the file on the app) reads:

- `.schem` from WorldEdit, FastAsyncWorldEdit or Axiom (Sponge versions 1, 2 and 3). It is placed where
  WorldEdit would paste it from you.
- `.litematic` from Litematica, every region of it.
- `.nbt` structure files.
- A MineBuild Studio structure (`.mbs.json`) from anywhere.

Files without a position of their own (`.litematic`, `.nbt`) go just in front of the blue figure. If a
structure is already open, you choose between opening the file on its own and pasting it in.

Only the blocks come in: what is inside them (chest items, sign text) and entities are left out, and the
app says how many. Blocks Minecraft has renamed since the file was made (`chain`, `grass`, `grass_path`,
`sign`) come in under their new names; blocks this version does not have at all are kept as
placeholders. Old MCEdit `.schematic` files from before 1.13 store blocks as numbers and cannot be opened;
load one with WorldEdit and `//schem save` it to get a `.schem`.

## Files

| What | Where |
|---|---|
| Saved structures (`.mbs.json` plus a picture) | `Documents\MineBuild Studio` |
| Exports when there is no better folder | `Documents\MineBuild Studio\Exports` |
| Settings, autosave, the block bundle from your jar | `%LOCALAPPDATA%\MineBuildStudio` |

The open structure is autosaved a moment after every change and comes back when the app starts.

Coming from AIBuild Studio 0.1.0: the first start copies your settings, autosave and saved structures from
`%LOCALAPPDATA%\AIBuildStudio` and `Documents\AIBuild Studio`. The old folders are left as they are, so
delete them yourself once you are happy.

## Building from source

```powershell
dotnet publish src/MineBuildStudio/MineBuildStudio.csproj -c Release -r win-x64 --self-contained true -o bin/publish -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -p:ContinuousIntegrationBuild=true
```

Test switches: `--headless --ui-port N` serves the page with no window (open it in a browser),
`--selftest` opens the real window off-screen and writes `selftest.txt`, `--data DIR` keeps every file in
`DIR`, `--www DIR` serves the page from disk, `--mcp URL` points at another MCP address for one run.
`--screenshot FILE` saves a picture of the real window, taken off-screen. `--old DIR` tests the copy from
AIBuild Studio with `DIR\AIBuildStudio` and `DIR\AIBuild Studio` standing in for the old folders.
`tools/fake_mcp.py` is a stand-in for the mod's port, for testing Create without the game, and
`tools/demo_structure.py DIR` writes a small cottage as the autosave in `DIR` (use with `--data DIR`).

## Licence

MIT, see [LICENSE](LICENSE). three.js and the other parts it is built on are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Minecraft's models and textures stay on your PC and
belong to Mojang; this project is not affiliated with Mojang or Microsoft.

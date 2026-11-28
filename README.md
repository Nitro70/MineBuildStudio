# AIBuild Studio

A 3D block editor for Minecraft structures. Build in the app the way you build in Trailmakers: click to
place, drag to fill whole floors and walls, hold a key and use the arrows to draw, copy and paste, turn
and mirror. Then press **Create** and the structure is built in your Minecraft world where you stand,
turned to face the way you look.

It talks to the game through the [AIBuild](https://github.com/Nitro70/aibuild) mod's MCP port, so the
mod must be installed and the game open. It works on a server without the mod too (AIBuild then
builds with `/setblock` and `/fill`, which needs operator).

Block models, textures and names are read from **your own** Minecraft client jar the first time the app
starts. Nothing from Minecraft is shipped with the app.

![AIBuild Studio with a small cottage](docs/screenshot.png)

**Status (0.1.0):** tested against a stand-in for AIBuild's MCP port (`tools/fake_mcp.py`) and with the
real window in an off-screen self-test, but not yet used with a running game. Reports welcome.

## Download

Get `AIBuildStudio.exe` from the [Releases](https://github.com/Nitro70/aibuild-studio/releases) page and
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
| `Ctrl+C` `Ctrl+X` `Ctrl+V` | copy, cut, paste (click to place as many copies as you like) |
| `Ctrl` + arrows | move the selected blocks |
| `[` `]` `\` | cut layers away to see inside |
| `Ctrl+Z` `Ctrl+Y` | undo, redo |
| `Ctrl+S` `Ctrl+O` `Ctrl+N` | save, open, new |
| `Ctrl+Enter` | Create in game |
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

## Files

| What | Where |
|---|---|
| Saved structures (`.aibs.json` plus a picture) | `Documents\AIBuild Studio` |
| Settings, autosave, the block bundle from your jar | `%LOCALAPPDATA%\AIBuildStudio` |

The open structure is autosaved a moment after every change and comes back when the app starts.

## Building from source

```powershell
dotnet publish src/AIBuildStudio/AIBuildStudio.csproj -c Release -r win-x64 --self-contained true -o bin/publish -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:EnableCompressionInSingleFile=true -p:DebugType=none -p:ContinuousIntegrationBuild=true
```

Test switches: `--headless --ui-port N` serves the page with no window (open it in a browser),
`--selftest` opens the real window off-screen and writes `selftest.txt`, `--data DIR` keeps every file in
`DIR`, `--www DIR` serves the page from disk, `--mcp URL` points at another MCP address for one run.
`--screenshot FILE` saves a picture of the real window, taken off-screen.
`tools/fake_mcp.py` is a stand-in for the mod's port, for testing Create without the game, and
`tools/demo_structure.py DIR` writes a small cottage as the autosave in `DIR` (use with `--data DIR`).

## Licence

MIT, see [LICENSE](LICENSE). three.js and the other parts it is built on are listed in
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Minecraft's models and textures stay on your PC and
belong to Mojang; this project is not affiliated with Mojang or Microsoft.

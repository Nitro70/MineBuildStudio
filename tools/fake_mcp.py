"""A stand-in for the AIBuild mod's MCP port, for testing Create without the game.

Answers get_status like the mod does (player at 100, 64, 200 facing east), checks every build call
the way the mod would (blocks, origin, box fields, the block limit) and logs it as JSON lines.

    python tools/fake_mcp.py --port 25599 --log calls.jsonl
"""
import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

STATUS = """Game: multiplayer on 192.0.2.10, which does not run AIBuild, so blocks go in as /setblock and /fill commands (needs operator). Only the chunks near the player can be read.
Player: tester in minecraft:overworld at 100.4, 64.0, 200.7 (standing in block 100,64,200), creative
Facing: east (yaw -90, pitch 20; pitch above 0 is looking down)
Looking at: minecraft:grass_block at 104,63,200 (up face, 4.1 blocks away). Something built there would start at 104,64,200.
Marks: none. The player makes them with /aibuild mark <name> while looking at a spot.
Time of day: 6000 (0 sunrise, 6000 noon, 12000 sunset, 18000 midnight), day 3
Building: idle
ai_build uses: Google Gemini, model gemini-flash-lite-latest
Limits per build: {max} blocks, 512 across."""


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=25599)
    ap.add_argument("--log", default="fake_mcp_calls.jsonl")
    ap.add_argument("--max", type=int, default=250000)
    args = ap.parse_args()
    undo_depth = []

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_GET(self):
            self.send_response(405)
            self.end_headers()

        def do_POST(self):
            if self.path != "/mcp":
                self.send_response(404)
                self.end_headers()
                return
            body = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))))
            name = body["params"]["name"]
            a = body["params"].get("arguments") or {}
            text, err = "", False
            if name == "get_status":
                text = STATUS.format(max=args.max)
            elif name == "build":
                blocks = a.get("blocks") or []
                total = 0
                problems = []
                for i, b in enumerate(blocks):
                    if not isinstance(b.get("block"), str) or not all(isinstance(b.get(k), int) for k in "xyz"):
                        problems.append(f"entry {i} needs block, x, y and z")
                        continue
                    x2, y2, z2 = b.get("x2", b["x"]), b.get("y2", b["y"]), b.get("z2", b["z"])
                    total += (abs(x2 - b["x"]) + 1) * (abs(y2 - b["y"]) + 1) * (abs(z2 - b["z"]) + 1)
                if not isinstance(a.get("origin"), dict):
                    problems.append("no origin")
                if total > args.max:
                    problems.append(f"That build is {total} blocks; the limit is {args.max}")
                if problems:
                    text, err = "Nothing was placed. " + "; ".join(problems), True
                else:
                    undo_depth.append(a.get("name"))
                    text = f"Built {a.get('name')}: {total} of {total} blocks placed, in 0.1 s. undo reverts it."
                with open(args.log, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"tool": "build", "args": a, "ok": not err}) + "\n")
            elif name == "undo":
                text = f"Undid {undo_depth.pop()}." if undo_depth else "Nothing to undo."
                with open(args.log, "a", encoding="utf-8") as f:
                    f.write(json.dumps({"tool": "undo"}) + "\n")
            elif name == "cancel":
                text = "Nothing is being built."
            else:
                text, err = f"unknown tool {name}", True
            out = json.dumps({"jsonrpc": "2.0", "id": body.get("id"),
                              "result": {"content": [{"type": "text", "text": text}], "isError": err}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)

    ThreadingHTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()

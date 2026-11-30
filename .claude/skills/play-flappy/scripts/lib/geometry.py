"""Screen-dependent numbers of the Flappy clone as a function of the display size.

Measured on the S22 (SM-S901B, 120 Hz) at 1080x2340, 720x1560 and 1080x1920 with `wm size`, and with `wm density 320`
(see references/game.md, "Other display sizes"): the world scales with the screen HEIGHT (bird, gaps, pipe speed, gravity, text),
the bird sits at a fixed fraction of the WIDTH, and pipe 0 is spawned a fixed fraction of the height beyond the right edge.
Density changes nothing. REF_* are the values at 1080x2340, the literals the injector, states.py and plan.py had before this
module existed: for_size(1080, 2340) returns exactly them (`uv run geometry.py --check` asserts it).
"""
import re
import sys

REF_W, REF_H = 1080, 2340
SPAWN_BEYOND_EDGE_REF = 487.2        # px at the reference size: pipe 0's centre is this far beyond the right edge at START (gives 2.132 s)
PIPE_SPEED_REF = 585.0               # px/s
PIPE_SPACING_S = 1.505               # s between pipes (881 px at the reference size)

# Config field -> instrumentation argument name (GameInjectorTest)
ARGS = {"x": "x", "y": "y", "titleX0": "title_x0", "titleX1": "title_x1", "titleY0": "title_y0", "titleY1": "title_y1",
        "overMin": "over_min", "startMin": "start_min", "panelX": "panel_x", "panelY": "panel_y", "birdX": "bird_x",
        "pipeY": "pipe_y", "pipeDx": "pipe_dx", "pipeXMin": "pipe_x_min", "pipeXMax": "pipe_x_max",
        "pipeSpeed": "pipe_speed", "pipeFirstS": "pipe_first_s", "pipeSpacingS": "pipe_spacing_s"}
DOUBLES = {"pipeSpeed", "pipeFirstS", "pipeSpacingS"}


def scales(w, h):
    """(s, kx): factor for lengths that follow the screen height, factor for x positions that follow the width."""
    return h / REF_H, w / REF_W


def for_size(w, h):
    """Config values (GamePlayer.Config field names) for a w x h display."""
    s, kx = scales(w, h)
    sy = lambda v: int(round(v * s))
    sx = lambda v: int(round(v * kx))
    speed = PIPE_SPEED_REF * s
    bird_x = 320 * kx
    first_s = (w + SPAWN_BEYOND_EDGE_REF * s - bird_x) / speed
    return {"x": sx(540), "y": sy(1200),
            "titleX0": sx(40), "titleX1": sx(1040), "titleY0": sy(380), "titleY1": sy(540),
            "overMin": int(round(400 * s * s)), "startMin": int(round(1500 * s * s)),     # white pixels in the band: text area follows s squared
            "panelX": sx(180), "panelY": sy(900),
            "birdX": sx(320), "pipeY": sy(100), "pipeDx": max(1, sy(30)), "pipeXMin": sx(60), "pipeXMax": sx(1020),
            "pipeSpeed": round(speed, 3), "pipeFirstS": round(first_s, 3), "pipeSpacingS": PIPE_SPACING_S}


def instrumentation_args(g):
    return {ARGS[k]: v for k, v in g.items()}


def java_assignments(g):
    """`cfg.field = value;` lines for the generated test (the x and y tap are set separately)."""
    out = []
    for k, v in g.items():
        if k in ("x", "y"):
            continue
        out.append(f"cfg.{k} = {float(v)!r};" if k in DOUBLES else f"cfg.{k} = {v};")
    return out


def parse_size(text):
    m = re.search(r"(\d+)x(\d+)$", text.strip())
    return (int(m.group(1)), int(m.group(2))) if m else None


def current_size():
    """The size planning code should assume: $FLAPPY_SIZE (WxH), else the connected phone's, else the reference."""
    import os
    if os.environ.get("FLAPPY_SIZE"):
        return parse_size(os.environ["FLAPPY_SIZE"])
    try:
        import cache
        return parse_size(cache.device_key()) or (REF_W, REF_H)
    except (SystemExit, OSError):
        return (REF_W, REF_H)


if __name__ == "__main__":
    if "--check" in sys.argv:
        old = {"x": 540, "y": 1200, "titleX0": 40, "titleX1": 1040, "titleY0": 380, "titleY1": 540, "overMin": 400, "startMin": 1500,
               "panelX": 180, "panelY": 900, "birdX": 320, "pipeY": 100, "pipeDx": 30, "pipeXMin": 60, "pipeXMax": 1020,
               "pipeSpeed": 585.0, "pipeFirstS": 2.132, "pipeSpacingS": 1.505}
        got = for_size(REF_W, REF_H)
        bad = {k: (old[k], got[k]) for k in old if old[k] != got[k]}
        assert not bad, f"geometry at the reference size differs from the original literals: {bad}"
        print("geometry.for_size(1080, 2340) equals the original literals")
    else:
        w, h = (int(x) for x in (sys.argv[1].split("x") if len(sys.argv) > 1 else (REF_W, REF_H)))
        for k, v in for_size(w, h).items():
            print(f"{k:13s} {v}")

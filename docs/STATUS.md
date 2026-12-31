# Where this project stands

**Last updated:** 2026-12-30, end of the first implementation session.
**Picking this up cold? Read `CLAUDE.md` first, then this file, then the board.**

```bash
gh issue list --state open                  # 21 open
gh issue list --state closed                # 4 done
gh pr list                                  # anything mid-flight
python3 scripts/issues.py                   # validates the board; must print "definitions valid"
npm run build && npm test && npm run lint   # must be green before you start
```

`main` is green: **70 tests passing**, CI green, deployable.

---

## Done (4 of 25)

| Issue | What landed | Commit |
|---|---|---|
| **FV-01** | CI (`build`/`test`/`lint` on PR + push to main), `CONTRIBUTING.md`, 50-stop perf fixture | `a9c1571` |
| **FV-05** | North-up camera; removed in-flight rotation **and** the dwell spin | `cc3df7d` |
| **FV-03** | Layer registry: `layers.ts` → six modules behind one interface; data-driven styling | `46e4de6` |
| **FV-02** | Four Zustand slices; React off the 60 Hz frame path | `1194129` |

Plus two fixes pushed straight to `main` outside the board:

- `60e63a3` — **MapLibre's worker was never shipped in production builds.** The request returned HTTP 200 with `Content-Type: text/html` (SPA fallback), so it never 404'd; the worker failed to parse and the route silently did not render while the basemap did. Fixed with an inline Vite plugin.
- `6a17efe` / `8eed329` — the concurrent-write checker described below.

### Results worth knowing

- **FV-02:** over 10 s of playback, `App` and `StopList` went from **1,204 renders each to 0**. Frame state lives in a ref with a 10 Hz republish channel; React never sees 60 Hz.
- **FV-03:** per-frame writes now skip when nothing changed — a whole dwell performs zero `setData` calls. Colour is carried in GeoJSON properties and read via `['get','color']`, so FV-07 changes *the property emitted*, not the layer graph.
- **FV-05:** four rotation sources, not the two the issue named. The outro was unwinding bearing across the final dwell and overview had a 12°/trip drift — both also violated "no rotation during a dwell".

---

## In flight when the session ended

Four agents were mid-task. **Each was asked to push its branch and open a draft PR describing exactly where it got to — check `gh pr list` first; those PR bodies are more current than this file.**

| Issue | Branch | Local worktree (same machine only) |
|---|---|---|
| **FV-04** compositor + deterministic encoder | `feat/fv-04-compositor-encoder` | `.claude/worktrees/agent-a9152de1fa03977f0` |
| **FV-07** route weight + per-leg colour | `feat/fv-07-route-weight-colour` | `.claude/worktrees/agent-a269bd8ecf26280e0` |
| **FV-08** arrival ring | `feat/fv-08-arrival-ring` | `.claude/worktrees/agent-ad0755246085f65ed` |
| **FV-18** trips, undo/redo, autosave | `feat/fv-18-trips-undo-autosave` | `.claude/worktrees/agent-a75895705e8a05b6a` |

Worktrees are `git worktree`s inside `.claude/worktrees/` (gitignored). If a branch never reached the remote, recover it there with `git -C <path> log` — but only on the original machine.

**FV-04 is the critical path.** It gates the in-canvas vehicle (FV-13), the whole HUD layer (FV-10 → FV-11) and all format work (FV-15 → FV-16 → FV-17). Verify it before anything else.

### Two things to check before trusting the in-flight work

1. **FV-07 and the palette.** `docs/SPEC.md` §3 holds a seven-hue route palette still marked *draft*. FV-07's owner was told to run the `dataviz` skill, validate it against satellite / dark-gray / light-gray grounds, and mark it final. **If §3 still says draft, the validation did not happen** — do not treat those hues as authoritative, because several later issues depend on that table.
2. **FV-04 and export duration.** The original exporter produced a **103.8-second file from a 9-second animation** (`captureStream(0)` stamps wall-clock time). An export is only verified when `ffprobe` confirms duration matches the timeline to within one frame. Container, codec and frame count are *not* sufficient — that exact mistake was made once already.

---

## Start here next

Dependencies are in `scripts/issues.py` and rendered on each issue. To see exactly what is dispatchable:

```bash
python3 -c "
import sys; sys.path.insert(0,'scripts')
from issues import ISSUES
merged={'FV-01','FV-02','FV-03','FV-05'}   # update as PRs land
for i in ISSUES:
    if i['fv'] not in merged and set(i['blocked_by']) <= merged:
        print(i['fv'], i['labels'][0], i['title'])
"
```

With the four in-flight branches merged, this opens up: **FV-06** (fps split), **FV-10** (HUD renderer), **FV-13** (in-canvas vehicle), **FV-09**, **FV-12**, **FV-19**, **FV-20**, **FV-21**, **FV-22**, **FV-23**.

---

## How work is coordinated — read before dispatching agents

**Agent lanes do not prevent merge conflicts.** A third of this board legitimately writes across a layer boundary, because a feature needs both its renderer and its store slice. Lanes assign primary responsibility and drive the review rotation; nothing more.

The rule that actually prevents conflicts is enforced in `scripts/issues.py`:

> **No two issues that can run at the same time may write the same file.**

"At the same time" means the dependency graph, *not* wave cohorts — work is dispatched the moment an issue's dependencies merge. `python3 scripts/issues.py` fails if any concurrent pair overlaps, with directory globs expanded. **This is a real check and it has caught real bugs**: nine collisions on first run, two more introduced by the fixes for those, and five more when the model was tightened — including FV-02 and FV-07 both writing `src/store/style.ts`, which was about to be dispatched concurrently.

When it fires, fix it by adding a `blocked_by` edge, or by splitting one issue onto its own file.

**Edit issue text in `scripts/issues.py` and re-run `scripts/bootstrap_issues.py`** — never in the GitHub web UI, or the two drift. The script is idempotent.

## Standing decisions

- **`main` is intentionally unprotected.** CI is advisory. Branch-per-issue plus a PR is the convention; a direct push is for unblocking everyone.
- **No cumulative-statistics outro.** The reference has one; the product owner declined it.
- **North-up by default**, proven from the reference footage, not assumed.
- Preview 24 fps, export 60 fps. No account, no server render. Music out of scope.
- `src/geo/greatCircle.ts` and `src/anim/timeline.ts` are the verified pure core — do not modify.

## Known loose ends

- `#5` is merged but its **UI pass was never done** — the camera is proven correct numerically, never frame-diffed against `multidevsample.mp4`. Every `needs-ui-pass` issue carries the same debt.
- `multidevsample.mp4` (the reference footage, 57 MB) is **gitignored and not on GitHub**. Ask the product owner for it; several UI passes need it.
- Three pre-existing `react(set-state-in-effect)` lint warnings, plus one added by FV-02 in `MapStage.tsx`. Warnings only, lint exits 0.
- FV-02 created `src/ui/SettingsPanel.tsx`, which FV-14 was originally scoped to create. FV-14 should extend it.
- FV-02 reported seeing a saved `durationSec` of 85 instead of 60 once, unreproducible. FV-18's owner was asked to look while rewriting persistence.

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

## Pushed but not merged — pick these up first

Four agents were stopped mid-task when the session ended. **All four branches are on the remote with a real commit.** Only FV-04 opened a PR; the other three are branches with no PR yet. None were reviewed by me, and each was interrupted during its own final verification, so treat the commit messages and PR bodies as claims to check rather than facts.

| Issue | Branch | PR | Merges into `main` | Files |
|---|---|---|---|---|
| **FV-04** compositor + deterministic encoder | `feat/fv-04-compositor-encoder` | [#31](../../pull/31) | ⚠️ **conflicts in `src/App.tsx`** | 14 |
| **FV-07** route weight + per-leg colour | `feat/fv-07-route-weight-colour` | none | clean | 6 |
| **FV-08** arrival ring | `feat/fv-08-arrival-ring` | none | clean | 7 |
| **FV-18** trips, undo/redo, autosave | `feat/fv-18-trips-undo-autosave` | none | clean | 17 |

### What to do with each

**FV-04 — do this one first.** It is the critical path: it gates the in-canvas vehicle (FV-13), the whole HUD layer (FV-10 → FV-11) and all format work (FV-15 → FV-16 → FV-17). It branched before FV-02 rewrote `App.tsx` down to 50 lines, so it conflicts there; rebase on `main` and resolve against the new store slices. Its PR body claims a real `ffprobe` run — a 30 s timeline at 30 fps producing exactly 900 frames and `duration=30.000000`, zero drift — and claims the watermark is present in a decoded mid-flight frame. **Re-verify both after the rebase**, because the conflict is in the file that wires the export surface.

It also reports a third source of preview/export disagreement, now fixed and written into `docs/SPEC.md` §1: MapLibre fades symbols over 300 ms of **wall clock** (`fadeDuration`, default 300), so two renders of the same timeline position hash differently where a label has just appeared. The map is now created with `fadeDuration: 0`. That is a genuinely useful finding — keep it.

**FV-07 — the palette question is resolved.** Contrary to the warning in the pinned handoff issue, this branch *did* run `dataviz`'s `validate_palette.js` over adjacent pairs including the 7→1 wrap, in both modes and against every ground, and pulled five sampled hues into the OKLCH lightness band (the reference's yellow at L 0.891 was out). `docs/SPEC.md` §3 on that branch is final, not draft. Merge this and the palette becomes authoritative for every later visual issue.

**FV-08 and FV-18 — unreviewed, merge cleanly.** FV-08's risk is whether the ring is genuinely a pure function of timeline position; scrub backwards through an arrival before trusting it. FV-18's risk is the `flightvis.trip.v1` migration — verify an existing single-trip save survives an upgrade before merging, because getting that wrong is data loss.

### Suggested order

1. Rebase and verify **FV-04**, then merge — everything downstream waits on it.
2. Merge **FV-07** (clean, palette validated), then **FV-08**, then **FV-18**.
3. Re-run `python3 scripts/issues.py` after each merge and recompute what is dispatchable.

Local worktrees, same machine only, if you need an agent's full working state: `.claude/worktrees/agent-*` (gitignored). `git worktree list` maps them to branches.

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

# Where this project stands

**Last updated:** 2026-12-30, second session (orchestrated).
**Picking this up cold? Read `CLAUDE.md` first, then this file, then the board.**

```bash
gh issue list --state open                  # 21 open
gh issue list --state closed                # 4 done
gh pr list                                  # anything mid-flight
python3 scripts/issues.py                   # validates the board; must print "definitions valid"
npm run build && npm test && npm run lint   # must be green before you start
```

`main` is green: **251 tests passing**, CI green, deployable.

---

## Done (16 of 29)

| Issue | What landed | PR |
|---|---|---|
| FV-01 | CI, `CONTRIBUTING.md`, 50-stop perf fixture | `a9c1571` |
| FV-05 | North-up camera | `cc3df7d` |
| FV-03 | Layer registry | #29 |
| FV-02 | Zustand slices; React off the 60 Hz path | #30 |
| FV-04 | Composite canvas + WebCodecs encoder; `raster-fade-duration: 0` | #31 |
| FV-07 | Per-leg colour, route weight scaled by height | #34 |
| FV-08 | Arrival ring (pass 2 **not** signed off → FV-29) | #33 |
| FV-18 | Trips, undo/redo, autosave; v1 upgrade verified | #35 |
| FV-12 | Place pills with flags (sprite + symbol layer) | #36 |
| FV-09 | Upcoming-route dotted line, default off | #41 |
| FV-19 | Drag/keyboard reorder, inline rename (dnd-kit). Per-leg duration override dropped — superseded by auto pacing | #37 |
| FV-06 | Preview 24 fps / export 60 fps | #43 |
| FV-10 | HUD element registry; preview now feeds HUD state (`MapStage.tsx`) | #42 |
| FV-14 | Settings panel ("More settings"); device prefs in `flightvis.prefs.v1` | #45 |
| FV-13 | Vehicle as in-canvas symbol layer; visible in exports | #48 |
| FV-27 | Auto pacing engine: T(d), f(t), no inter-flight dwells, continuous boundary zoom, `arrivalAgeMs` | #49 |
| — | UI pass 2, editor (FV-18/19): fixed self-referential CSS tokens | #44 |
| — | UI pass 2, map (FV-07/09/12 signed off; FV-08 not) | #46 |

## In flight

| Issue | Branch / worktree |
|---|---|
| FV-15 aspect + resolution presets (P0, also fixes sizes keyed to viewport rather than output height) | `feat/fv-15-aspect-presets`, `../fv-15` |
| FV-28 Auto/Manual control | `feat/fv-28-pacing-control`, `../fv-28` |
| FV-11 distance readout (keys on `arrivalAgeMs`) | `feat/fv-11-distance-readout`, `../fv-11` |
| FV-29 ring contrast, height-relative markers, label fade | `feat/fv-29-stop-markers`, `../fv-29` |

Unblocked and waiting: FV-26 (arcs, awaiting owner go-ahead), FV-20, FV-21, FV-23, FV-24.

## Board changes this session

- **FV-22 spike done** → recommendation on #22: custom WebGL arc layer (4 KB, globe-correct, depth-occluded) over deck.gl (347 KB gz, wrong arc shape). Spike branch `spike/fv-22-elevated-arcs`. Follow-up is **FV-26**.
- **FV-27 / FV-28 · Auto pacing**, requested by the product owner: per-flight `T(d)=1+2√(d/20000)` s clamped [1,3], eased `f(t)=0.5t+0.5(1−cos πt)/2`, no pauses between flights, total = sum. This is a sanctioned change to `timeline.ts` and `camera.ts` (recorded in `CLAUDE.md`).
- New edges: FV-26 after FV-09 and FV-27; FV-15 after FV-27 (both write `camera.ts`).

## Agent tooling

Real headless Chrome drives the app for verification: `playwright-core` with
`executablePath` pointed at `/Applications/Google Chrome.app` (WebGL works).
Do **not** symlink `node_modules` into a worktree — Vite then 403s MapLibre's
worker under `@fs` and geojson layers silently fail to render. Run `npm ci`.
The owner often has their own Vite on :5173; use `--bypass-lock` and another port.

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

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

`main` is green: **306 tests passing**, CI green, deployable.

---

## Done (24 of 31) · tags `m0-foundations`, `m1-motion-feel`, `m3-output`

| Issue | What landed | PR |
|---|---|---|
| FV-01..05 | CI, slices, layer registry, compositor + WebCodecs encoder, north-up camera | — / #29 #30 #31 |
| FV-06 | Preview 24 / export 60 fps | #43 |
| FV-07 / 08 / 09 / 12 | Route colour+weight, arrival ring, upcoming line, place pills | #34 #33 #41 #36 |
| FV-10 / 11 | HUD registry; distance readout (keys on `arrivalAgeMs`) | #42 #50 |
| FV-13 | Vehicle as in-canvas symbol layer | #48 |
| FV-14 / 28 | Settings panel; Auto/Manual pacing control | #45 #51 |
| FV-15 / 16 / 17 | Aspect + resolution presets; MP4/H.264 + quality; progress/ETA/cancel | #53 #56 #57 |
| FV-18 / 19 | Trips, undo, autosave; reorder + inline rename | #35 #37 |
| FV-27 | Auto pacing engine | #49 |
| FV-29 / 30 | Ring contrast + height-relative markers + label fade; owner feedback (thicker ring, no flags, eased labels, larger text) | #52 #58 |
| FV-31 | Distance-aware eased flight zoom calibrated to reference; 20 ms arrival hold | #59 |
| UI pass 2 | Editor (#44), map (#46), on-video (#60), controls (#61) | |

## In flight

| Issue | Branch / worktree |
|---|---|
| FV-26 elevated 3D arcs | `feat/fv-26-elevated-arcs`, `../fv-26` |

Unblocked and waiting: FV-20, FV-21, FV-23, FV-24, FV-25.

## Open owner questions

- **Rest zoom at stops.** Reference rests at ≈ distance-zoom + 0.9; we rest at + 2.6. Matching it reframes every stop, intro and outro (FV-31 notes, SPEC §4).
- **Arrival hold 20 ms** is ~1 frame at 60 fps — confirm or bump (`ARRIVAL_HOLD_MS`).

## UI follow-ups not yet on the board

- Distance readout overlaps the place pill early in the next flight (readout is screen-fixed; reference anchors near the stop).
- Vehicle lies flat; standing it up broke scrub/play hash equality — needs a deterministic approach.
- Full-route overview is crowded since FV-30's larger pills.
- Quality preset not persisted; stop list cramped at 700 px tall with "More settings" open.
- On-video pass (#60) skipped the five-basemap sweep, 9:16 export framing, 390 px and 3-point reference diff — owed.
- Cold vs settled render differs in basemap tile detail (not our layers); tile pre-warming would close it.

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
- **Closing statistics screen: yes (FV-35)** — reversed by the product owner on 2026-12-30 (it had been declined).
- **North-up by default**, proven from the reference footage, not assumed.
- Preview 24 fps, export 60 fps. No account, no server render. Music out of scope.
- `src/geo/greatCircle.ts` and `src/anim/timeline.ts` are the verified pure core — do not modify.

## Known loose ends

- `#5` is merged but its **UI pass was never done** — the camera is proven correct numerically, never frame-diffed against `multidevsample.mp4`. Every `needs-ui-pass` issue carries the same debt.
- `multidevsample.mp4` (the reference footage, 57 MB) is **gitignored and not on GitHub**. Ask the product owner for it; several UI passes need it.
- Three pre-existing `react(set-state-in-effect)` lint warnings, plus one added by FV-02 in `MapStage.tsx`. Warnings only, lint exits 0.
- FV-02 created `src/ui/SettingsPanel.tsx`, which FV-14 was originally scoped to create. FV-14 should extend it.
- FV-02 reported seeing a saved `durationSec` of 85 instead of 60 once, unreproducible. FV-18's owner was asked to look while rewriting persistence.

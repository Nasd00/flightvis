# Where this project stands

**Last updated:** 2027-01-01 (cleanup pass).
**Picking this up cold? Read `CLAUDE.md` first, then this file, then the board.**

```bash
gh issue list --state open                  # the board
gh pr list                                  # anything mid-flight
python3 scripts/issues.py                   # validates the board; must print "definitions valid"
npm run build && npm test && npm run lint   # must be green before you start
```

`main` is green: **675 tests passing**, CI green, deployable.

## What is built

Milestones M0–M4 are tagged (`m0-foundations` … `m4-editor`); see closed issues and
merged PRs for detail, `docs/SPEC.md` for every value.

- **Rendering:** MapLibre globe, composite capture canvas (map + HUD), WebCodecs MP4/H.264
  export (MediaRecorder fallback), preview 24 / export 60 fps, aspect + resolution presets.
- **Route and vehicle:** per-leg colour, elevated 3D arcs (offset reciprocal arcs), 3D plane
  and car models, walk sprite; car legs follow OSRM roads, walking legs follow real walking
  paths. Modes are plane, car, walk (train and boat removed in #125; old trips and links map
  train → car, boat → plane).
- **Camera:** north-up, decoupled spline centre path, distance bands, one damped zoom
  timeline per trip (FV-53), band-change arrival dwell (FV-51), auto pacing. A/B flags:
  `?adaptiveZoom=0`, `?zoomOutDwell=0`.
- **Map overlays:** place pills with deterministic placement, arrival ring, region
  highlights (admin-1 else country), 3D terrain setting (Off · Walking legs · Always).
- **HUD:** distance readout, country titles, intro descent, closing stats screen.
- **Editor:** Trip/Style/Export tabs, search (Photon, US-first, trip stops first), reorder,
  rename + short names, undo, autosave, trip library, GPX/KML/GeoJSON import, share links.
  Country flags on place pills and in the stop list (#130; emoji, so none on Windows Chrome).

## Open

- **#128 FV-54** walking camera (tilted, closer framing, longer walks) — owner-approved
  pure-core change to `camera.ts` / `cameraPath.ts` / `timeline.ts`.
- **#85** globe colours — no body yet; needs the owner's direction.
- **#32** session handoff issue (historical).

## Owner decisions pending

- FV-51 / FV-53: keep the band-change dwell values and `?zoomOutDwell` default on?
- FV-25: intro descent is the 900 ms first dwell (reference ≈ 2.25 s needs `introMs` in
  `timeline.ts`); country-title size at 9:16; persist the intro/title toggles.
- FV-41: readout shows ~170 ms on 1 s flights (reference ~0.8 s); label reveal timing.
- FV-42: past legs dimmed on every multi-leg trip.
- FV-45: ~1.5 s floor for road legs; playhead jumps slightly when a route resolves mid-play.
- FV-49: states everywhere vs country on long flights (`src/map/regions.ts`).
- Terrain: persist the setting; arcs and vehicle do not follow terrain height at z ≥ 10.
- FV-40: Light basemap has the weakest contrast behind the stats band.

## Known loose ends

- Intro frame 30 scrub mismatch on long-haul trips depends on tile loading.
- Car trip with routing: 5/6 preview = export frames match (pre-existing, FV-23).
- Mapbox routing tier and MapTiler terrain untested (no keys).
- `prefers-reduced-motion` does not reach HUD elements; quality preset not persisted.
  Owed pass-2 checks: five-basemap sweep, 3-point reference diff.
- Agent worktrees live in `../flightvis-worktrees/`; finished ones are removed by `scripts/cleanup-agents.sh --worktrees --remove` (SessionStart hook).

## Agent tooling

**CPU budget (owner, 2026-12-31 — M4 MacBook Air throttles).** One Vite per agent at most, one
headless Chrome across agents, launched with `--use-angle=metal` — **never SwiftShader**
(one instance hit ~800 % CPU). No watchers, no redundant builds, ≤2 agents doing browser work
at once. Agents kill their own Vite/Chrome before reporting. Agents kill only PIDs they started (never `pkill -f` by pattern — it killed another agent's
Vite). Leftovers from agents lost across
session or account switches: `scripts/cleanup-agents.sh` (dry run) / `--kill` / `--stale`
(>3 h old). A local SessionStart + Stop hook runs `--stale` automatically; it never touches the
main checkout's Vite (:5173) or non-headless Chrome.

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

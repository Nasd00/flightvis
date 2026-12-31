# Where this project stands

**Last updated:** 2026-12-31, second session (orchestrated).
**Picking this up cold? Read `CLAUDE.md` first, then this file, then the board.**

```bash
gh issue list --state open                  # 3 feature issues open + #32 handoff
gh pr list                                  # anything mid-flight
python3 scripts/issues.py                   # validates the board; must print "definitions valid"
npm run build && npm test && npm run lint   # must be green before you start
```

`main` is green: **406 tests passing**, CI green, deployable.

---

## Done (33 of 36) · tags `m0-foundations` `m1-motion-feel` `m2-visual-parity` `m3-output` `m4-editor`

| Issue | What landed | PR |
|---|---|---|
| FV-01..05 | CI, slices, layer registry, compositor + WebCodecs encoder, north-up camera | — / #29 #30 #31 |
| FV-06 | Preview 24 / export 60 fps | #43 |
| FV-07 / 08 / 09 / 12 | Route colour+weight, arrival ring, upcoming line, place pills | #34 #33 #41 #36 |
| FV-10 / 11 | HUD registry; distance readout (keys on `arrivalAgeMs`) | #42 #50 |
| FV-13 | Vehicle symbol layer (now WebGL1 fallback only) | #48 |
| FV-14 / 28 | Settings panel; Auto/Manual pacing control | #45 #51 |
| FV-15 / 16 / 17 | Aspect + resolution presets; MP4/H.264 + quality; progress/ETA/cancel | #53 #56 #57 |
| FV-18 / 19 / 20 / 21 | Trips, undo, autosave; reorder + rename; GPX/KML/GeoJSON import; search upgrade | #35 #37 #64 #63 |
| FV-26 | Elevated 3D arcs (raw WebGL custom layer) | #62 |
| FV-27 | Auto pacing engine | #49 |
| FV-29 / 30 / 33 | Ring + markers + label fade; owner feedback round 1; ring outline-only (no fill, no casing) | #52 #58 #67 |
| FV-31 | Distance-aware eased flight zoom; 20 ms arrival hold (owner-confirmed) | #59 |
| FV-32 | Cinematic camera: decoupled spline centre path, stateless critically-damped smoothing, home zoom 7.2 | #70 |
| FV-34 | Vehicle as an original 3D model on the arc head, slight tilt, arrival fade-out / 5 % delayed fade-in | #73 |
| FV-35 | Closing screen: settle toward most-visited place + trip statistics (reversed earlier decline) | #72 |
| FV-36 | Subtler camera (pitch 30°, amplitude 0.85), soft-capped anticipatory zoom-out | #74 |
| UI pass 2 | Editor (#44), map (#46), on-video (#60), controls (#61) | |

## Open issues

FV-23 3D terrain · FV-24 shareable trip links · FV-25 intro sequence and country
titles (all deps merged; it writes `camera.ts`, so build on FV-32/35/36's model).

## Owner decisions pending

- **Ground modes ride arcs** — resolved for cars: FV-43..45 put car legs on real roads at the surface. Train/boat/walk still ride arcs pending their own issues.
- **FV-36 tightness.** Mid-flight on very long legs both endpoints no longer fit at
  16:9; `ZOOM_AMPLITUDE` in `camera.ts` is the one knob.

## Known loose ends

- **Manual-mode outro hash mismatch (unconfirmed).** FV-34's agent saw one scrub vs
  play mismatch inside the closing screen in manual pacing; FV-36 could not reproduce
  in 65 probes. Diff was ~500 px under a place label at the globe's horizon —
  likely MapLibre symbol placement history (`stops.ts`, lane A), not the camera.
- In 9:16, long place pills can overflow the frame edge (sized to height).
- `prefers-reduced-motion` does not reach HUD elements.
- Distance readout overlaps the place pill early in the next flight.
- Full-route overview crowded since larger pills; quality preset not persisted;
  stop list cramped at 700 px.
- Owed pass-2 checks: five-basemap sweep, 9:16 framing, 3-point reference diff.
- Cold vs settled render differs in basemap tile detail; tile pre-warming would close it.

## Agent tooling

**CPU budget (owner, 2026-12-31 — M4 MacBook Air throttles).** One Vite per agent at most, one
headless Chrome across agents, launched with `--use-angle=metal` — **never SwiftShader**
(one instance hit ~800 % CPU). No watchers, no redundant builds, ≤2 agents doing browser work
at once. Agents kill their own Vite/Chrome before reporting. Leftovers from agents lost across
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

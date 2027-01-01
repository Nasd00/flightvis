# Where this project stands

**Last updated:** 2026-12-31, third session (orchestrated; stopped by owner — out of usage).
**Picking this up cold? Read `CLAUDE.md` first, then this file, then the board.**

```bash
gh issue list --state open                  # 3 feature issues open + #32 handoff
gh pr list                                  # anything mid-flight
python3 scripts/issues.py                   # validates the board; must print "definitions valid"
npm run build && npm test && npm run lint   # must be green before you start
```

`main` is green: **571 tests passing**, CI green, deployable.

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

## Third session (2026-12-31) — merged to main

| Issue | What landed | PR |
|---|---|---|
| FV-37 | Distance bands (<100 / 100–1000 / ≥1000 km), short-leg street framing, anticipatory zoom-in | #90 |
| FV-38 | Pill scaling with zoom, short names, aspect-scaled type (smaller at 9:16) | #88 |
| FV-39 | Deterministic label placement; fixed manual-outro hash mismatch; duplicate-label fix (swap, not crossfade) | #95 #102 |
| FV-40 | Outro phases (4.5 s), one-row per-mode stats, tabular digits; outro label shrink/fade | #103 #105 |
| FV-41 | Arrival/departure choreography (early label reveal, shared arrival clock, heading turn) | #107 |
| FV-43 | LegPath abstraction + keyless OSRM car routing (no render change yet) | #87 |
| FV-46 / 49 | Region highlights: admin-1 else country, no city tier, thick rounded border + fading fill | #93 #99 |
| FV-47 | User-editable short names (+ carried in share links) | #98 #101 |
| FV-48 | arc3d/vehicle3d correct above zoom 11 (globe→mercator blend) | #92 |
| FV-50 | Longer flights on band-crossing legs, slower zoom | #100 |
| FV-23 | 3D terrain, opt-in `VITE_TERRAIN=on` (off by default) | #106 |
| FV-24 | Shareable trip links | #94 |

## Late additions (end of third session)

- **#109** duplicate labels, real cause: revisited places drew two pills on one dot. Earlier
  visit's pill hidden once the place is shown again. Merged.
- **#110** owner camera experiment, merged: **FV-50 padding removed** (auto flights are plain
  `flightDurationMs`), and the next leg's zoom blends in late (`lateBlend`, smootherstep from 65 %
  of leg distance to landing; `ANTICIPATION_LATE_START`). Owner to judge on :5173. Remaining: on
  long-haul legs the late zoom still overlaps a small second pan peak at 0.75–0.9; leaving a
  close-in stop still zooms out during the early pan peak.
- **PR #108 (FV-51) now conflicts in intent** with #110 (it adds dwell; owner just removed
  padding). Do not merge as is — rebase onto #110 or close, per the owner.

## Car legs (fourth session, 2026-12-31) — merged

- **#111 FV-44** car legs timed by road distance (auto), arc-length motion, road line drawn on
  the surface, region highlights follow the road. Ran without FV-42/FV-51 (owner's call).
- **#112 FV-45** look-ahead car heading (max(2 km, one car length) — `ROAD_LOOKAHEAD_CAR_LENGTHS`),
  low-poly car mesh, camera follows a smoothed road on car legs (plane legs identical), outro +
  HUD readout use driving km. Controls km figure still straight-line (needs `timeline.ts`).
- **Owner decisions:** ~1.5 s floor for road legs (drives < 1,000 km last 1.0–1.45 s)? Train /
  boat / walk now flat like cars — keep, or arc again (one-line rule)? Playhead jumps slightly
  if a route resolves during auto playback (export unaffected).
- One flaky test seen once by the FV-45 agent; did not recur.

## In flight when stopped — resume here

1. **PR #108 FV-51** (adaptive arrival dwell, zoom accel cap, departure framing) — **done, not merged; see the #110 note above first.**
   Review its owner questions in the PR (3 levels/s rate, 1.5 s cap, 30 levels/s² accel cap,
   Pittsburgh→CMU departs closer). Merge first; FV-25 and FV-44 wait on it.
2. ✅ **FV-42 #80** offset reciprocal arcs — merged (#114). Owner to judge: past legs dimmed on
   every multi-leg trip; labels/camera follow the unshifted route (plane up to ~140 km off mid-flight).
3. ✅ **Stable arrival label** — merged (#115). Hold runs from reveal to 15 % into the next flight;
   a held pill the vehicle covers fades rather than moves. Owner to judge both.
4. ✅ **Outro movement** — owner preferred the old whole-dwell pull-back; restored (#113), stats
   timing and pill shrink unchanged.

5. ✅ **FV-25 intro + country titles** — merged (#116). Owner to decide: descent is still the 900 ms
   first dwell (reference ≈2.25 s needs an `introMs` in frozen timeline.ts); title size at 9:16;
   persist the two toggles / include in share links.

6. ✅ **FV-51 adaptive zoom** — merged (#117), supersedes closed #108. Auto pacing only; long flight
   into a short hop holds the arrival up to 1.5 s (≈0.6 s in the 10,000 km→5 km case). A/B with
   `?adaptiveZoom=0`. Owner to judge; also whether home-zoom → hop (Pittsburgh→CMU) should extend too.

7. ✅ **Band-change arrival dwell** — merged (#118, Refs #104). Any band change between consecutive
   legs adds 500 ms + 125 ms/zoom level (cap 1.5 s) to the arrival dwell; camera changes
   perspective while parked. Auto pacing only; `?adaptiveZoom=0` disables. Owner to judge values,
   band-edge floor fade, manual pacing.

8. ✅ **Shorter band-change dwell** (#119): 350 ms + 90 ms/level, cap 1.1 s.
9. ✅ **Search** (#121): trip stops and recents first while typing; US-first ranking; dual Photon
   request (world + US bbox). Owner to judge "par" balance and two requests per search.
10. ✅ **UI revamp** (#122, closes #86): tokens in `src/styles.css`, Trip/Style/Export tabs, pinned
    Export. Owner: theme follows OS; system font + amber; OG image Esri credit; (i) over watermark.
11. ✅ **FV-53 continuous zoom timeline** (#123, closes #120): one damped zoom timeline, no splits.
    `?zoomOutDwell=0` drops zoom-out dwell (default on). Owner: dwell on/off; hop softening.
12. ✅ **Terrain setting** (#124, refs #23): Off · Walking legs (default) · Always in Style tab;
    relief eases in/out around walks; ground legs drape. Owner: walk camera (propose 50–55° pitch,
    zoom 13–13.5, longer min walk); OSRM foot routing for trails; persist the setting.

**Next after those:** FV-25 (intro). #85 (globe colours)
and #86 (controls revamp) have no body — need the owner's direction before an agent can run.

## Owner decisions pending

- **Terrain (FV-23):** keep off by default? UI toggle (store/UI files)? Make arcs + vehicle
  follow terrain height (they dip under high ground at z≥10)?
- **FV-41 timing:** readout shows only ~170 ms on 1 s flights (reference ~0.8 s) — add a
  minimum? Destination label reveal at 12 % of the inbound flight vs reference ~50 %.
- **FV-49:** long flights still highlight countries (zoom split kept); states everywhere is a
  small change in `src/map/regions.ts`.
- **FV-50:** long legs beside a street-level stop still peak ~11 levels/s; 2.4 s cap is the knob.
- **FV-40:** Light basemap has the weakest contrast behind the stats band.
- **FV-36 tightness** (older): `ZOOM_AMPLITUDE` in `camera.ts`.

## Known loose ends

- Intro frame 30 scrub mismatch on long-haul trips depends on tile loading (seen by FV-50/51).
- Car trip with routing: 5/6 preview=export with and without terrain (pre-existing, FV-23).
- Mapbox routing tier and MapTiler terrain untested (no keys).
- `prefers-reduced-motion` does not reach HUD elements; quality preset not persisted;
  stop list cramped at 700 px. Owed pass-2 checks: five-basemap sweep, 3-point reference diff.
- Agent worktrees live in `../flightvis-worktrees/`; finished ones are removed by `scripts/cleanup-agents.sh --worktrees --remove` (SessionStart hook). The old `../fv-*` folders were cleared 2027-01-01 (≈9.8 GB).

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

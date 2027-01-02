# FlightVis

A browser tool for turning a chronological list of places into an animated
flight-path video over a globe. Reference product: [mult.dev](https://mult.dev/).
Reference footage lives at `multidevsample.mp4` (gitignored, 57 MB — ask the
product owner for a copy).

**Resuming after a break? Read [`docs/STATUS.md`](docs/STATUS.md) first** — it says
what is done, what was mid-flight, and what to start next.

**The work board is GitHub Issues — it is the single source of truth.**
This file and `docs/SPEC.md` carry only the rules and values that every issue
assumes. Nothing else is a plan; if a statement here conflicts with an issue,
the issue wins and this file needs a PR.

```bash
gh issue list --milestone "M0 Foundations"       # what is in play
gh issue list --label agent-b-motion --state open # your lane
gh issue view 5                                   # full brief, agent-ready
```

## Commands

```bash
npm run dev      # Vite dev server
npm run build    # tsc -b && vite build — must pass before handoff
npm test         # node --import tsx --test
npm run lint     # must pass before handoff
```

Node 22. Do not remove `optimizeDeps: { exclude: ['maplibre-gl'] }` from
`vite.config.ts` — without it MapLibre's worker URL breaks under Vite and the
globe renders with no imagery.

## Architecture

### The pure core — do not modify

`src/geo/greatCircle.ts`, `src/anim/timeline.ts`, `src/anim/camera.ts` are
framework-agnostic pure functions, verified against published city-pair
distances and covered by tests. They are already the right shape. Resist
"modernising" them while touching what surrounds them. The sanctioned
changes are FV-05 (`camera.ts`, north-up) and FV-27 (`timeline.ts` and
`camera.ts`, auto pacing — requested by the product owner 2026-12-30), FV-44 (`timeline.ts`, leg distance from
`LegPath` for road-routed car legs — requested 2026-12-31), and FV-50 (`timeline.ts`,
longer minimum flight for legs with a big zoom change — requested 2026-12-31), and FV-51
(`timeline.ts`, adaptive arrival dwell for extreme distance transitions — requested 2026-12-31), and FV-53
(`camera.ts`, `cameraPath.ts`, `timeline.ts`: continuous zoom timeline across legs — requested 2027-01-01), and FV-54
(`camera.ts`, `cameraPath.ts`, `timeline.ts`: walking camera and minimum walk time — requested 2027-01-01), and the
closing places phase (`timeline.ts`: `OUTRO_PAUSE_MS`, `OUTRO_PLACES_MS`, longer `OUTRO_REVEAL_MS` — requested 2027-01-01).

- `greatCircle.ts` — slerp over 3-vectors, haversine central angle, initial
  bearing, antimeridian unwrapping.
- `timeline.ts` — `(timeline, t) → FrameState`. Segments alternate
  dwell/travel; leg weight is `sqrt(distanceKm)` so short hops stay visible.
- `camera.ts` — `computeCamera()` returns a pose with no frame-to-frame
  damping, so scrubbing and playback agree.

### Stack

MapLibre GL JS v6 in globe projection (`projection: { type: 'globe' }`);
Photon (`photon.komoot.io`) for keyless geocoding; Esri ArcGIS raster tiles for
keyless basemaps, with MapTiler as an optional keyed tier. React 19 +
TypeScript + Vite 8.

MapLibre v6 has no default export — use named imports. `preserveDrawingBuffer`
goes under `canvasContextAttributes`, not top-level `MapOptions`.

### Four foundation changes (M0) — everything else waits on these

Not refactors for their own sake. Each is a file all three agents would
otherwise edit at once.

**A1 · Composite capture target (FV-04).** DOM cannot be captured by
`canvas.captureStream()`. The renderer becomes three canvases: the MapLibre
map canvas, a 2D HUD canvas exactly overlaid for screen-space elements, and a
composite canvas that draws map-then-HUD each frame. Preview shows the
composite; export captures it. One code path, so what you watch is what you
get.

Map-anchored things do **not** belong in the HUD. Place pills and vehicles stay
inside MapLibre so they inherit collision detection and occlusion behind the
globe's horizon. Render each pill to an offscreen canvas once, register it with
`map.addImage()`, place it via a symbol layer's `icon-image`.

**A2 · Deterministic encoder (FV-04).** Replace `MediaRecorder` +
`captureStream(0)` + `requestFrame()` with WebCodecs `VideoEncoder`, which
takes an explicit timestamp per frame. Keep a `MediaRecorder` fallback, clearly
labelled approximate.

**A3 · Store slices (FV-02).** Lift `App.tsx`'s eleven `useState` hooks into
four Zustand slices — `trip`, `style`, `playback`, `export` — with selector
subscriptions. **Live frame state must live outside React:** the player writes
to a mutable ref and one throttled subscriber (~10 Hz) updates the readout.
React never sees 60 fps.

**A4 · Layer registry (FV-03).** Split the monolithic `RouteLayers` class into
`RouteLayer`, `StopLayer`, `VehicleLayer`, `CountryLayer`, each owning its own
sources behind a common `install / update / setTheme / destroy` interface, with
a thin manager handling style-reload replay. Carry per-feature styling in
GeoJSON properties read via `['get', 'color']` expressions rather than one
paint value per layer — per-leg colour depends on this.

## Hard invariants

1. **Every animation is a pure function of timeline position, never of
   wall-clock time.** No `setTimeout`, no CSS transitions, no `Date.now()` in
   anything that renders. Scrubbing backwards must reproduce playing forwards
   exactly.
2. **Preview and export must agree.** The exported frame at `t` equals the
   preview frame at `t`. Prove it with a frame hash, not a glance.
3. **Nothing in the DOM can ever reach the video.** If it must be in the
   export, it is in the map canvas or the HUD canvas.
4. **Overlay sizes are a fraction of output height, never pixels.** The same
   spec has to hold at 720p and 4K, and at 9:16 as well as 16:9.
5. **Validate third-party endpoints by content, not status code.** CARTO
   returned HTTP 200 with an "API KEY REQUIRED" watermark; the openmaptiles
   glyph endpoint returns a 2,725-byte stub for an unknown fontstack. Check
   byte size and look at the pixels.
6. **Stay inside the files an issue lists under _Touches_.** If the work
   genuinely needs a file outside that list, say so on the issue rather than
   widening the diff.

## Agent lanes

Three concurrent agents. Ownership is write access during a milestone — anyone
may read anything.

| Agent | Label | Owns | Reviews |
|---|---|---|---|
| **A · Cartography** | `agent-a-cartography` | `src/map/layers/*`, sprites, `basemaps.ts` | B's UI passes |
| **B · Motion & output** | `agent-b-motion` | `src/anim/*`, `src/hud/*`, export presets | C's UI passes |
| **C · Shell & data** | `agent-c-shell` | `src/store/*`, `src/ui/*`, `src/geo/*`, `trip.ts` | A's UI passes |

Review rotates A→B→C→A, so no agent signs off its own work and each sees a
domain it does not own.

`src/anim/timeline.ts` is frozen through M1 except for FV-27, FV-44, FV-50, FV-51, FV-53, FV-54 and the closing places phase. `src/App.tsx` is layout-only after
M0.

**Lanes assign primary responsibility and drive the review rotation. They do
not, by themselves, prevent conflicts.** A third of this board legitimately
spans a layer boundary, because a feature needs both its renderer and its store
slice — so directory ownership alone would have flagged eight issues as
violations that are in fact correctly scoped.

The invariant that actually prevents merge conflicts is narrower:

> **No two issues that can run at the same time may write the same file.**

That is enforced, not trusted. `scripts/issues.py` derives the wave schedule
from the dependency graph, intersects the `Touches` list of every pair of
issues inside a wave, and **fails validation** if any pair overlaps. Running
`python3 scripts/issues.py` is therefore a real check, not a formality. When it
fires, fix it one of two ways:

- Add a `blocked_by` edge so the two run in different waves, or
- Split one onto its own file, when the shared file was a design smell. (This
  is why aspect presets live in `ExportPanel.tsx` rather than
  `SettingsPanel.tsx` — export framing is not an editor setting.)

## Two passes per issue

The `needs-ui-pass` / `no-ui-pass` labels say which applies.

Pass 1 implements **against the spec in `docs/SPEC.md`**, not from
improvisation. Pass 2 is a review-and-refine gate by a different agent — frame
diffing, timing and spacing, sign-off — roughly a quarter of pass 1's effort.
It is not a reimplementation. Issues labelled `no-ui-pass` have no meaningful
surface and get one pass only.

Pass 1 → pass 2 requires: every acceptance criterion demonstrably met with
evidence in the PR; `build`/`test`/`lint` green with tests on new logic;
preview and export verified identical by hash; no regression on the 50-stop
performance fixture; our screenshot beside the matching reference frame.

Pass 2 signs off when: no ad-hoc values outside `docs/SPEC.md`; frame-diffed
against the reference at three timeline points; both themes and all five
basemaps checked; keyboard path works and `prefers-reduced-motion` honoured;
checked at 390 px wide and in 9:16 export framing.

## Branching

- **`main` is intentionally unprotected.** CI is an advisory gate, not an
  enforced one. This is a deliberate owner decision: with three concurrent
  agents, the ability to push a fix straight to `main` when CI itself is
  broken is worth more than the guarantee that nothing lands unreviewed.
- **Branch-per-issue plus a PR is still the convention**, and squash-merge
  keeps history linear. The two-pass model depends on it — pass 2 reviews a
  PR, so there has to be a PR. Anything touching another agent's lane goes
  through a PR; only work that unblocks everyone may go direct.
- **No Claude attribution.** Commits and PRs are attributed to the owner only:
  no `Co-Authored-By: Claude` trailer, no "Generated with Claude Code" footer.
  Owner decision, 2026-12-31 (history was scrubbed). Check squash-merge text.
- One git worktree per agent, all under one folder, `../flightvis-worktrees/fv-NN`,
  so they are easy to find; `scripts/cleanup-agents.sh --worktrees --remove`
  (also run by the SessionStart hook) removes those whose PR is merged or closed
  and that have no uncommitted changes. Three checkouts
  coexist without stashing.
- `feat/fv-07-route-weight` for pass 1, `polish/fv-07-…` for pass 2. One issue
  per branch; rebase on `main` daily.
- **No long-lived integration branch.** With disjoint ownership, merging each
  issue straight to `main` beats a milestone branch that diverges for two weeks.
- Tag each milestone exit (`m1-motion-feel`) so a regression bisects to a
  milestone immediately.
- No stage-N work starts before its dependency merges to `main`. Branching off
  an unmerged refactor is how three agents produce one unmergeable tree.

## Execution order

Derived from `blocked_by` in `scripts/issues.py` and validated collision-free —
`waves()` and `concurrent_write_collisions()` there are the source of truth, and
this list is regenerated from them.

| Wave | Issues |
|---|---|
| **1** ✅ done | `FV-01` [C] CI · `FV-05` [B] north-up camera |
| **2** | ✅ `FV-02` [C] store slices · ✅ `FV-03` [A] layer registry · `FV-04` [B] compositor + encoder |
| **3** | `FV-06` [B] · `FV-07` [A] · `FV-08` [A] · `FV-10` [B] · `FV-13` [A] · `FV-18` [C] · `FV-20` [C] · `FV-21` [C] · `FV-22` [A] · `FV-23` [B] |
| **4** | `FV-09` [A] · `FV-11` [B] · `FV-12` [A] · `FV-15` [B] · `FV-19` [C] |
| **5** | `FV-14` [C] · `FV-16` [B] · `FV-24` [C] · `FV-25` [B] |
| **6** | `FV-17` [B] |

A wave is the set of issues whose dependencies are met — not a batch to run all
at once. With three agents, take the highest-priority unblocked issue per lane.

**Critical path** — `FV-01 → FV-04 → FV-15 → FV-16 → FV-17`. FV-04 is the one
to watch: it gates the vehicle fix, the whole HUD layer and all format work. If
it slips, three agents starve.

UI passes run one wave behind, so agents are never idle and never reviewing
their own work.

## Scope decisions already made

- **Closing statistics screen: yes (FV-35).** Originally declined; the product
  owner reversed this on 2026-12-30 — places, per-mode trips, countries, km.
- **North-up, always, by default.** Proven from the reference footage, not
  assumed — see `docs/SPEC.md`.
- **Preview 24 fps, export 60 fps.** Two framerates, decoupled (FV-06).
- **No account, no server render.** We render locally; that is a feature.
- Music is out of scope.

## Regenerating the board

`scripts/issues.py` holds the issues as data; `scripts/bootstrap_issues.py` is
the only thing that writes to GitHub, and it is idempotent.

```bash
cd scripts && python3 bootstrap_issues.py --dry-run   # offline, no auth needed
cd scripts && python3 bootstrap_issues.py             # apply
```

Edit issue text in `issues.py` and re-run, rather than editing bodies in the
GitHub UI, or the two will drift.

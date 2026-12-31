# FlightVis

A browser tool for turning a chronological list of places into an animated
flight-path video over a globe. Reference product: [mult.dev](https://mult.dev/).
Reference footage lives at `multidevsample.mp4` (gitignored, 57 MB — ask the
product owner for a copy).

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
npm test         # node --import tsx --test  (19 tests today)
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
"modernising" them while touching what surrounds them. (FV-05 is the one
sanctioned change to `camera.ts`.)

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

`src/anim/timeline.ts` is frozen through M1. `src/App.tsx` is layout-only after
M0. If an issue needs a write outside its agent's lane, split or sequence it —
never resolve it by a merge.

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
- One git worktree per agent — `../fv-agent-a` and so on — so three checkouts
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

Derived from `blocked_by` in `scripts/issues.py`; the live graph is on the
issues themselves.

**Wave 1 — nothing blocks these, start now**
`FV-01` [C] CI and conventions · `FV-05` [B] north-up camera

> FV-05 is the product owner's top complaint and blocks nobody, so it runs
> immediately alongside the foundations rather than waiting behind them.

**Wave 2 — needs FV-01**
`FV-02` [C] store slices · `FV-03` [A] layer registry · `FV-04` [B] compositor
and encoder. Disjoint files; run all three concurrently.

**Wave 3 — the fan-out**
After FV-02: `FV-06` [B], `FV-14` [C], `FV-18` `FV-19` `FV-20` [C], `FV-21` [A].
After FV-03: `FV-07` `FV-08` `FV-09` `FV-12` [A], `FV-22` [A], `FV-23` [B].
After FV-04: `FV-10` [B], `FV-15` [B].
After both: `FV-13` [A] in-canvas vehicle.

**Wave 4**
After FV-10: `FV-11` [B] distance readout, `FV-25` [C] intro and country titles.
After FV-15: `FV-16` [B] MP4, `FV-17` [A] export UX.
After FV-18: `FV-24` [C] share links.

**Critical path** — `FV-01 → FV-04 → FV-15 → FV-16`, four deep. FV-04 is the
one to watch: it gates the vehicle fix, the whole HUD layer and all format
work. If it slips, three agents starve.

UI passes run one wave behind, so agents are never idle and never reviewing
their own work.

## Scope decisions already made

- **No cumulative-statistics outro.** Declined by the product owner. The
  reference has one; we are not building it.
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

"""
Issue definitions for the mult.dev parity programme.

Kept as data rather than prose so the GitHub board and the plan cannot drift
apart: `bootstrap_issues.py` is the only thing that writes to GitHub, and it
reads exactly this file.

Each issue is written to be executed by an agent with no prior context on the
project. That means every entry states what to touch, what not to touch, and
how the work is proven done — rather than assuming a conversation happened.
"""

import re

REPO = "Nasd00/flightvis"

AGENTS = {
    "A": "agent-a-cartography",
    "B": "agent-b-motion",
    "C": "agent-c-shell",
}

LABELS = [
    ("agent-a-cartography", "F5A524", "Owns map canvas: layers, sprites, colour, markers"),
    ("agent-b-motion", "4CC2D9", "Owns time, camera, compositing, encoding"),
    ("agent-c-shell", "A78BFA", "Owns store, editor UI, persistence, import, search"),
    ("P0", "B60205", "Start first: on the critical path, or the top-reported defect"),
    ("P1", "D93F0B", "Core to the milestone"),
    ("P2", "FBCA04", "Wanted, not blocking"),
    ("P3", "0E8A16", "Opportunistic"),
    ("needs-ui-pass", "C5DEF5", "Requires a second polish pass by a different agent"),
    ("no-ui-pass", "EEEEEE", "No meaningful surface; single pass only"),
    ("spike", "5319E7", "Time-boxed investigation, outcome is a recommendation"),
    ("from-user-feedback", "FF8DC7", "Raised directly by the product owner"),
]

MILESTONES = [
    ("M0 Foundations", "Unblock parallel work. Exit: CI green, no cross-cutting component state, exported duration matches the timeline to within one frame."),
    ("M1 Motion feel", "Fix what reads as rough today. Exit: camera holds a stable orientation, preview is smooth at 24fps, export is clean at 60fps, routes read clearly."),
    ("M2 Visual parity", "Match the reference frame-for-frame. Exit: a FlightVis still and a reference still of the same route differ only by basemap vendor."),
    ("M3 Output", "Make the file people actually post. Exit: exact-dimension 9:16 / 1:1 / 16:9 MP4 at 60fps."),
    ("M4 Editor", "Make long trips pleasant to build. Exit: 40-stop trip can be assembled, reordered and corrected without friction."),
    ("M5 Beyond", "Go past the reference. Exit: at least two capabilities mult.dev does not have."),
    ("M6 Ground transport", "Mixed itineraries: road-routed car legs on a shared leg-path abstraction, and region boundary highlights."),
]

# --------------------------------------------------------------------------
# Shared preamble. Prepended to every issue so a cold agent has the rules of
# the road without needing to be briefed.
# --------------------------------------------------------------------------

PREAMBLE = """<!-- agent-context -->
### Ground rules

- **Read `CLAUDE.md` and `docs/SPEC.md` first.** `CLAUDE.md` carries the architecture, the hard invariants, your lane and the branching rules. `docs/SPEC.md` carries every design token, colour, type size and easing curve. Do not invent a value either of them already fixes — if you need one that is missing, add it to `docs/SPEC.md` in the same PR.
- **Stay inside the files listed under _Touches_.** If the work genuinely needs a file outside that list, stop and say so on the issue rather than widening the diff — the file list is how three agents avoid conflicting.
- **Every animation is a pure function of timeline position**, never of wall-clock time. No `setTimeout`, no CSS transitions, no `Date.now()` in anything that renders. Scrubbing backwards must reproduce playing forwards exactly.
- **Preview and export must agree.** If your change renders, prove the exported frame at `t` matches the preview frame at `t`.
- `npm run build`, `npm test` and `npm run lint` must pass before you hand off.

---
"""

HANDOFF = """
---
### Handoff checklist

- [ ] Every acceptance criterion demonstrably met, with evidence in the PR
- [ ] `build`, `test`, `lint` green; new logic has tests
- [ ] No regression on the 50-stop performance fixture
- [ ] Before/after screenshots or a clip attached
"""

UI_PASS = """
### UI/UX pass (second agent, different owner)

- [ ] Matches the tokens, type scale and easing in `docs/SPEC.md` — no ad-hoc values
- [ ] Frame-diffed against `multidevsample.mp4` at three timeline points
- [ ] Checked in both themes and across all five basemaps
- [ ] Keyboard path works; `prefers-reduced-motion` honoured
- [ ] Checked at 390px wide and in 9:16 export framing
"""


def issue(fv, title, milestone, agent, priority, body, *,
          blocked_by=(), ui_pass=True, extra_labels=()):
    labels = [AGENTS[agent], priority]
    labels.append("needs-ui-pass" if ui_pass else "no-ui-pass")
    labels.extend(extra_labels)
    return {
        "fv": fv,
        "title": f"{fv} · {title}",
        "milestone": milestone,
        "labels": labels,
        "blocked_by": list(blocked_by),
        "body": body.strip(),
        "ui_pass": ui_pass,
    }


ISSUES = [

    # ---------------------------------------------------------------- M0 --

    issue("FV-01", "CI pipeline and contribution conventions",
          "M0 Foundations", "C", "P0", ui_pass=False, body="""
**Objective** — Give three concurrent agents a safety net and a shared set of rules.

The baseline commit already exists on `main`; this issue adds everything around it.

**Scope**
- `.github/workflows/ci.yml` running `npm run build`, `npm test`, `npm run lint` on push and PR.
- `CONTRIBUTING.md` stating that `main` is **intentionally unprotected** — CI is an advisory gate, branch-per-issue plus a PR remains the convention, and a direct push to `main` is reserved for unblocking everyone (a broken CI workflow, a convention fix).
- `CONTRIBUTING.md` carrying the branch naming scheme, commit format, and the file-ownership matrix from the plan.
- A `perf/50-stops.json` fixture every later issue measures against.

**Acceptance criteria**
- CI runs and passes on a throwaway PR, and blocks a failing one.
- `CONTRIBUTING.md` explains why `main` is unprotected and when a direct push is legitimate.
- `CONTRIBUTING.md` states, per milestone, which agent owns which directory.
- The 50-stop fixture loads in the app and is documented in `CONTRIBUTING.md`.

**Touches** — `.github/`, `CONTRIBUTING.md`, `perf/`

**Verify** — open a PR with a deliberately failing test and confirm CI blocks it.
"""),

    issue("FV-02", "Extract state into store slices and stop the 60fps React re-render",
          "M0 Foundations", "C", "P0", ui_pass=False, blocked_by=["FV-01"], body="""
**Objective** — Dissolve the god component. This is both the biggest performance
win available and the single change that lets three agents work without
colliding.

**The bug to fix** — `App.tsx:95` does `onFrame: (f) => setFrame(f)`. The entire
React tree, including `StopList` and every row, reconciles on every animation
frame. This is the main cause of the laggy preview the product owner reported.

**Scope**
- Add `zustand`. Create `src/store/{trip,style,playback,export}.ts` as independent slices.
- `App.tsx` becomes layout only: no `useState`, no business logic.
- **Live frame state must not go through React.** The player writes to a mutable ref; one throttled subscriber (~10Hz) updates the time/distance readout. Nothing else subscribes to per-frame data.

**Acceptance criteria**
- `App.tsx` under 120 lines with zero `useState`.
- React DevTools profiler shows `StopList` rendering **zero times** during a full playback.
- Playback holds 60fps with the 50-stop fixture (measure with `performance.now()` deltas, report p95 frame time).
- Trip persistence still works, including restoring an existing saved trip.

**Touches** — `src/App.tsx`, `src/store/**`, `src/ui/**`

**Must not touch** — `src/anim/timeline.ts`, `src/anim/camera.ts`, `src/geo/**`

**Verify** — profiler trace before/after in the PR; p95 frame-time numbers for the 50-stop fixture.
"""),

    issue("FV-03", "Layer registry and data-driven styling",
          "M0 Foundations", "A", "P0", ui_pass=False, blocked_by=["FV-01"], body="""
**Objective** — `src/map/layers.ts` is one 278-line class owning every source and
layer. Five planned issues add layers to it. Split it so agents own separate
files.

**Scope**
- Define a `MapLayer` interface: `install() / update() / setTheme() / destroy()`.
- `LayerManager` handles registration and the style-reload replay that `RouteLayers` currently does by hand.
- Split into `RouteLayer`, `StopLayer`, `VehicleLayer` — one file each, no sibling imports.
- **Move styling into GeoJSON feature properties**, read with `['get', …]` expressions rather than one paint value per layer. FV-07 (per-leg colour) depends on this.
- Skip `setData` when the payload is unchanged — `player.ts:107-109` currently rewrites all three collections every frame, two of which rarely change.

**Acceptance criteria**
- Each layer in its own file; no layer imports another.
- Switching basemap mid-animation preserves all layer state — the existing behaviour, now covered by a test rather than a manual check.
- Per-frame `setData` calls drop to only those whose data actually changed (assert with a spy).

**Touches** — `src/map/layers/**` (new), `src/map/layerManager.ts` (new), `src/anim/player.ts`

**Must not touch** — `src/anim/timeline.ts`, `src/anim/camera.ts`, `src/store/**`

**Verify** — unit test for the style-reload replay; manual sweep of all five basemaps mid-animation with a route on screen.
"""),

    issue("FV-04", "Composite capture target and deterministic encoder",
          "M0 Foundations", "B", "P0", ui_pass=False, blocked_by=["FV-01"], body="""
**Objective** — Fix two confirmed export defects and build the surface every
overlay feature will draw onto. **This is the critical path — three agents are
waiting on it.**

**The two bugs**
1. **Timing.** A 9s animation exports as a 103.8s file. `captureStream(0)` + `requestFrame()` stamps frames with wall-clock time, so the encoder records how long the render *took*, not the timeline position it represents. Verified with `ffprobe`.
2. **Missing vehicle.** The plane is a `maplibregl.Marker` — a DOM element over the canvas. `canvas.captureStream()` only captures the WebGL canvas, so every exported frame shows the trail ending at an empty tip. **Nothing in the DOM can ever reach the video.**

**Scope**
- Three-canvas compositor: map canvas + HUD canvas (2D) → composite canvas. Preview displays the composite; export captures it. One code path, so what is watched is what is produced.
- `VideoEncoder` (WebCodecs) with an explicit timestamp per frame. Keep a `MediaRecorder` fallback behind a capability check, clearly labelled as approximate timing.
- Export renders at a target size decoupled from window size (FV-15 builds the preset UI on top).
- Scaffold `src/hud/` with the canvas and a no-op draw list; FV-10 fills it in.

**Acceptance criteria**
- A 30s timeline at 30fps produces a file of 30s ±1 frame, asserted in CI via `ffprobe`.
- Frame *n* of the output is pixel-identical to `applyFrame(n / fps)`.
- Content drawn to the HUD canvas appears in the exported file.
- The fallback path warns the user that timing is approximate.

**Touches** — `src/anim/export.ts`, `src/anim/compositor.ts` (new), `src/hud/` (scaffold only)

**Must not touch** — `src/map/layers/**`, `src/store/**`

**Verify** — automated: export a fixture in headless Chrome, assert duration and per-frame hashes. This is the regression gate that should have caught the original bug.
"""),

    # ---------------------------------------------------------------- M1 --

    issue("FV-05", "North-up camera: remove in-flight rotation and the dwell spin",
          "M1 Motion feel", "B", "P0", extra_labels=["from-user-feedback"], body="""
**Objective** — Our camera reads as rough next to the reference. Fix the
orientation model. **No dependencies — start immediately.**

**What the product owner reported** — "our rendering is rough whilst mult.dev
tries to keep an orientation which gives off a smoother look", and "after
reaching each location for some reason you do a little orientation spin".

**What the reference actually does** — Verified by geography, not guesswork. In
`multidevsample.mp4` at t=20.2s, Chesapeake Bay and the Delmarva Peninsula sit
on the **right** of frame and University of Virginia is lower-left of
Washington D.C. — south-west, correctly placed. East is right, north is up.
**mult.dev holds north-up for the entire video and gets its 3D feel purely from
pitch.** There is no bearing rotation anywhere.

**Why ours spins** — `src/anim/camera.ts`:
- `bearingFor()` returns `frame.heading` during travel. On a great circle the heading changes continuously (Tokyo→Paris swings roughly 335°→250°), so the camera rotates throughout the leg.
- During a dwell it interpolates inbound heading → outbound heading. That is the "little orientation spin" on arrival.

**Scope**
- Make **north-up the default**: `bearing = 0`, with pitch carrying the dimensionality.
- Keep heading-follow as a selectable camera mode, but reframe it as *per-leg constant bearing* rather than continuous: compute one bearing for the whole leg, ease into it over the first ~20% of the leg while the camera is pulling back, then hold. **Never rotate during a dwell.**
- Camera stays a pure function of timeline position.

**Acceptance criteria**
- Default playback shows zero bearing change from start to finish.
- No rotation occurs during any dwell segment in any mode.
- In heading-follow mode, bearing is constant across the 80% of every leg that follows the turn — i.e. `segmentT` in `[0.20, 1.0]`. (This criterion originally read "the middle 80%", which contradicted the spec's own 20% ease window; `[0.10, 0.90]` would overlap the ramp. Resolved in favour of the spec.)
- Existing camera unit tests still pass; add tests asserting bearing continuity across a dwell boundary.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts` (new)

**Must not touch** — `src/anim/timeline.ts`, `src/map/**`

**Verify** — sample `computeCamera` across a 3-leg trip at 200 points; assert `bearing` is constant (default) and that `|Δbearing|` is zero across every dwell.
"""),

    issue("FV-06", "Decouple preview framerate from export framerate",
          "M1 Motion feel", "B", "P1", extra_labels=["from-user-feedback"], blocked_by=["FV-02", "FV-03"], body="""
**Objective** — Preview should stay responsive while editing; the exported file
should be smooth. These are different budgets and should not share a number.

**What the product owner asked for** — "aim for 60fps if possible when
exporting but in the software and creating the map, the preview can be less
intensive like 24fps".

**Scope**
- Preview render loop throttled to a configurable rate, default **24fps**. The timeline is already time-based, so throttling changes sampling rate only — not playback speed.
- Export defaults to **60fps**, independent of preview.
- Surface both in settings (FV-14 owns the panel; expose the store fields here).
- While scrubbing, render on demand rather than on a loop.

**Acceptance criteria**
- Preview holds its target rate with the 50-stop fixture; p95 frame time reported in the PR.
- A 10s animation previewed at 24fps and exported at 60fps has identical duration and identical camera path.
- Changing preview fps never changes animation timing.

**Touches** — `src/anim/player.ts`, `src/store/playback.ts`, `src/store/export.ts`

**Verify** — assert `sampleFrame` output at matching `t` is identical across both rates.
"""),

    issue("FV-07", "Route line weight and per-leg colour",
          "M1 Motion feel", "A", "P1", extra_labels=["from-user-feedback"], blocked_by=["FV-03", "FV-02"], body="""
**Objective** — Routes currently read as thin and uniform. The reference uses a
distinct saturated hue per leg at a noticeably heavier weight, building a
coloured web as the trip accumulates.

**What the product owner asked for** — "the travel path line could be thicker,
we could maybe create a settings tab for the thickness".

**Scope**
- Assign a colour per leg from a cycling palette, carried in feature properties and read via `['get', 'color']`. Colour must be stable across edits and survive reordering.
- Raise the default line weight. Reference measures ~8px at 1920 wide; express as a zoom-interpolated width, not a constant.
- Expose weight as a store setting with a sensible range (FV-14 builds the control).
- Drop the current glow layer if it muddies the heavier line — judge against the reference.

**Palette starting point** (sampled from the reference, treat as draft):
`#4A9EFF #FF9F45 #3ECF8E #F2617A #B38CF5 #FFD84A #43CFD6`

**Load the `dataviz` skill before finalising the palette** and validate adjacent-hue separation plus legibility against satellite, dark and light grounds.

**Acceptance criteria**
- A 12-leg trip shows no two adjacent legs in confusable hues.
- Every colour is legible on all five basemaps.
- A leg keeps its colour when a stop is reordered or renamed.
- Line weight is adjustable and persists.

**Touches** — `src/map/layers/route.ts`, `src/map/palette.ts` (new), `src/store/style.ts`
"""),

    issue("FV-08", "Arrival ring animation",
          "M1 Motion feel", "A", "P1", extra_labels=["from-user-feedback"], blocked_by=["FV-03"], body="""
**Objective** — Add the arrival beat we are missing.

**What the product owner asked for** — "when the 3d plane / line reaches the
location, you get a little white circle radiating from the landed location
animation we are currently missing".

**Reference behaviour** — the arrived-at stop shows a white dot inside a thin
white ring; the ring expands and fades once on arrival. Visible at t=20.2s on
the Washington D.C. marker.

**Scope**
- Marker becomes dot-inside-ring.
- On arrival, the ring scales 1 → 2.2 while fading 1 → 0 over ~520ms, curve `cubic-bezier(.16, 1, .3, 1)`.
- **Driven by timeline position, not wall-clock.** Derive progress from the dwell segment's `segmentT` so scrubbing backwards replays it and export captures it identically.
- Fires once per arrival; must not retrigger while dwelling.

**Acceptance criteria**
- Scrubbing backwards and forwards across an arrival replays the ring identically.
- The ring appears in exported frames.
- No ring on the first stop's initial dwell (nothing has arrived yet).

**Touches** — `src/map/layers/stops.ts`
"""),

    issue("FV-09", "Toggle for the upcoming-route dotted line, default off",
          "M1 Motion feel", "A", "P2", extra_labels=["from-user-feedback"], blocked_by=["FV-03", "FV-07"], body="""
**Objective** — We draw a dashed preview of the not-yet-travelled route. The
reference does not. Make it opt-in.

**What the product owner asked for** — "the locations following the current next
destinations are shown with a dotted line currently, maybe we do a toggle for
this on and off, defaulted to off".

**Scope**
- Add `showUpcomingRoute` to the style store, **default `false`**.
- When off, skip the ahead layer entirely — do not just set opacity to zero, so we avoid the wasted per-frame `setData`.
- FV-14 builds the control; expose the store field and wire the layer here.

**Acceptance criteria**
- Default playback shows no dashed line.
- Toggling mid-playback takes effect immediately without disturbing the travelled route.
- With it off, no `setData` calls are made for the ahead source.
- Setting persists across reload.

**Touches** — `src/map/layers/route.ts`, `src/store/style.ts`
"""),

    # ---------------------------------------------------------------- M2 --

    issue("FV-10", "HUD renderer",
          "M2 Visual parity", "B", "P0", blocked_by=["FV-04"], body="""
**Objective** — Build the screen-space drawing system the on-map readouts need.
Required because DOM cannot be captured into the video (see FV-04).

**Scope**
- Declarative element list drawn to the HUD canvas, each a pure `(state, t) => draw` function.
- Shared helpers: text with shadow, easing curves, DPR-correct scaling.
- **All sizes expressed as a fraction of output height, never pixels** — the same spec must hold at 720p and 4K, and at 9:16 as well as 16:9.

**Acceptance criteria**
- Adding an element requires touching no existing element.
- Output is identical in preview and export (frame hash).
- Rendering at 720p and 4K produces visually identical composition.

**Touches** — `src/hud/**`

**Must not touch** — `src/map/**`, `src/store/**`
"""),

    issue("FV-11", "Distance-travelled readout on arrival",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"], blocked_by=["FV-10", "FV-27"], body="""
**Objective** — Show the distance covered, as the reference does.

**What the product owner asked for** — "after reaching each location a white
text appears at the lower middle of the screen which indicates the distance in
km travelled, ideally whole number and can be rough-ish estimates, it's just
for the visual effect".

**Reference behaviour** — `+161 km` in light-weight white, lower-centre, with
`km` at roughly 45% of the numeral size. Visible at t=20.2s.

**Note a difference from the reference** — mult counts the value up *during* the
leg. The product owner has asked for it to appear *on arrival*. **Follow the
product owner's spec**: show it on arrival, hold, then fade before the next
departure.

**Scope**
- Draw `+<whole km>` lower-centre on arrival at each stop.
- Whole numbers only; rounding is fine — this is a visual beat, not a readout.
- Respect a km/mi unit setting.
- Tabular figures so digits do not jitter.

**Acceptance criteria**
- Value matches that leg's `distanceKm` rounded to a whole number.
- Appears on arrival, not during flight; fades before the next leg starts.
- Nothing shown on the first stop (no distance travelled yet).
- Identical in preview and export.

**Touches** — `src/hud/elements/DistanceReadout.ts`

**Explicitly out of scope** — the cumulative end-of-video statistics panel. The product owner has declined that feature; do not add it.
"""),

    issue("FV-12", "Place labels: pills with country flags",
          "M2 Visual parity", "A", "P1", blocked_by=["FV-03", "FV-08"], body="""
**Objective** — Replace plain halo text with the reference's pill labels.

**Reference behaviour** — translucent rounded pill, country flag emoji, bold
white name, soft shadow. Marker is a white dot below it.

**Scope**
- Pre-render each pill (flag + text + background) to an offscreen canvas, register via `map.addImage()`, place with a symbol layer's `icon-image`. This gives colour emoji and pixel control **while keeping MapLibre's collision engine and horizon occlusion** — which a DOM overlay would lose, and which a glyph-based `text-field` cannot do for colour emoji.
- Flag comes from `stop.countryCode`, which Photon already returns and `trip.ts` already stores but nothing reads.
- Invalidate the sprite cache on rename and on devicePixelRatio change.

**Acceptance criteria**
- Colour flag emoji renders correctly.
- Overlapping labels are suppressed by collision, not drawn on top of each other.
- Labels occlude correctly behind the globe's horizon.
- Renaming a stop updates its pill without a full style reload.
- No sprite leak: adding and removing 50 stops leaves the image registry at its starting size.

**Touches** — `src/map/layers/stops.ts`, `src/map/sprites/**` (new)
"""),

    issue("FV-13", "Move the vehicle into the map canvas with 3D sprites",
          "M2 Visual parity", "A", "P0", blocked_by=["FV-03", "FV-04"], body="""
**Objective** — Fix the confirmed bug that the vehicle never appears in exports,
and upgrade it to match the reference.

**The bug** — the plane is a `maplibregl.Marker`, a DOM element over the canvas.
`canvas.captureStream()` captures only the WebGL canvas. Verified: exported
frames show the trail terminating at an empty tip.

**Scope**
- Replace the DOM marker with a symbol layer, `icon-rotate` bound to heading.
- Shaded 3D-looking sprites per transport mode — the reference uses a rendered aircraft model, not a flat glyph. All five modes (plane, train, car, boat, walk) need artwork.
- Sprite scales with zoom within sensible bounds.

**Acceptance criteria**
- **The vehicle is present in exported frames** — assert against a frame hash, this is the whole point.
- Rotation is correct across the antimeridian.
- All five transport modes have artwork at 1× and 2× DPR.
- Hidden during dwell, as today.

**Touches** — `src/map/layers/vehicle.ts`, `public/transports/**` (new)
"""),

    issue("FV-14", "Settings panel",
          "M2 Visual parity", "C", "P1", extra_labels=["from-user-feedback"], blocked_by=["FV-02", "FV-06", "FV-07", "FV-09"], body="""
**Objective** — Give the new options a home. Several issues add settings that
currently have nowhere to live.

**What the product owner asked for** — "we could maybe create a settings tab for
the thickness", plus a toggle for the dotted upcoming-route line.

**Scope** — a grouped panel covering:
- **Route**: line weight (FV-07), show upcoming route (FV-09, default off), palette choice
- **Playback**: preview fps (FV-06, default 24)
- **Export**: fps (default 60), aspect, resolution (FV-15 fills these in)
- **Units**: km / mi (FV-11)
- **Overlays**: distance readout on/off, country titles on/off

**Acceptance criteria**
- Every setting persists across reload.
- Changing a setting takes effect immediately, with no replay restart.
- Full keyboard operation; every control labelled.
- Panel does not crowd the map — it collapses, and the map stays the dominant surface.
- Settings the current build does not yet support are absent, not disabled-and-mysterious.

**Touches** — `src/ui/SettingsPanel.tsx` (new), `src/store/style.ts`, `src/store/playback.ts`
"""),

    # ---------------------------------------------------------------- M3 --

    issue("FV-15", "Aspect ratio and resolution presets",
          "M3 Output", "B", "P0", blocked_by=["FV-04", "FV-06", "FV-05", "FV-27"], body="""
**Objective** — Output is currently whatever size the window happens to be —
one captured file measured 4096×2497. For a tool whose purpose is shareable
clips, and whose dominant format is vertical, this is the biggest product gap
on the board.

**Scope**
- Presets: 16:9, 9:16, 1:1, 4:5 at 720p / 1080p / 4K, 30 / 60fps.
- Live safe-area framing in the editor so composition is visible *before* export.
- **Camera framing adapts to aspect rather than cropping** — a tall frame wants different pitch and zoom than a wide one. This is the part that makes vertical actually good instead of merely supported.

**Acceptance criteria**
- Output dimensions exactly match the preset, independent of window size or DPR.
- Switching aspect visibly rebalances the camera, not just the crop.
- The editor shows the active frame outline.
- A 9:16 1080×1920 export at 60fps completes and plays correctly on a phone.

**Touches** — `src/anim/export.ts`, `src/anim/camera.ts`, `src/store/export.ts`, `src/ui/ExportPanel.tsx` (new)
"""),

    issue("FV-16", "MP4 output and quality presets",
          "M3 Output", "B", "P1", ui_pass=False, blocked_by=["FV-15"], body="""
**Objective** — WebM is awkward to post. Ship H.264 MP4.

**Scope**
- H.264 via `VideoEncoder` plus an MP4 muxer.
- Quality presets with an honest size estimate shown before export.
- Keep WebM as a fallback where H.264 is unavailable.

**Acceptance criteria**
- MP4 plays in QuickTime and uploads to Instagram and TikTok without a re-encode warning.
- Size estimate within 25% of actual.
- Codec support is detected, not assumed; unsupported combinations are not offered.

**Touches** — `src/anim/export.ts`, `src/anim/mux/**` (new)
"""),

    issue("FV-17", "Export progress, ETA and cancellation",
          "M3 Output", "B", "P2", blocked_by=["FV-15", "FV-16"], body="""
**Objective** — Export takes roughly 8× the clip length. That is tolerable if
the UI is honest about it and useless if it is not.

**Scope**
- Live preview of the frame being rendered.
- ETA, not just a percentage.
- Cancel that actually stops promptly and leaves no partial file.
- A completion state that offers the file rather than silently dropping it in Downloads.

**Acceptance criteria**
- ETA within 20% of actual after 10% progress.
- Cancel takes effect within one frame.
- The app stays interactive during export, or clearly explains why it cannot.

**Touches** — `src/ui/ExportDialog.tsx` (new), `src/anim/export.ts`
"""),

    # ---------------------------------------------------------------- M4 --

    issue("FV-18", "Multiple trips, undo/redo and autosave",
          "M4 Editor", "C", "P1", blocked_by=["FV-02"], body="""
**Objective** — One `localStorage` key holding one trip is not enough for a tool
people return to.

**Scope**
- Named trips in IndexedDB, with a picker.
- Command-pattern undo stack covering every edit.
- Migration from the existing `flightvis.trip.v1` key — **must not lose an existing saved trip.**

**Acceptance criteria**
- ⌘Z / ⇧⌘Z across add, remove, reorder, rename, date and mode changes.
- Undo history survives reload.
- An existing localStorage trip migrates automatically on first run.
- Switching trips mid-playback stops cleanly.

**Touches** — `src/store/trip.ts`, `src/store/history.ts` (new), `src/persist/**` (new)
"""),

    issue("FV-19", "Drag-to-reorder and inline editing",
          "M4 Editor", "C", "P2", blocked_by=["FV-02", "FV-18"], body="""
**Objective** — Reordering via arrow buttons is slow past about ten stops.

**Scope**
- Pointer-based drag and drop with **full keyboard parity** — keep the arrow buttons as the accessible path, do not remove them.
- Rename a stop in place.
- Per-leg duration override.

**Acceptance criteria**
- Keyboard reorder is announced to screen readers.
- Drag works with mouse, trackpad and touch.
- Reorder during playback does not corrupt the timeline.
- Per-leg overrides survive reorder.

**Touches** — `src/ui/StopList.tsx`, `src/store/trip.ts`
"""),

    issue("FV-20", "Import GPX, KML and GeoJSON",
          "M4 Editor", "C", "P2", ui_pass=False, blocked_by=["FV-02"], body="""
**Objective** — Let people bring routes they already have. mult.dev supports
GPX, FIT, GeoJSON and KML.

**Scope**
- Drag-and-drop with a preview-and-confirm step before anything is added.
- Track simplification — a raw GPX track is thousands of points, not a stop list.
- Clear, specific errors for malformed files.

**Acceptance criteria**
- A 10,000-point GPX imports in under 2s and simplifies to a usable stop list.
- Preview shows what will be added before it is added.
- A malformed file produces a specific message, not a generic failure.
- Import is undoable as a single operation.

**Touches** — `src/import/**` (new), `src/ui/ImportDropzone.tsx` (new)

**Note** — FIT is deliberately excluded for now; it is a binary format needing a
heavy parser. Raise a follow-up if it turns out to be wanted.
"""),

    issue("FV-21", "Search upgrade",
          "M4 Editor", "C", "P2", blocked_by=["FV-02"], body="""
**Objective** — Search works but is bare.

**Scope**
- Country flags and place-type icons in results.
- Recent places.
- Paste `lat,lng` directly.
- Graceful degradation when Photon is rate-limited or unreachable.

**Acceptance criteria**
- Fully keyboard operable, including flag and type rendering.
- Rate-limit response produces a useful message and keeps earlier results usable.
- Pasting `35.68, 139.69` adds a valid stop.

**Touches** — `src/ui/SearchBox.tsx`, `src/geo/geocode.ts`
"""),

    # ---------------------------------------------------------------- M5 --

    issue("FV-22", "SPIKE: elevated 3D arcs",
          "M5 Beyond", "A", "P1", ui_pass=False, extra_labels=["spike"], blocked_by=["FV-03"], body="""
**Objective** — Time-boxed investigation. **Outcome is a recommendation, not an
implementation.**

**The finding** — Our routes are draped flat on the ground. In the reference at
t=20.2s, the Washington D.C. ↔ University of Virginia arc (~160km) bows
noticeably *above* the terrain and descends to meet the ground at each endpoint.
At that distance a ground-draped great circle would be near-straight, so these
are elevated 3D arcs. This is a significant part of why the reference reads as
"flying" and ours reads as "sliding" — and it was not in the original gap
analysis.

**Investigate**
1. **deck.gl `ArcLayer`** interleaved via `MapboxOverlay`. Purpose-built for this. **Key risk: confirm it works with MapLibre globe projection** — interleaved mode may not support it. Verify before recommending. Cost: ~400KB.
2. **Custom MapLibre layer** drawing arcs in 3D with raw WebGL. No dependency, full control, more work, must handle depth against terrain and the globe.
3. **Do nothing** — accept flat arcs and spend the effort elsewhere.

**Deliverable**
- A working throwaway prototype of the most promising option.
- Screenshots beside the reference frame.
- A recommendation with bundle cost, globe-projection compatibility, and an estimate for the real implementation.
- A follow-up issue if the recommendation is to proceed.

**Time box** — stop and report at one working day regardless of outcome.

**Touches** — a scratch branch only. **Do not merge prototype code to `main`.**
"""),

    issue("FV-23", "3D terrain",
          "M5 Beyond", "B", "P2", blocked_by=["FV-03"], body="""
**Objective** — The reference's oblique shots show real relief. Ours are flat
imagery.

**Scope**
- MapLibre terrain from MapTiler DEM when `VITE_MAPTILER_KEY` is present.
- Graceful flat fallback when it is not — **keyless mode must remain fully functional**, it is the default experience.

**Acceptance criteria**
- Relief visible under the pitched camera when a key is present.
- No z-fighting between routes and terrain.
- Keyless mode is unchanged and shows no errors.
- The key requirement is documented in the README.

**Touches** — `src/map/basemaps.ts`, `src/map/terrain.ts` (new)
"""),

    issue("FV-24", "Shareable trip links",
          "M5 Beyond", "C", "P3", blocked_by=["FV-18", "FV-19"], body="""
**Objective** — Something mult.dev structurally cannot do: share a trip with no
account and no backend.

**Scope**
- Encode the whole trip into the URL fragment, compressed.
- Opening the link loads it, fully editable.
- No network round-trip, no storage, nothing leaves the device.

**Acceptance criteria**
- A 20-stop trip fits in a URL that survives being pasted into a chat app.
- Round-trips exactly: encode → decode → identical trip.
- A malformed fragment fails gracefully to an empty editor.

**Touches** — `src/share/**` (new), `src/store/trip.ts`
"""),

    issue("FV-25", "Intro sequence and country titles",
          "M5 Beyond", "B", "P3", blocked_by=["FV-10", "FV-15", "FV-05", "FV-31", "FV-32", "FV-35", "FV-36", "FV-40"], body="""
**Objective** — The reference opens with a globe-to-first-stop descent and
announces each new country. We have an unstyled zoom and no titles.

**Scope**
- Intro: descent from globe to the first stop with the country title held beneath it.
- Country announcement on entering a new country: flag plus name, 400ms in / 900ms hold / 500ms out.
- Both suppressible from settings.

**Acceptance criteria**
- Intro duration is a fraction of total duration, not a constant.
- Country title fires only on a genuine change — no flicker on same-country legs.
- No black frames at the head of the export.
- Both default on but can be turned off.

**Touches** — `src/hud/elements/CountryTitle.ts`, `src/anim/camera.ts`

**Not in scope** — the closing statistics screen, which is FV-35.
"""),

    issue("FV-26", "Elevated 3D arcs (custom layer)",
          "M2 Visual parity", "A", "P1", blocked_by=["FV-04", "FV-07", "FV-09", "FV-27"], body="""
**Objective** — Routes bow above the ground like the reference, instead of
sliding along it. This is the implementation of the FV-22 spike's
recommendation (see the comment on #22 and branch `spike/fv-22-elevated-arcs`).

**The finding** — The spike proved a custom MapLibre layer in raw WebGL places
arcs correctly on the v6 globe, is occluded by the globe's depth buffer, hashes
identically on scrub, costs ~4KB, and matches the reference DC ↔ UVA arc at
t=20.2s. deck.gl `MapLibreOverlay` also works but costs 347KB gzipped, its
ArcLayer launches near-vertically, loops long legs into space and cannot draw a
partially-progressed arc. Decision: custom layer.

**Scope**
- Port the spike's `ArcLayer3D` into the layer registry behind
  `install / update / setTheme / destroy`.
- Arc height `H(d) = 0.2·d / (1 + d/4000km)` with a sine profile; record the
  curve in `docs/SPEC.md`.
- Per-leg colour and weight come from the same properties FV-07 emits; ribbon
  width is a fraction of output height.
- Drawn progress comes from frame state (timeline position), never wall clock.
- Depth test on, so far-side legs are hidden behind the globe.
- Rebuild GPU resources on style reload and on WebGL context loss.

**Acceptance criteria**
- Screenshot beside the reference at t=20.2s shows a matching bow.
- Far-side legs hidden on the whole-globe view.
- Scrub-to-t and play-to-t produce identical canvas hashes.
- Preview and export agree by frame hash.
- No regression on the 50-stop performance fixture.

**Touches** — `src/map/layers/arc3d.ts` (new), `src/map/layers/index.ts`, `src/map/layers/route.ts`, `docs/SPEC.md`

**Follow-up, not in scope** — vehicle and place pills riding at the arc height
`h(s)` rather than on the ground.
"""),

    issue("FV-27", "Auto pacing: per-flight duration, eased velocity, no pauses",
          "M1 Motion feel", "B", "P1", ui_pass=False, extra_labels=["from-user-feedback"],
          blocked_by=["FV-05", "FV-08"], body="""
**Objective** — Requested by the product owner, 2026-12-30. Today every flight
is a slice of one fixed total duration, so pacing shifts whenever a stop is
added. Auto pacing gives each flight its own duration and velocity profile, and
the total becomes the sum. This is the **sanctioned change to the frozen
`timeline.ts`** (and a second sanctioned change to `camera.ts`), authorised by
the product owner.

**1 · Per-flight duration** (seconds, `d` = great-circle km)

`T(d) = 1 + 2·√(d / 20000)`, clamped to `[1, 3]`. Short hops never drop below
1 s; long flights take slightly longer while travelling proportionally faster.

**2 · Per-flight easing** (`t` = normalised elapsed time, `f` = path fraction)

`f(t) = 0.5·t + 0.5·(1 − cos πt)/2`, so `f'(t) = 0.5 + (π/4)·sin πt`: velocity
50% → 129% → 50% of the mean. Replaces smoothstep **in auto mode only**;
manual mode keeps smoothstep so existing trips look unchanged. Easing never
changes a flight's duration.

**3 · Seamless transitions**
- In auto mode, **no dwell between flights**: the next flight departs on
  arrival. The first dwell (intro) and the last dwell (outro) stay.
- The camera must be continuous across every leg boundary. Today `zoomFor()`
  ends a leg at `restZoom(cruise(inbound))` and starts the next at
  `restZoom(cruise(outbound))` — a jump that a dwell used to hide. Make the
  boundary zoom one value shared by both legs (e.g. derived from both
  neighbours) so position, zoom and pitch are C0-continuous.
- **Arrival effects must not depend on dwell segments.** The arrival ring
  (FV-08) reads its age from `segmentT × dwell.durationMs` and would never fire
  with zero dwells. Add `arrivalAgeMs` (time since the most recent arrival, or
  null) to `FrameState` and key the ring on it, so it plays over the start of
  the next flight. FV-11's distance readout will use the same field.

**4 · Total duration** — in auto mode `totalMs` = intro + Σ T(dᵢ) + outro.
Adding or removing a flight must not change any other flight's duration.
Manual mode (today's fixed total) is unchanged.

**API** — `TimelineOptions` gains `pacing: 'auto' | 'manual'` (default
`'manual'` here; the UI issue FV-28 flips the default for new trips). Record
`T(d)`, `f(t)` and the boundary-zoom rule in `docs/SPEC.md`.

**Acceptance criteria**
- Unit tests: T(0)=1, T(20000)=3, clamped beyond; f(0)=0, f(1)=1, f'(0)=0.5,
  f'(0.5)≈1.285; adding a stop leaves every other leg's duration identical.
- Camera continuity test: sample both sides of every leg boundary at ±0.5 ms;
  zoom, centre and pitch differ by less than a frame's worth of motion.
- Arrival ring visible after each arrival in auto mode; scrub back reproduces it.
- Manual mode output is byte-identical to before (existing tests unchanged).
- Preview and export agree by frame hash in auto mode.

**Touches** — `src/anim/timeline.ts`, `src/anim/timeline.test.ts`, `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/map/layers/arrivalRing.ts`, `src/map/layers/arrivalRing.test.ts`, `docs/SPEC.md`
"""),

    issue("FV-28", "Auto / Manual pacing control and total-duration readout",
          "M1 Motion feel", "C", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-27", "FV-14", "FV-18"], body="""
**Objective** — Expose FV-27's pacing modes in the editor.

**Scope**
- `pacing: 'auto' | 'manual'` in the playback slice; persisted with the trip
  (optional field — saves without it load as `manual`, so existing trips keep
  their look). **New trips default to `auto`.**
- Settings: an Auto / Manual segmented control. In auto, the length slider is
  replaced by a read-only computed total ("Total 0:23 · auto"); in manual, the
  slider works as today.
- The total updates live as stops are added and removed.
- Undo history records a pacing change as one step.

**Acceptance criteria**
- Switching modes mid-playback keeps the playhead on the same stop/leg.
- Old saves load unchanged in manual; a new trip opens in auto.
- Keyboard-operable control; follows `uianitvibe.md`.

**Touches** — `src/store/playback.ts`, `src/store/derived.ts`, `src/ui/SettingsPanel.tsx`, `src/persist/schema.ts`, `src/store/savedTrip.ts`
"""),
    issue("FV-29", "Stop markers: ring contrast, height-relative sizes, label fade",
          "M2 Visual parity", "A", "P1", blocked_by=["FV-27", "FV-12"], body="""
**Objective** — Close the pass-2 follow-ups on FV-08 and FV-12 (PR #46). FV-08
was **not signed off**.

**Findings from the UI pass**
- The white arrival ring is effectively invisible on Satellite, Hybrid, Light
  and Topo at 80 ms after arrival; only Dark reads. Needs a contrasting casing
  or a basemap-aware colour, validated on all five basemaps.
- Ring radius (9.5) and the stop dots are CSS pixels, violating invariant 4.
  Convert both to fractions of output height, together, so they stay in
  proportion.
- `prefers-reduced-motion` is not honoured by the ring. Under reduced motion,
  show a static marker in the editor preview (export is unaffected — it is a
  video).
- The 280 ms pill label fade in `docs/SPEC.md` §4 is not implemented. It must
  be a pure function of timeline position (key on `arrivalAgeMs` from FV-27),
  never a MapLibre fade.

**Acceptance criteria**
- Ring legible on all five basemaps at 80 ms and mid-ring (contact sheet in PR).
- Sizes identical as fractions of height at 720p, 1080p, 4K and 9:16.
- Label fade scrubs backwards identically (hash).
- Preview and export agree by frame hash.

**Touches** — `src/map/layers/arrivalRing.ts`, `src/map/layers/arrivalRing.test.ts`, `src/map/layers/stops.ts`, `src/map/sprites/pill.ts`
"""),
    issue("FV-30", "Arrival feel: stronger ring, flagless labels, eased appearance, larger text",
          "M2 Visual parity", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-29", "FV-11"], body="""
**Objective** — Product-owner feedback on the merged state, 2026-12-30.

**Changes**
1. **Arrival ring thicker and brighter.** Today (FV-29) it is 2.5/1080 wide and
   is nearly gone ~150 ms after arrival (SPEC §4 opacity curve: 13% at 150 ms).
   Make it visibly thicker and brighter (a soft glow is fine) and retune the
   curve so it reads as a glowing expanding circle. Validate on all five
   basemaps with a contact sheet.
2. **Remove the flags from place labels.** Name only. Drop the emoji/badge
   flag path from the pill sprite and its tests; recompute pill padding.
3. **Eased appearance for all location information.** On arrival, the place
   label (and any other per-stop text) eases in like the distance readout
   (FV-11): opacity plus a slight rise or scale, ~280 ms ease-out, keyed on
   `arrivalAgeMs`. No location text may pop in on a single frame.
4. **Brighter, larger text** for place labels and the distance readout.
   Record the new sizes (fractions of output height) and colours in
   `docs/SPEC.md`.

**Invariants** — every effect a pure function of timeline position; sizes
are fractions of output height; preview and export agree by frame hash.

**Acceptance criteria**
- Contact sheet, five basemaps, at arrival +80 ms / +250 ms / +500 ms.
- Scrub backwards through an arrival: identical hashes.
- Screenshots beside the reference at t≈20.2 s.

**Touches** — `src/map/layers/arrivalRing.ts`, `src/map/layers/arrivalRing.test.ts`, `src/map/layers/stops.ts`, `src/map/sprites/pill.ts`, `src/map/sprites/pill.test.ts`, `src/hud/elements/DistanceReadout.ts`
"""),

    issue("FV-31", "Flight camera: distance-aware eased zoom, and a short arrival hold",
          "M1 Motion feel", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-27", "FV-15"], body="""
**Objective** — Product-owner feedback, 2026-12-30: during a flight the camera
zooms out too far, even on long legs, and the zoom should be eased and depend
on how far the next location is.

**Changes**
1. **Zoom-out depends on leg distance, and is shallower.** Today a leg pulls
   from `restZoom = cruise + 2.6` out to `cruise = log2(50000/km) − 1.4`. A
   short hop should barely pull back; a long flight pulls back only enough to
   keep both ends in a comfortable frame. Calibrate against the reference:
   measure the reference's apparent zoom at mid-flight for a short leg (~160 km,
   t≈20 s) and a long one, and fit the curve to that. Record it in
   `docs/SPEC.md` §4.
2. **Eased zoom.** The in-flight zoom profile is a smooth ease-out-then-in with
   zero slope at both ends in **both** pacing modes (FV-27 did this for auto
   only). Keep FV-27's shared boundary zoom so legs join without a jump, and
   keep FV-15's aspect-aware framing.
3. **Arrival hold in auto pacing.** After each arrival, hold
   `arrivalHoldMs` before departing — the owner asked for **0.02 s**. Make it
   a named SPEC token so it is one-line tunable; at 60 fps 20 ms is ~1 frame,
   so confirm the value with the owner in the PR. The hold adds to the auto
   total; manual mode is unchanged (it already dwells).

**Acceptance criteria**
- Unit tests: zoom continuous and C1 at every boundary in both modes; peak
  zoom-out monotone in distance; a ~100 km hop pulls back < 1 zoom level.
- Side-by-side with the reference at a short and a long leg (mid-flight).
- Auto total = intro + Σ(T(dᵢ) + hold) + outro, within one frame (ffprobe).
- Manual mode: same totals as before; only the zoom curve changes.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/timeline.ts`, `src/anim/timeline.test.ts`
"""),
    issue("FV-32", "Cinematic camera: decoupled spline trajectory around a wider home zoom",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-31", "FV-26"], body="""
**Objective** — Product-owner direction, 2026-12-30: *"the perspective should
try to remain constant and avoid zooming in and out unnecessarily with large
motions when it can just move laterally. If the following location is very
close it may zoom in; if it's medium distance it maintains the medium
perspective; if it's far it zooms out. All of these return to the medium
perspective."*

This also settles the open question from FV-31: the camera should rest
**wider** at stops (the reference rests at ≈ distance-zoom + 0.9; we rest at
+2.6), so stops no longer punch in and pull out.

**Model**
- One **home zoom** `Z_home` (the "medium perspective"), calibrated from the
  reference — measure its typical resting/cruising scale across the State
  College ↔ UVA ↔ DC section.
- For each leg, the zoom needed to keep both ends comfortably framed is
  `Z_fit(d)` (from `zoomForDistance` and FV-15's `framingFor`, aspect-aware).
- The camera's target for the leg is: `Z_home` if the leg fits at `Z_home`
  (pure lateral pan); `Z_fit(d)` < `Z_home` (zoom out) only for legs that do
  not fit; a modest zoom-in above `Z_home` only for very short legs.
- **Anticipate the next leg**: while approaching a stop, ease toward what the
  *following* leg needs, so a short hop after a long flight does not zoom in
  then out. Always ease back to `Z_home` when nothing requires otherwise.
- All transitions eased with zero slope at joins (keep FV-27/31's continuity
  guarantees and the 20 ms arrival hold — **confirmed by owner as one frame**).
- Pure function of timeline position; no damping state.

**Acceptance criteria**
- On a trip of mostly medium legs the zoom stays within ±0.15 of `Z_home`
  throughout (plot zoom vs time in the PR).
- A short hop zooms in only if it is below a documented threshold; a long leg
  zooms out and returns.
- Zoom continuous and C1 at every boundary, both pacing modes.
- Side-by-side zoom-vs-time plot against the reference's (FV-31 built
  `zoomtrack.py`) for the same section.
- Preview and export agree by frame hash.

**Expanded scope — owner direction, 2026-12-30 (supersedes the model above
where they conflict)**

1. **Farther-out home zoom.** The current resting view is too close; start the
   medium perspective noticeably wider (calibrate against the reference).
2. **Camera–target decoupling.** The camera no longer tracks the aircraft.
   Build an independent camera trajectory from the known itinerary: keyframes
   (framing centre + zoom per stop/leg, with lead room ahead of the direction
   of travel) joined by a spline that is C¹ and preferably C² (no jerk, no
   sudden direction changes). The aircraft traverses the viewport; it is not
   pinned to centre.
3. **Temporal choreography.** Pan, zoom and aircraft progression are animated
   independently, with anticipation (start moving before departure),
   overlapping action and follow-through (settle after arrival).
4. **Damping without state.** Where corrective tracking is needed, use a
   critically damped response — computed **deterministically** as a
   closed-form/precomputed function of timeline position (e.g. convolution of
   the target path with a critically-damped kernel, sampled at a fixed
   internal step and cached per timeline). **Never frame-to-frame state:**
   scrubbing to `t` must equal playing to `t` (hard invariant 1).
5. **Keep:** the aircraft's own duration and easing (FV-27/FV-31, 20 ms hold),
   north-up bearing, FV-15 aspect-aware framing and pitch, antimeridian
   correctness, the 3D arcs staying in frame.
6. Minimise zoom oscillation between consecutive flights; preserve geographic
   context throughout.

**Additional acceptance criteria**
- Plots of camera centre path and zoom vs time, ours vs the reference.
- Aircraft screen position over a long leg shows it travelling across the
  frame with lead room, not locked to centre.
- Jerk (third derivative of centre and zoom) bounded — no spikes at stops.
- 50-stop fixture frame time within 10% of main (precompute per timeline).

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`
"""),

    issue("FV-33", "Arrival ring: a thick bright outline only — no fill, no dark border",
          "M2 Visual parity", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-30"], body="""
**Objective** — Product-owner feedback, 2026-12-30: the arrival effect should
be *a thicker ring, not a filled circle, and should not have a black border*.

Today (FV-29 + FV-30 + UI pass #60) the effect is three circle layers: a
blurred **glow** (reads as a filled disc), a dark **casing** (the black
border), and the ring. Remove the glow-as-fill and the casing; keep one
expanding, thick, bright ring stroke. If legibility on light basemaps needs
help, use the ring's own colour/opacity or a subtle same-colour soft edge on the
**stroke only** — never a dark outline, never a filled interior.

**Acceptance criteria**
- Contact sheet on all five basemaps at +80 / +250 / +500 ms: an open ring,
  hollow centre, no dark edge, legible on each.
- Ring thickness and radius remain fractions of output height.
- Scrub-back hash identical; preview and export agree.
- Layer count drops (registry draw-order test updated).

**Touches** — `src/map/layers/arrivalRing.ts`, `src/map/layers/arrivalRing.test.ts`, `src/map/layers/registry.test.ts`
"""),
    issue("FV-34", "Vehicle flies at arc height as a tilted 3D model, with arrival fade-out / delayed fade-in",
          "M2 Visual parity", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-26", "FV-13"], body="""
**Objective** — Product-owner direction, 2026-12-30: *"it should fly with arc
height with slight tilt, you may need a 3D model for this. Once you hit a
location, have the transport object fade, then fade in with a delay as the next
path starts — maybe after the first 5% of the path time."*

Today (FV-13) the vehicle is a MapLibre symbol layer on the ground, so it sits
visibly below FV-26's elevated arcs (≈3% of frame height mid-flight on long
legs). Symbol layers cannot be elevated, so the vehicle must be drawn in 3D.

**Scope**
1. **Altitude.** The vehicle's position is the arc point at the same eased path
   fraction the arc head uses (`arc3d.ts`, `H(d) = 0.2·d/(1+d/4000km)`, sine
   profile), so vehicle and arc head coincide exactly.
2. **Slight tilt.** Orientation = great-circle heading + pitch along the arc
   tangent (nose up climbing, level at apex, nose down descending), scaled down
   so it reads as a *slight* tilt; optional small bank in turns. Record the
   factor in `docs/SPEC.md`.
3. **3D model.** Evaluate (a) drawing a low-poly mesh in raw WebGL inside the
   existing custom-layer pass, versus (b) three.js in a MapLibre custom layer.
   Prefer the option with the smaller bundle that works on the **v6 globe**
   (prove it — FV-22 showed that "works on mercator" is not enough), occludes
   behind the horizon, and survives context loss / style reload. The model must
   be **original** (procedural or self-authored), not copied from mult.dev.
   Size is a fraction of output height; lit so it reads on all five basemaps.
4. **Fade timing** (pure functions of timeline position, tokens in SPEC):
   - On arrival: fade out over `vehicleFadeOutMs` (short; complete within the
     arrival window, before the next departure's fade-in begins).
   - Next leg: invisible for the first `vehicleFadeInDelay = 5%` of the leg's
     duration, then fade in over `vehicleFadeIn` (e.g. a further 8% of the leg).
   - First leg: same rule from departure. Both pacing modes.
5. **Ground modes.** Decide and justify how train/car/boat/walk legs behave
   (ride their arc, or a near-zero arc) — flag in the PR.
6. Retire or demote the ground symbol vehicle (keep only as WebGL1 fallback).

**Acceptance criteria**
- Mid-flight screenshots on a long and a short leg: the vehicle sits on the arc
  head, nose following the curve with a visible but slight tilt.
- Whole-globe view: vehicle hidden behind the horizon when its leg is.
- Fade sequence frame strip around an arrival: out → invisible → in at 5%.
- Scrub-back hash identical; preview and export agree by frame hash.
- Visible in an exported MP4 (decode a frame), at 16:9 and 9:16.
- 50-stop fixture frame time within 10% of main.

**Touches** — `src/map/layers/vehicle.ts`, `src/map/layers/vehicle3d.ts`, `src/map/layers/vehicle3d.test.ts`, `src/map/layers/arc3d.ts`, `public/models/**`
"""),
    issue("FV-35", "Closing screen: settle on the trip's centre of gravity and reveal trip statistics",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-32", "FV-11"], body="""
**Objective** — Product-owner direction, 2026-12-30, **reversing the earlier
decision to decline a statistics outro.** At the end of the trip the camera
pulls back to a closing composition and the trip's totals appear as it slows
to a stop. Reference: the final frames of `multidevsample.mp4` (four totals in
a row — `9 PLACES · 14 FLIGHTS · 1 COUNTRY · 5 540 KM` — large numerals over
small tracked caps labels, lower third, over the zoomed-out globe).

**Camera (outro)**
- Zoom out and centre **toward, but not exactly on,** the most frequently
  visited place (visit-count weighted), while fitting as many visited places
  as possible. Concretely: centre = blend of the visit-weighted centroid and
  the most-visited stop; zoom = the tightest that frames all stops, **clamped
  by a maximum zoom-out** (`outroMaxZoomOut`, SPEC token) so a world trip does
  not become a tiny dot.
- **Slow to a stop**: the pull-back eases out to zero velocity exactly when
  the timeline ends (no hard stop, no drift after).
- Continuous with FV-32's camera trajectory (C¹ at the join; built on its
  spline/keyframe model, not bolted on).
- Pure function of timeline position; aspect-aware (16:9 and 9:16).

**Statistics overlay (HUD element)**
- Appears while the camera is slowing: each column eases in (fade + slight
  rise, like the FV-11 readout), staggered left to right; fully shown before
  the final frame. Optional count-up of numerals if it stays deterministic.
- Columns, left → right: **places** (unique stops), **transport**, **countries**
  (unique country codes), **distance** (total km, grouped digits `5 540`, or mi
  per the unit setting).
- **Transport column:** one row per mode actually used (flights, train rides,
  drives, boat trips, walks — wording in SPEC), **stacked vertically, the
  largest total at the bottom**, modes with zero omitted. A trip using one mode
  shows a single row, matching the reference.
- Singular/plural labels (`1 COUNTRY`, `2 COUNTRIES`).
- Sizes are fractions of output height; lower-third placement; legible on all
  five basemaps; must not collide with place pills in the final frame.

**Timing** — the outro window may need lengthening so the reveal is readable;
make it a SPEC token and include it in both pacing modes' totals.

**Acceptance criteria**
- Unit tests: stats (unique places, per-mode counts and stacking order, unique
  countries, km total) on fixtures incl. revisits and multi-mode trips; outro
  framing clamps at the max zoom-out; velocity → 0 at the end.
- Final-frame screenshots at 16:9 and 9:16 beside the reference's last frame.
- Frame strip of the reveal; scrub-back hash identical; preview and export
  agree; the exported MP4's last frame shows the full stats.

**Touches** — `src/anim/camera.ts`, `src/anim/cameraPath.ts`, `src/anim/stats.ts`, `src/anim/stats.test.ts`, `src/hud/elements/TripStats.ts`, `src/hud/elements/TripStats.test.ts`
"""),
    issue("FV-36", "Camera refinement: subtler tilt and zoom, capped and deferred anticipatory zoom-out",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-32", "FV-35"], body="""
**Objective** — Product-owner feedback on FV-32, 2026-12-30: the new camera
behaviour is better overall; keep it, but dial back its intensity and refine
the anticipatory zoom-out between flights of very different lengths. **The
current flight always keeps visual priority; the upcoming flight only subtly
influences position and zoom.**

**Changes**
1. **Subtler perspective.** Slightly reduce camera pitch (FV-15 `framingFor`)
   and the overall zoom amplitude (deviations from `Z_home`, both zoom-in on
   short hops and zoom-out on long legs). Record the new factors in SPEC §4.
2. **Cap the anticipatory zoom-out.** While flying (or arriving from) the
   current leg, the camera may pre-zoom toward the next leg's framing only up
   to a maximum relative to the *current* leg's own ideal framing — e.g.
   `Z ≥ Z_fit(current) − Δmax` — so a much longer upcoming flight never makes
   the current flight hard to see.
3. **Defer the remainder.** Whatever zoom-out the next leg still needs happens
   *during* that leg, progressing with the aircraft toward its ideal framing.
4. **No hard clamps.** Apply the cap with a smooth saturating function
   (soft-min / smooth-step blend), keeping zoom C¹ (preferably C²) everywhere —
   no kinks, no sudden zoom-velocity changes, no visible state switches.
5. Keep everything else from FV-32 (decoupled spline centre, lead room,
   stateless damping, home zoom 7.2 unless retuned) and FV-35's outro.

**Acceptance criteria**
- Unit tests: for a short leg followed by a much longer leg, zoom during the
  short leg never goes below `Z_fit(short) − Δmax`; the remaining zoom-out
  completes within the long leg; zoom and its first derivative continuous at
  every join (second derivative bounded).
- Zoom-vs-time plot before/after on a short→long→short trip, plus the FV-32
  reference trip, against the reference track.
- Side-by-side frames at the end of the short leg (current flight clearly
  visible) and mid long leg.
- Preview and export agree by frame hash; scrub equals play.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`
"""),
    issue("FV-37", "Adaptive zoom range and short-distance framing",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-36"], body="""
**Objective** — Product-owner comparison against the reference, 2026-12-31.
Biggest remaining gap: at 6–7 s the Pittsburgh → Carnegie Mellon hop is barely
larger than the aircraft; mult.dev zooms in far enough to show streets. Refine
the FV-32/36 camera — **no rewrite**; keep the decoupled spline centre,
stateless damping, home zoom and FV-35 outro.

**Changes**
1. **Raise the zoom-in ceiling for short legs.** FV-32 capped zoom-in at 3
   levels (× FV-36's 0.85 amplitude). Replace the cap with framing-driven zoom,
   bounded only by the basemap's usable max zoom (verify the five basemaps by
   content at that zoom — no blank/upsampled tiles).
2. **Frame in screen space.** Choose zoom so the projected endpoint separation
   is ~25–40 % of the frame's *short side* (holds at 16:9 and 9:16), using the
   actual camera pitch, not great-circle km alone.
3. **Defer anticipatory zoom-out** until the current leg is sufficiently
   complete (e.g. ≥ 60–70 % progress), building on FV-36's soft cap.
4. **Local clusters keep local zoom.** Consecutive legs within the same area
   (all within a few × the short-leg span) stay at the local framing instead
   of returning to home between them. This intentionally refines the earlier
   "always return to medium" rule for clusters only.
5. Smooth (C¹, preferably C²); no hard clamps; pure function of timeline time.

**Acceptance criteria**
- Side-by-side vs the reference at 6–7 s (Pittsburgh → CMU): streets visible,
  leg spans 25–40 % of the short side.
- Zoom-vs-time plot on the reference trip and a cluster trip, before/after.
- Unit tests: screen-space span within band for short legs at 16:9 and 9:16;
  cluster legs never return to home between themselves; zoom C¹ at joins.
- Five basemaps checked at the new max zoom; preview = export by hash.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`
"""),

    issue("FV-38", "Adaptive label scaling, typography and short names",
          "M2 Visual parity", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-34", "FV-12", "FV-29", "FV-30"], body="""
**Objective** — Product-owner comparison, 2026-12-31: pills keep a near-constant
screen size, so they dominate zoomed-out views (and compete with the outro
stats). Scale them with zoom, within bounds.

**Changes** (sizes are fractions of output height — hard invariant 4; the
owner's 1080p pixel suggestions are converted)
- Font size interpolates with zoom between **min 0.030 H** (≈ 32 px @1080) and
  **max 0.041 H** (≈ 44 px @1080); padding and corner radius scale with it.
- **Max pill width 28 % of frame width**; longer names ellipsize or switch to
  the short name.
- **Background opacity 0.60–0.75** (pick by contrast check on all five basemaps).
- **Short names for distant views**: derive deterministically —
  parenthesised code first (`LAX airport (LAX)` → `LAX`), else the part before
  the first comma — and crossfade full ↔ short across a zoom band (no pop).
  A user-editable short-name field is out of scope (trip model, lane C); note
  it as a follow-up.
- Interpolation smooth and a pure function of timeline position. Render each
  size/name variant once (sprite cache), select/scale via `icon-size` /
  opacity expressions — no per-frame re-rasterising.

**Acceptance criteria**
- Contact sheet: close, medium, globe views × five basemaps, 16:9 and 9:16.
- Unit tests: size bounds, short-name derivation table, width cap.
- No pill exceeds the width cap; 50-stop fixture within 10 % of main.
- Preview = export by hash; scrub = play.

**Touches** — `src/map/sprites/pill.ts`, `src/map/sprites/pill.test.ts`, `src/map/sprites/spriteSet.ts`, `src/map/layers/stops.ts`, `src/map/labelText.ts`, `src/map/labelText.test.ts`
"""),

    issue("FV-39", "Deterministic label placement: collision avoidance and hierarchy",
          "M2 Visual parity", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-38"], body="""
**Objective** — Product-owner comparison, 2026-12-31: at 7 s, 16.4 s and 18 s
labels overlap the aircraft or are clipped by the frame edge.

**Key constraint.** Pills currently rely on MapLibre's own symbol collision
(`icon-allow-overlap: false`). That placement depends on *previous frames*,
which breaks hard invariant 1 — it is the most likely cause of the
unreproducible manual-mode outro hash mismatch (see STATUS loose ends).
Replace it with our own placement that is a **pure function of
(timeline time, camera pose, frame size)**; set MapLibre to
allow-overlap/ignore-placement for pills.

**Changes**
- Screen-space collision against other pills, the **vehicle's projected
  position** (from `vehicle3d`'s pure position function), and HUD regions
  (distance readout, outro stats band).
- Candidate anchors around each stop (e.g. 8 positions); choose by cost.
- **Priority:** current destination > departure > others; historical labels
  progressively fade with recency.
- **5 % safe margin** at every frame edge (16:9 and 9:16) — nothing clipped.
- **No flicker without state:** evaluate placement on a coarse fixed time grid
  (and at arrivals), then interpolate offsets/opacity smoothly between grid
  points — hysteresis that is still a pure function of `t`.

**Acceptance criteria**
- Frames at the reference's 7 s, 16.4 s and 18 s: no overlap with the aircraft,
  nothing clipped.
- Unit tests: placement deterministic for a given `t`; safe margin respected;
  priority order; no anchor switch without a smooth transition.
- Scrub = play including manual-mode outro (re-run FV-34's scrub probe);
  preview = export by hash; 50-stop fixture within 10 % of main.

**Touches** — `src/map/layers/stops.ts`, `src/map/labelPlacement.ts`, `src/map/labelPlacement.test.ts`
"""),

    issue("FV-40", "Cinematic outro phases and statistics presentation",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-37", "FV-39", "FV-50"], body="""
**Objective** — Product-owner comparison, 2026-12-31: FV-35's outro is
structurally close, but at 21–23 s the Los Angeles label is cut off and
oversized labels compete with the statistics.

**Four phases** (SPEC tokens; `OUTRO_MS` becomes their sum, ≈ 4.5 s, in both
pacing modes)
| Phase | Duration | Behaviour |
|---|---|---|
| Final arrival | 0.5 s | destination settles |
| Pull-back | 1.2–1.8 s | smoothly reveal the completed journey |
| Stats reveal | 0.6–0.8 s | fade in and count up |
| Final hold | 1.5–2.0 s | completed composition held still |

**Changes**
- Frame the completed route **above the stats band** (accounting for the
  5 % safe margin and pill extents from FV-39), keeping FV-35's
  most-visited bias and max zoom-out.
- Shrink endpoint labels during the pull-back; fade intermediate labels.
- All counters finish on the same frame.
- **Tabular numerals**: draw digits in fixed-width cells so counting never
  shifts horizontally (canvas has no reliable `font-variant-numeric`).
- Subtle dark gradient behind the stats band for readability (fraction of
  height; check all five basemaps).
- **Per-mode counts lay out in one horizontal row** inside the stats band
  (today they stack vertically over the globe — seen during FV-38; owner
  confirmed 2026-12-31). Wrap to two rows only when 9:16 width forces it.

**Acceptance criteria**
- Final frame beside the reference's at 16:9 and 9:16: no clipped labels,
  labels don't compete with stats.
- Unit tests: phase boundaries, counters synchronous, digit x-positions
  constant while counting, camera velocity → 0 before the hold.
- Exported MP4 last frame decoded; scrub = play (manual and auto);
  preview = export by hash.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/timeline.ts`, `src/hud/elements/TripStats.ts`, `src/hud/elements/TripStats.test.ts`, `src/map/labelPlacement.ts`
"""),

    issue("FV-41", "Arrival and departure choreography",
          "M2 Visual parity", "B", "P2", extra_labels=["from-user-feedback"],
          blocked_by=["FV-39", "FV-40", "FV-29", "FV-30", "FV-33", "FV-48"], body="""
**Objective** — Product-owner comparison, 2026-12-31: mult.dev gives each
destination a little more time to register; ours can feel rushed, especially
on consecutive short flights. Keep camera motion continuous.

**Constraint.** The owner's auto-pacing spec (FV-27) says *no artificial
pauses* and confirmed a 20 ms hold. So "settling" here is perceptual —
camera follow-through and label/pulse timing — not stopping the aircraft.
Keep `T(d)` and `f(t)`. If a longer hold still looks better, expose it as
`ARRIVAL_HOLD_MS` evidence (side-by-side 20 ms vs proposed) and **leave the
decision to the owner** in the PR.

**Changes**
- Reveal the destination label slightly *before* arrival (e.g. last 10–15 %
  of the leg).
- Synchronise arrival pulse, distance readout and vehicle fade-out on one
  shared arrival clock (`arrivalAgeMs`); record the offsets in SPEC.
- Smooth vehicle heading across consecutive legs (blend during FV-34's
  fade-in window, no snap).
- Fade the previous distance readout before the next flight gains
  significant speed (done by ~10–15 % of the next leg).

**Acceptance criteria**
- Frame strips around arrivals on a short→short→short sequence, before/after,
  beside the reference.
- Unit tests: reveal/fade windows, heading continuity, readout gone by the
  stated fraction.
- Scrub = play; preview = export by hash.

**Touches** — `src/hud/elements/DistanceReadout.ts`, `src/hud/elements/DistanceReadout.test.ts`, `src/map/layers/vehicle3d.ts`, `src/map/layers/vehicle3d.test.ts`, `src/map/layers/arrivalRing.ts`, `src/map/layers/arrivalRing.test.ts`, `src/map/labelPlacement.ts`
"""),

    issue("FV-42", "Bidirectional route rendering: offset reciprocal and repeated arcs",
          "M2 Visual parity", "A", "P2", extra_labels=["from-user-feedback"],
          blocked_by=["FV-41"], body="""
**Objective** — Product-owner comparison, 2026-12-31: at 2.6–3.6 s our return
flight from New York draws over the outbound blue route; mult.dev keeps both
directions visible.

**Changes**
- Detect legs sharing an endpoint pair (A→B / B→A, and repeated A→B).
- Offset each such arc laterally (rotate its plane about the A–B chord by a
  small angle), **tapered to zero at the shared endpoints**; both colours kept.
- Bound the total spread when several flights share a path (no fan-out).
- The vehicle follows the offset arc exactly (shared position function).
- Reduce the prominence of completed routes (opacity/width), current leg
  strongest.
- Offset is a function of the itinerary only — deterministic.

**Acceptance criteria**
- Frames at the reference's 2.6–3.6 s: both routes visible, distinct colours.
- Unit tests: offset zero at endpoints, symmetric for A→B/B→A, bounded for
  n repeats; vehicle on its own arc head.
- Five basemaps; scrub = play; preview = export by hash.

**Touches** — `src/map/layers/arc3d.ts`, `src/map/layers/arc3d.test.ts`, `src/map/layers/vehicle3d.ts`
"""),
    issue("FV-43", "Leg path abstraction and road routing for car legs",
          "M6 Ground transport", "C", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-18", "FV-19"], body="""
**Objective** — Product-owner request, 2026-12-31: car legs follow real roads
(like map directions) instead of an arc, in mixed itineraries. This issue
builds the data side; FV-44/45 animate and render it.

**Already exists — do not rebuild:** per-leg `mode` (`plane | train | car |
boat | walk`) in `src/trip.ts`, with a picker in `StopList.tsx`.

**Changes**
1. **`LegPath` — the shared transport abstraction.** One interface every mode
   implements: polyline (lng/lat), total length (km), cumulative arc-length
   table, `pointAt(s)`, `tangentAt(s)` for `s ∈ [0,1]` by *distance*, plus
   `kind: 'arc' | 'surface'`. Plane = great-circle (existing `greatCircle.ts`,
   unmodified); car = routed road polyline. Train/boat/walk keep great-circle
   for now, but must be addable later by adding a provider only.
2. **Road routing, keyless.** FOSSGIS OSRM
   (`routing.openstreetmap.de/routed-car`, verified 2026-12-31: Pittsburgh →
   State College 219.6 km, 3 369 points). Validate by content (hard invariant
   5): `code: "Ok"`, non-empty geometry, plausible length vs great-circle.
   Respect its fair-use policy — generic User-Agent, one request per leg
   change, debounced, abortable, never per frame. Optional keyed tier behind a
   provider interface (as MapTiler is for basemaps). Send coordinates only,
   no user data.
3. **Simplification.** Douglas–Peucker (use an existing library, e.g.
   `simplify-js` or `@turf/simplify`) with tolerance relative to the leg's
   length so bends stay recognisable; record the factor in SPEC.
4. **Cache and persist.** Geometry is fetched *before* playback, cached by
   `(from, to, mode, provider)`, persisted with the trip so reloads and export
   work offline. Recompute only the affected legs when a stop or mode changes.
   Export is disabled with a visible reason while any route is pending.
5. **No road route** (ocean crossing, unroutable point, service down): show an
   inline state on the leg ("No driving route — showing straight line") and
   fall back to a surface great-circle line, flagged approximate. Never block
   the rest of the trip.
6. **Backward compatibility:** existing trips load unchanged; plane legs
   produce byte-identical timelines (prove with the FV-27 frame-by-frame check).

**Acceptance criteria**
- Unit tests: `LegPath` arc-length and `pointAt` on synthetic polylines;
  simplification keeps endpoints and stays within tolerance; cache keying and
  invalidation; failure → fallback; old saved trips load.
- Real request evidence (fixture saved), and an offline reload showing cached
  geometry.
- `build`/`test`/`lint` green.

**Touches** — `src/geo/legPath.ts`, `src/geo/legPath.test.ts`, `src/geo/routing.ts`, `src/geo/routing.test.ts`, `src/store/routes.ts`, `src/store/routes.test.ts`, `src/store/persist.ts`, `src/ui/StopList.tsx`, `package.json`
"""),

    issue("FV-44", "Car animation: distance-based timing along the road path",
          "M6 Ground transport", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-43", "FV-40", "FV-42", "FV-51"], body="""
**Objective** — Product-owner request, 2026-12-31: car legs move through the
existing timeline and auto-duration system.

**Sanctioned core change.** This edits `src/anim/timeline.ts` (frozen except
for sanctioned issues — recorded in `CLAUDE.md`): leg distance comes from
`LegPath.lengthKm` instead of great-circle distance.

**Changes**
- **Auto mode** uses the *driving* distance in the owner's `T(d)` (FV-27);
  **Manual** keeps assigned durations. (Note: `T(d)` is tuned for flights; a
  220 km drive gets ≈ 1.2 s. Report how it reads and propose, don't change.)
- **Arc-length parameterisation:** the vehicle's position is
  `pathPointAt(f(t))` with `f` the existing easing over the whole leg, `s` by
  distance — constant speed regardless of vertex density, no slow-down at
  dense coordinates, exactly at the destination at the leg's end.
- **Progressive reveal** of the road line in sync with the vehicle, drawn on
  the surface (`kind: 'surface'`) in the arc layer's pass so ordering/occlusion
  match flights.
- Plane legs unchanged (frame-by-frame identical to main).

**Acceptance criteria**
- Unit tests: arrival at exactly the leg end; speed profile matches `f'(t)`
  within tolerance on a polyline with very uneven vertex spacing; auto total =
  sum of driving-distance durations.
- Mixed trip (plane + car) frame strip; scrub = play; preview = export by
  hash; ffprobe duration within one frame.

**Touches** — `src/anim/timeline.ts`, `src/anim/timeline.test.ts`, `src/map/layers/arc3d.ts`, `src/map/layers/arc3d.test.ts`, `src/map/layers/vehicle3d.ts`
"""),

    issue("FV-45", "Car visualisation: heading, camera and mode transitions",
          "M6 Ground transport", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-44"], body="""
**Objective** — Product-owner request, 2026-12-31: ground transport looks
right without changing the cinematic camera's character. Resolves the open
FV-34 question for cars: **cars drive on the surface, not on arcs**
(train/boat/walk unchanged until their own issues).

**Changes**
- **Heading with look-ahead.** Car heading = direction from `pointAt(s)` to a
  point a fixed *distance* ahead, averaged over a short window — anticipates
  turns, no jitter at dense vertices. Pure function of `s` (no smoothing
  state).
- **Car model/representation** consistent with FV-34's plane (original,
  lit, height-fraction size), lying on the surface (no tilt).
- **Camera decoupling for roads.** `cameraPath` follows a heavily smoothed
  version of the road path (general trajectory, not every turn). Keep FV-37's
  framing — **no extra close-ups for driving**.
- **Mode transitions.** Plane ↔ car swaps happen inside FV-34's
  arrival fade-out / delayed fade-in window — no pop.
- **Visual distinction.** Road curvature reads clearly as a road (surface
  line, no arc); width/colour per the route palette.
- **Stats.** Distance totals use `LegPath.lengthKm` (driving distance for car
  legs); per-mode counts already exist (FV-35) — verify "drives".

**Acceptance criteria**
- Frame strips on a winding road: heading follows the road without
  oscillation (plot heading vs `s`).
- Camera centre path plot: smooth over the road's turns.
- Plane → car → plane transition strip; outro shows driving km in total.
- Scrub = play; preview = export by hash; 50-stop fixture within 10 % of main.

**Touches** — `src/map/layers/vehicle3d.ts`, `src/map/layers/vehicle3d.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`, `src/anim/stats.ts`, `src/anim/stats.test.ts`, `public/models/**`
"""),

    issue("FV-46", "Region boundary highlights when the vehicle crosses into a new region",
          "M6 Ground transport", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-43", "FV-38"], body="""
**Objective** — Product-owner request, 2026-12-31: when the vehicle enters a
new country / state-province (/ city), briefly outline that region in the
active route colour.

**Visual**
- Outline only, in the active leg's colour, slight glow; transparent interior.
- Drawn **beneath** routes, vehicles and labels; above the basemap.
- Timing tokens (SPEC): fade in 250 ms, hold 500 ms, fade out 500 ms — in
  timeline time, using the existing envelope curves; gone after.

**Triggers** — precomputed per timeline, never per frame
- Sample the vehicle's path (`LegPath`, so plane and car both work) and run
  point-in-polygon against boundary data to find crossing times.
- Each region highlighted **once per trip**; ignore brief crossings (dwell
  below a threshold in km and in % of leg — SPEC tokens) and border-hugging.
- At most one highlight at a time per tier; if tiers coincide, the zoom
  hierarchy picks one.

**Zoom hierarchy** (using the camera zoom at the crossing time — pure)
| Scale | Tier |
|---|---|
| Local | City |
| Regional | State / province |
| Continental | Country |

**Data.** Natural Earth admin-0 (countries) and admin-1 (states/provinces),
public domain, simplified and quantised (TopoJSON), **lazy-loaded** — not in
the main bundle; report the byte size. City polygons have no lightweight
open source of comparable quality: deliver country + state/province, and write
the city tier up as a follow-up with a data recommendation, unless a small,
licence-clean source is found (justify it).

Build on the dormant `CountryLayer` seam (`src/map/layers/country.ts`).
FV-25's country titles should reuse the crossing table from this issue.

**Acceptance criteria**
- Unit tests: crossings found on synthetic paths; once-per-trip; brief
  crossings ignored; tier selection by zoom.
- Frame strips: a flight crossing several countries, a drive crossing a state
  line; five basemaps legible; nothing above labels/routes.
- Scrub = play; preview = export by hash; data size and 50-stop timing reported.

**Touches** — `src/map/layers/country.ts`, `src/map/layers/country.test.ts`, `src/map/regions.ts`, `src/map/regions.test.ts`, `public/boundaries/**`
"""),
    issue("FV-47", "User-editable short names for place labels",
          "M4 Editor", "C", "P2", extra_labels=["from-user-feedback"],
          blocked_by=["FV-38", "FV-39", "FV-19", "FV-43"], body="""
**Objective** — Product-owner follow-up to FV-38, 2026-12-31: FV-38 derives a
label's short name automatically (`src/map/labelText.ts`: parenthesised code,
else text before the first comma, else the full name). Let the user override it.

**Changes**
- Optional `shortName` on a stop in `src/trip.ts`; persisted and undoable
  like `name` (existing trip store paths).
- Inline edit beside the rename control in `StopList.tsx`; empty field means
  "use the automatic short name", shown as placeholder text.
- `labelText.ts` prefers the user's `shortName` when set.

**Acceptance criteria**
- Unit tests: override wins; empty falls back to the derived name; survives
  save/reload and undo.
- Keyboard path works; checked at 390 px wide.
- Pill shows the override at globe zoom; preview = export by hash.

**Touches** — `src/trip.ts`, `src/ui/StopList.tsx`, `src/map/labelText.ts`, `src/map/labelText.test.ts`
"""),
    issue("FV-48", "3D arc and vehicle layers render correctly above zoom 11 (globe→mercator transition)",
          "M2 Visual parity", "A", "P0", ui_pass=False,
          blocked_by=["FV-26", "FV-34"], body="""
**Objective** — Found by FV-37 (PR #90), 2026-12-31: at map zoom ≥ 11.05 the
custom WebGL layers break. The aircraft and the current leg's arc vanish and
the incoming leg's arc shoots vertically off-screen; at 10.98 all is correct.
MapLibre's globe projection blends toward mercator between zoom 11 and 12
(`globe` → `mercator` transition), and `arc3d.ts` / `vehicle3d.ts` appear to
assume pure-globe matrices. Street-level short-leg framing (FV-37, max zoom 12)
needs these to be correct; FV-37 merges after this.

**Changes**
- Make both custom layers correct across the whole transition: use the
  projection data MapLibre passes to custom layers each frame (the matrix /
  `transition` values in the render args, or the shader prelude helpers), not
  a globe-only matrix, so positions agree with the map at every zoom 0–14.
- Arc elevation must stay anchored to the map surface through the blend.

**Acceptance criteria**
- Frame grid at map zoom 10, 10.98, 11.05, 11.5, 12, 13 for a short hop
  (Pittsburgh → Carnegie Mellon): aircraft and arc visible and on the route.
- No change below zoom 11: frame hash equal to `main` at zoom 3, 7, 10.
- Unit tests for any new pure projection helper; scrub = play; preview =
  export by hash; WebGL1 fallback (`vehicle.ts`) unaffected.

**Touches** — `src/map/layers/arc3d.ts`, `src/map/layers/arc3d.test.ts`, `src/map/layers/vehicle3d.ts`, `src/map/layers/vehicle3d.test.ts`
"""),
    issue("FV-49", "Region highlight refinement: no city tier, thicker rounded border, fading fill",
          "M6 Ground transport", "A", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-46"], body="""
**Objective** — Product-owner review of FV-46, 2026-12-31.

**Changes**
- **Drop the city tier.** Generalise to admin-1: a highlight fires on entering
  a new state / province / region (whatever Natural Earth admin-1 calls it),
  else a new country. Remove city-tier code, constants and docs.
- **Thicker border** with **rounded line joins and caps** (`line-join: round`,
  `line-cap: round`). Width stays a fraction of output height (invariant 4) —
  propose a value roughly 2–3× today's 2/1080 and check legibility on all
  five basemaps, including the light one.
- **Fill**: the region's polygon fills with the leg colour at low opacity,
  appearing and fading **with** the outline on the same envelope
  (fade in 250 ms, hold 500 ms, fade out 500 ms — timeline time). Fill sits
  under the outline, still beneath routes, vehicles and labels.
- New values go in `docs/SPEC.md`'s "Region highlight (FV-46)" table.

**Acceptance criteria**
- Frame strip of a Paris → Warsaw flight and a Pittsburgh → Cleveland drive at
  fade-in, hold and fade-out; five basemaps; 16:9 and 9:16.
- Unit tests updated for the removed city tier; scrub = play; preview =
  export by hash.

**Touches** — `src/map/layers/country.ts`, `src/map/layers/country.test.ts`, `src/map/layers/regions.ts`, `src/map/layers/regions.test.ts`
"""),

    issue("FV-50", "Longer flights when the next leg needs a big zoom change",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-37"], body="""
**Objective** — Product-owner review of FV-37, 2026-12-31: the anticipatory
zoom-in/out looks better, but a short leg that has to zoom far in or out
(e.g. long-haul → short hop, or short hop → long-haul) still feels aggressive
because auto pacing gives it only `AUTO_FLIGHT_MIN_MS` = 1 s.

**Sanctioned `timeline.ts` change** (owner request 2026-12-31, alongside
FV-27 and FV-44).

**Changes**
- Raise a leg's minimum flight duration in proportion to the zoom change it
  must absorb relative to its neighbours. Derive that change in
  `timeline.ts` from the leg-distance ratio / distance bands (FV-37's
  < 100 km, 100–1000 km, ≥ 1000 km), not by importing `camera.ts` — the
  timeline must stay independent of the camera. E.g. extra time scales with
  `|log2(d_leg / d_neighbour)|`, capped (propose cap ≈ 2.2–2.5 s total).
- Continuous: no jump between a 99 km and a 101 km leg.
- If it helps, let `camera.ts` spread the zoom over the longer flight; keep
  FV-37's speed cap and pure-function-of-t behaviour.
- Manual pacing is unchanged unless the gain is obvious — state the choice.
- Values in `docs/SPEC.md` §4.

**Acceptance criteria**
- Zoom-vs-time plot for the reference trip and a long-haul → 5 km hop →
  long-haul trip, before/after; peak zoom rate (levels / s) lower.
- Unit tests: monotone in zoom change, capped, continuous at band edges,
  legs with no zoom change keep today's duration.
- Scrub = play; preview = export by hash; exported duration within one frame.

**Touches** — `src/anim/timeline.ts`, `src/anim/timeline.test.ts`, `src/anim/camera.ts`, `src/anim/camera.test.ts`
"""),
    issue("FV-51", "Adaptive zoom scheduling for extreme distance transitions",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-50", "FV-40", "FV-25"], body="""
**Objective** — Product-owner request, 2026-12-31. FV-37's anticipatory zoom
and FV-50's zoom-aware minimum flight work for similar-length consecutive
legs. An extreme transition (e.g. a 10,000 km flight into a 5 km drive) still
zooms in prematurely or aggressively, or hasn't finished zooming in before
the next departure.

**Sanctioned `timeline.ts` change** (owner request 2026-12-31, alongside
FV-27, FV-44 and FV-50).

**Changes** — preserve today's behaviour wherever it already works; apply these
only when consecutive legs differ greatly in distance.
- **Adaptive arrival dwell (most important).** If the zoom change into the
  next leg can't be completed within the bounded velocity during the current
  leg, extend that arrival's dwell before the next departure, by exactly the
  shortfall, capped (propose ≈ 1.5 s). Computed in `timeline.ts` from leg
  distances and bands, not by importing `camera.ts`.
- **Dynamic transition window.** The camera's zoom transition length scales
  with |target zoom change|, instead of a fixed fraction of the leg.
- **Logarithmic interpolation** of camera distance, so perceived zoom speed is
  constant. Zoom level is already log2 of scale: confirm the interpolation is
  linear in zoom, not in altitude or scale, and fix it where it isn't.
- **Bounded zoom velocity and acceleration**, regardless of the distance gap.
  Keep FV-37's speed cap and add an acceleration bound. Both are pure
  functions of t, with no damping state.
- **Minimum departure framing.** A short leg must already be framed (its
  span ≥ FV-37's target fraction of the short side, within a tolerance)
  when its departure begins.

**Expected behaviour**
| Transition | Camera |
|---|---|
| Short → short, long → long | Roughly constant zoom |
| Short → long | Gradual zoom-out during departure |
| Long → short | Gradual zoom-in during approach and arrival |
| Extremely long → extremely short | Arrival extended as needed |

**Acceptance criteria**
- Zoom-vs-time and zoom-velocity/acceleration plots, before and after, for
  the reference trip and for 10,000 km → 5 km → 10,000 km. Velocity and
  acceleration stay within bounds; the short leg is framed at departure.
- Unit tests: dwell extension is 0 for similar legs and grows with the gap,
  capped and continuous; bounds hold; departure framing holds.
- Scrub = play; preview = export by hash; exported duration within one frame.

**Touches** — `src/anim/timeline.ts`, `src/anim/timeline.test.ts`, `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`
"""),
    issue("FV-53", "Continuous zoom timeline across legs",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-51", "FV-28", "FV-44", "FV-45"], body="""
**Objective** — Product-owner request, 2027-01-01. Zoom-out and pre-zoom
motions feel disconnected and jarring: they execute sequentially instead of
blending into one continuous camera move. Investigation (2027-01-01) found the
cause: `zoomFor` (`camera.ts`) picks a separate formula per segment (flight,
parked band-change hold, dwell), each running between fixed per-stop zooms with
an easing that is flat at both ends, so zoom velocity is forced to 0 at every
touchdown and departure, splitting one zoom-out in two (reference trip: CMU
−6.6 → −0.03 → −7.7 levels/s). A second defect: the sin⁴ term pulls a wide leg
to its zoom by mid-flight while the ramp under it is still easing, giving small
in-flight reversals (London → Madrid → Tokyo: −1.98, +0.18, −0.18). The centre
already avoids this via the precomputed, globally damped camera path
(`cameraPath.ts`, FV-32); zoom gets no such treatment.

**Sanctioned pure-core change** — `camera.ts` and `cameraPath.ts` (owner
approval 2027-01-01, option A of the investigation).

**Approach (option A · shared zoom timeline)**
- Targets: each leg holds `legZoomFor(i)` over a mid-flight window (≈30–65 %
  of its progress; a close-in hop holds from 0 % so it departs framed).
- A stop gets a zoom keyframe only if it is a turning point between the legs
  either side (`(z−I)(z−O) > 0`); pass-through stops get none, so no stop and
  no in-then-out.
- Intro end and outro start pinned to today's zooms (FV-25, FV-40/#113).
- Piecewise-linear target sampled at the camera-path step, smoothed with the
  centre path's forward-backward damper (≈110 ms), read back with Catmull-Rom;
  cached per timeline + pitch. `zoomFor` becomes a lookup.
- Keep the band-change dwell (#118/#119) for zoom-ins into a hop; make it
  optional for zoom-outs behind an A/B URL switch (default decided by the
  owner after comparing).
- Path durations unchanged.

**Acceptance criteria**
- No zoom-speed drop below 0.08 levels/s inside one monotone zoom move on the
  reference trip, NYC → London → Oxford → Edinburgh → Tokyo, medium → hop →
  long, and long → long.
- No reversal smaller than 1.5 levels unless the keyframes reverse.
- After the intro: peak zoom speed ≤ 8 levels/s, acceleration ≤ 40 levels/s².
- Long leg within 0.15 levels of its target at mid-flight; hop departs within
  0.25 levels of its framing where the dwell applies.
- Zoom / velocity / acceleration plots before and after for those trips.
- Scrub = play; preview = export by hash; no duration changes; 50-stop fixture
  not slower; `?adaptiveZoom=0` still works.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`, `src/anim/timeline.ts`, `src/anim/timeline.test.ts`, `src/store/derived.ts`
"""),
    issue("FV-54", "Walking camera: tilted, closer framing and more time for hikes",
          "M2 Visual parity", "B", "P1", extra_labels=["from-user-feedback"],
          blocked_by=["FV-53", "FV-51", "FV-45"], body="""
**Objective** — Product-owner request, 2027-01-01. Walks now follow real
trails (#126) and 3D terrain rises on walking legs (#124), but the camera
frames walks almost top-down (30° pitch) at zoom ≈ 11.2–11.7 and auto pacing
gives a 10 km hike ≈ 1 s of movement, so relief barely reads.

**Sanctioned pure-core change** — `camera.ts`, `cameraPath.ts`, `timeline.ts`
(owner approval 2027-01-01).

**Changes**
- Walk legs: pitch ≈ 50–55° and closer framing (zoom ≈ 13–13.5, still fitting
  the trail per FV-37's framing rule), eased in and out across the stops
  either side through FV-53's continuous zoom timeline — a pitch timeline of
  the same kind, no per-segment stops. Other modes unchanged.
- Auto pacing: a minimum walk duration (propose ≈ 3–5 s, scaling with trail
  length, capped) so a hike registers. Manual pacing: report the choice.
- Works with terrain Off too (pitch still helps the trail read).

**Acceptance criteria**
- Screenshots of Yosemite Valley → Glacier Point and Zermatt → Gornergrat
  walks, before/after, terrain on "Walking legs".
- Plots of zoom and pitch vs time across plane → walk → plane; no velocity
  stops or reversals introduced (FV-53 metrics still pass).
- Unit tests: walk minimum duration; non-walk legs byte-identical timing;
  pitch only changes around walk legs.
- Scrub = play; preview = export by hash; 50-stop fixture not slower.

**Touches** — `src/anim/camera.ts`, `src/anim/camera.test.ts`, `src/anim/cameraPath.ts`, `src/anim/cameraPath.test.ts`, `src/anim/timeline.ts`, `src/anim/timeline.test.ts`
"""),
]


def validate():
    """Catch definition mistakes before they reach GitHub."""
    ids = [i["fv"] for i in ISSUES]
    assert len(ids) == len(set(ids)), "duplicate issue id"
    known = set(ids)
    milestones = {m[0] for m in MILESTONES}
    label_names = {name for name, _, _ in LABELS}
    for i in ISSUES:
        assert i["milestone"] in milestones, f"{i['fv']}: unknown milestone"
        for dep in i["blocked_by"]:
            assert dep in known, f"{i['fv']}: unknown dependency {dep}"
        for lbl in i["labels"]:
            assert lbl in label_names, f"{i['fv']}: unknown label {lbl}"

    collisions = concurrent_write_collisions()
    assert not collisions, (
        "two issues that can run concurrently write the same file:\n  "
        + "\n  ".join(f"{a} <-> {b}: {', '.join(sorted(f))}" for a, b, f in collisions)
        + "\nAdd a blocked_by edge to serialise them, or move one of them to its "
          "own file. Agent lanes do not prevent this on their own."
    )
    return len(ISSUES)


def touches(spec):
    """Files an issue declares it will write, parsed from its own body."""
    m = re.search(r"\*\*Touches\*\* — (.+)", spec["body"])
    return {p.strip() for p in re.findall(r"`([^`]+)`", m.group(1))} if m else set()


def waves():
    """Issues grouped into the waves the dependency graph actually allows."""
    pending = {i["fv"]: set(i["blocked_by"]) for i in ISSUES}
    done, out = set(), []
    while len(done) < len(pending):
        ready = sorted(k for k, d in pending.items() if k not in done and d <= done)
        assert ready, f"dependency cycle among {sorted(set(pending) - done)}"
        out.append(ready)
        done |= set(ready)
    return out


def ancestors(fv, memo=None):
    """Everything `fv` transitively waits on."""
    memo = {} if memo is None else memo
    if fv in memo:
        return memo[fv]
    memo[fv] = set()
    direct = {i["fv"]: set(i["blocked_by"]) for i in ISSUES}[fv]
    out = set(direct)
    for d in direct:
        out |= ancestors(d, memo)
    memo[fv] = out
    return out


def concurrent_write_collisions():
    """
    The invariant that actually prevents merge conflicts.

    Agent lanes assign primary responsibility and drive the review rotation,
    but they are too coarse to prevent conflicts on their own: a third of this
    board legitimately spans a layer boundary, because a feature needs both its
    renderer and its store slice. What matters is narrower — no two issues that
    can run at the same time may write the same file.

    "At the same time" is defined by the dependency graph, not by wave cohorts.
    Work is dispatched the moment an issue's dependencies merge, so two issues
    are concurrent unless one transitively waits on the other. Checking wave
    cohorts instead would quietly pass a pair that the dispatcher is free to
    run together — which is exactly how FV-02 and FV-07 nearly ended up
    writing `src/store/style.ts` at once.
    """
    by_fv = {i["fv"]: touches(i) for i in ISSUES}
    order = [i["fv"] for i in ISSUES]
    hits = []
    for n, a in enumerate(order):
        for b in order[n + 1:]:
            if b in ancestors(a) or a in ancestors(b):
                continue  # strictly ordered, cannot overlap
            shared = {
                f"{x} ~ {y}" if x != y else x
                for x in by_fv[a] for y in by_fv[b] if paths_overlap(x, y)
            }
            if shared:
                hits.append((a, b, shared))
    return hits


def paths_overlap(a, b):
    """
    Whether two declared paths can touch the same file.

    Plain string equality is not enough, and the gap is not academic: an issue
    that declares `src/store/**` and one that declares `src/store/style.ts`
    collide outright, yet share no common string. Directory globs are expanded
    to prefixes so that case is caught.
    """
    def norm(p):
        p = p.rstrip("/")
        for suffix in ("/**", "/*", "**", "*"):
            if p.endswith(suffix):
                return p[: -len(suffix)].rstrip("/"), True
        return p, False

    (pa, glob_a), (pb, glob_b) = norm(a), norm(b)
    if glob_a and pb.startswith(pa):
        return True
    if glob_b and pa.startswith(pb):
        return True
    return pa == pb


if __name__ == "__main__":
    print(f"{validate()} issues, {len(MILESTONES)} milestones, {len(LABELS)} labels — definitions valid")

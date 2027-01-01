# FlightVis visual and motion spec

Every value an issue needs and must not invent. Written before implementation
so pass 1 builds to a spec instead of improvising, and pass 2 has something
objective to diff against.

Values are derived from measurements of `multidevsample.mp4` (27.712 s,
1920×1080, 30 fps, 831 frames). Where a value is a judgement rather than a
measurement it says so.

**If you need a value that is not here, add it here in the same PR.** An
ad-hoc value in a component is a pass-2 rejection.

---

## 1 · Verified findings from the reference

These are measured, not assumed. They are load-bearing — several issues exist
only because of them.

### The camera is north-up for the entire video

At t=20.2 s, Chesapeake Bay and the Delmarva Peninsula sit on the **right** of
frame, and the University of Virginia is lower-left of Washington D.C. — that
is south-west, correctly placed. East is right, so north is up.

**mult.dev applies zero bearing rotation anywhere.** All of its 3D feel comes
from pitch. Our camera rotates continuously during a leg (`bearingFor()`
returns `frame.heading`, which on Tokyo→Paris swings roughly 335°→250°) and
interpolates inbound→outbound bearing during a dwell, which is the "little
orientation spin" on arrival. FV-05 fixes both.

### Arcs are elevated in 3D, not draped on the ground

The Washington D.C. ↔ University of Virginia arc is roughly 160 km, and it
bows well above terrain before descending to meet the ground at each end. A
ground-draped great circle at that distance would read as near-straight. This
is not something MapLibre line layers do. FV-22 compared deck.gl `ArcLayer`
with a raw-WebGL custom layer and chose the custom layer; FV-26 built it — see
§3, *Elevated arcs*.

### Per-leg colour accumulates

Saturated per-leg hues — blue, orange, green, pink, purple, yellow, cyan —
cycle per leg and **persist** as the route is drawn, so the finished frame is
multicoloured. Not one colour for the whole trip.

### Other measured details

- Place labels are translucent rounded pills: bold white
  text (no flag, FV-30), with a white dot inside a thin ring as the marker.
- The aircraft is a shaded 3D sprite, not a flat glyph.
- Distance appears as `+229 km` / `+161 km` — light-weight white numerals with
  a small `km` suffix.
- Intro: 🇺🇸 United States — flag at cap height left of the name, centre-low (FV-25).
- A `MULT` watermark sits in the corner throughout.
- Outro reads `9 PLACES · 14 FLIGHTS · 1 COUNTRY · 5 540 KM` with
  space-grouped thousands, counting up. **We are not building this** — the
  product owner declined it. Recorded only so nobody re-derives it as a gap.

### Two export defects this spec exists to prevent

Both were in our build and both were initially mis-reported as working.

- **Duration.** A 9-second animation exported as a 103.8-second file, confirmed
  by `ffprobe`. `captureStream(0)` + `requestFrame()` stamps frames with
  wall-clock time. Verifying container, codec and frame count is not enough —
  **check duration**.
- **Missing vehicle.** The plane was a `maplibregl.Marker`, which is a DOM
  element, and `canvas.captureStream()` captures only the WebGL canvas. A
  mid-flight export frame showed the trail ending at a blank tip.

### A third one, found while fixing those: MapLibre's own symbol fade

MapLibre fades symbols in over 300 ms of **wall clock** when label collision
changes (`fadeDuration`, default 300). Measured with SHA-256 frame hashes while
building FV-04: with the default, two renders of the *same* timeline position
hashed differently wherever a label had just appeared, so the exported frame at
`t` could not equal the preview frame at `t`. With `fadeDuration: 0` all
sampled frames hash identically. The map is therefore created with
`fadeDuration: 0`; timeline-driven label fades are FV-12's, where they are
sampled per frame from the easing curve in § 4 instead of from the clock.

Its raster twin does the same thing: `raster-fade-duration` (default 300 ms)
cross-fades a parent tile into its child as the child arrives. Re-measured after
the rebase onto FV-02 by rendering the same `t` through the export walk and then
the scrub path back to back. With the default, 2 of 10 sampled frames differed,
on 0.1 to 0.9 % of pixels and almost all by 1 LSB. With `raster-fade-duration: 0`
on every keyless basemap layer, 10 of 10 were bit-identical. Every raster layer
`styleFor()` emits therefore carries `raster-fade-duration: 0`.

---

## 2 · Overlay typography

| Role | Treatment | Used by |
|---|---|---|
| Place name | Bold 700, white, 1 px dark shadow at 35%, 0.030–0.041 of height with zoom (FV-38) | FV-12 |
| Country title | Medium 500, **0.054** of height (reference), centred, baseline **0.863**; colour flag emoji at cap height, 0.35 em gap; narrowed to ≤ 0.84 of width (9:16); shadow `rgba(0,0,0,.4)` 0.25 em (§4 "Intro and country titles") | FV-25 |
| Distance readout | Medium 500, 100% white (FV-30), unit suffix at 45% of numeral size | FV-11 |
| Trip statistics | Medium 500 numerals over Semibold 600 tracked caps labels, white (§4 "Closing screen") | FV-35 |
| Panel / editor | Existing `styles.css` scale | FV-14, FV-19 |

**All overlay sizes are expressed as a fraction of output height, not pixels.**
This is non-negotiable — the same spec has to hold at 720p and 4K, and at 9:16
as well as 16:9. Express as e.g. `0.034 * outputHeight`.

Numerals are tabular with tight tracking (−0.02 em). Thousands are
space-grouped (`5 540`), matching the reference.

### Place pill (FV-12)

Sprite registered with `map.addImage()`, placed by a symbol layer; the single
source of truth is `src/map/sprites/pill.ts`. All sizes are fractions of the
map's height. Measured from the reference at t=20.2 s (pill 83 px tall in a
1080 px frame, 0.077); ours is deliberately a little smaller so a 50-stop trip
still lays out.

| Token | Value |
|---|---|
| Height | 0.073 = 1.78 em (FV-38; was 0.082) |
| Font | system sans, 700, **0.030–0.041** with zoom (FV-38; was 0.046 fixed) |
| Horizontal padding | 0.030 = 0.74 em |
| Flag | none: name only (FV-30) |
| Radius | full (0.5 of pill height) |
| Fill / hairline | `rgba(20,16,13,.66)` / `rgba(255,255,255,.22)` |
| Text / shadow | white / `rgba(0,0,0,.35)` 1 px |
| Drop shadow | `rgba(0,0,0,.35)`, blur 0.012, y 0.004 |
| Clear space above dot | 0.02 (shadow included) |
| Max width | **0.28 of map width** (FV-38; was 0.5), then the short name, then `…` |

The pill is the same fixed dark capsule in every theme. The flag emoji and the two-letter badge fallback were removed in FV-30. Collisions: our own deterministic placement since FV-39 (below); MapLibre's symbol collision is off (`icon-allow-overlap`, `icon-ignore-placement`).

**Zoom scaling and short names (FV-38).** Product-owner comparison, 2026-12-31:
constant-size pills dominated zoomed-out views and competed with the outro
statistics.

| Token | Value | Why |
|---|---|---|
| Size | Rasterised once at the 0.041 font; `icon-size` = `PILL_MIN_SCALE` (0.030 / 0.041 ≈ 0.73) at reference zoom ≤ **3**, 1 at ≥ **7**, `cubic-bezier(.42, 0, .58, 1)` between (`PILL_ZOOM`) | Padding, radius, height and shadow scale with the type. 7 sits just under `HOME_ZOOM` (7.2), so every resting view is full size; 3 and wider is continent / whole-globe framing |
| Aspect scale | Whole capsule (font, height, padding, shadow; not the dot gap) × `pillAspectScale(W/H)`: **1** at ≥ 16:9, **0.45** at ≤ 9:16, linear in W/H between (`PILL_ASPECT`). **Owner decision 2026-12-31** | Keeps the 28 %-of-width cap but lets typical names ("Western Cape", "Pittsburgh") fit untruncated at 9:16; 16:9 is unchanged and there is no hard switch |
| Zoom units | Reference-frame zoom (800 px short side); the expression's stops are shifted by `framingFor(viewport).zoomOffset` and rebuilt on resize | Same framing → same pill size at 720p, 4K, 16:9 and 9:16 |
| Short name | Parenthesised 2–5 capital/digit code (`LAX airport (LAX)` → `LAX`), else the text before the first comma (`Paris, France` → `Paris`), else the name (`shortName`, `src/map/labelText.ts`) | Deterministic. A user-set `Stop.shortName` (FV-47, edited beside the rename field) overrides it; blank means automatic |
| Crossfade band | Short at reference zoom ≤ **4.0**, full at ≥ **5.0**, smootherstep between (`SHORT_NAME_BAND`) | Only long-flight zoom-outs and the closing globe go short (the 50-stop fixture's widest flight is ≈ 4.1) |
| Crossfade rendering | 11 cached blend steps per stop (`LABEL_BLEND_STEPS` = 10): both names alpha-blended, centred, in a capsule of interpolated width; one symbol per stop | Two opacity-faded layers would make each stop's full and short pill collide with each other; one bearer per stop keeps collisions exact. Each step is drawn once while the stop is shown |
| Fill alpha | **.66** | Owner range .60–.75. White text on the fill over pure white ground is 6.1 : 1 at .66 (AA needs 4.5; .60 gives 4.95), so every basemap passes; .66 rather than .60 keeps the light and terrain basemaps' own place names from bleeding through |

Timeline-driven label fades (§4) are not part of this table.

**Label placement (FV-39).** Product-owner comparison, 2026-12-31: pills
overlapped the aircraft or were clipped by the frame. MapLibre's collision
depends on earlier frames (invariant 1), so placement is ours: a pure function
of timeline time, camera pose and frame size (`src/map/labelPlacement.ts`).

| Token | Value | Why |
|---|---|---|
| Candidate anchors | 8 around the dot; preference cost top 0, top-right .15, top-left .17, right .30, left .32, bottom-right .45, bottom-left .47, bottom .60 | Above the dot is the reference's and the pre-FV-39 layout; a free pill is unchanged |
| Priority | Newest (destination) first, then departure, then by recency | Greedy: each placed pill is an obstacle to the rest |
| Obstacle weights | vehicle **4**, other pill 1 (× its opacity), other dot .6, HUD 1.2; overlap softened over 0, .2, .4 capsule heights | The aircraft must never be covered |
| Vehicle keep-out | Square of **0.7 ×** the vehicle sprite box, sampled at −0.5, 0, +0.5, +1, +1.5 grid steps around the knot (weights .6, 1, 1, .8, .5); the landed vehicle is ignored | Pills move before the aircraft arrives; the landed one dissolves on the new pill's own dot in 180 ms |
| HUD keep-outs | Distance readout: ±3 numeral ems wide, one em above to .3 below its baseline, always; statistics band (`statsBandTop` to the bottom) once the last stop is reached, eased in with the arrival fade | |
| Safe margin | **0.05 of output height** in from every edge, both axes (as the HUD safe area) | 16:9 and 9:16 read as one design |
| Edge cost | 12 × share of the capsule outside the safe area | No pile-up of collisions makes a clipped anchor cheapest |
| Clip guard | On the drawn frame, a pill fades to 0 as it crosses the margin band; never cut by the frame edge | Covers camera motion between knots |
| Collision fade | Non-primary pills fade as collision + edge cost goes .20 → .55 (smoothstep); destination and departure fade only for edge or vehicle | |
| Recency fade | Newest two opaque; each older pill **−0.15**, floor **0.45**; steps over the newest pill's 280 ms fade-in | Continuous in `t` |
| Time grid | Decisions at knots every **400 ms** plus every segment boundary (grid knots within 200 ms of a boundary dropped); weighed over the window −1, −.5, +.5, +1 steps for the edge; crossfaded between consecutive knots with smoothstep (two symbol layers, `fv-stop-label` and `fv-stop-label-alt`) | Hysteresis without state: at most one anchor change per step, always over a whole step |

### HUD frame geometry

Values FV-04 had to pin down to build the HUD canvas. Every one is a fraction
of **output height**, including the horizontal inset: an inset that scaled with
width would sit further from the edge at 16:9 than at 9:16, and the two
framings would not read as the same design.

| Value | Setting | Used by |
|---|---|---|
| Corner safe area | **0.028** of output height, both axes | Anything anchored to a corner |
| Watermark size | **0.022** of output height | FV-04 |
| Watermark weight and colour | Semibold 600, white at **55%**, dark shadow at 45% blurred 0.35× the type size | FV-04 |
| Watermark tracking | **0.08 em** | FV-04 |
| Watermark position | Bottom right, on the safe area | FV-04 |

The reference carries its `MULT` watermark for the whole runtime (§ 1), so ours
is the one element that is always on screen and is therefore what an exported
file is checked for when asking whether the HUD reached it at all.

---

## 3 · Route palette and weight

**Locked by FV-07.** Validated, not sampled by eye — every other issue reads
its route colours and weights from this section and may treat them as fixed.

### The seven hues, in cycle order

Leg *n* takes slot `n mod 7`, counting legs from zero, and keeps it as the trip
accumulates, so a finished frame is a multicoloured web.

| | Hex | Hue | OKLCH L | Change from the reference |
|---|---|---|---|---|
| 1 | `#4A9EFF` | blue | 0.693 | unchanged |
| 2 | `#F2617A` | pink | 0.683 | unchanged |
| 3 | `#0CB2B9` | cyan | 0.695 | L 0.784 → 0.695 |
| 4 | `#E28114` | orange | 0.695 | L 0.785 → 0.695 |
| 5 | `#18B97A` | green | 0.695 | L 0.762 → 0.695 |
| 6 | `#AF7EFC` | purple | 0.696 | L 0.719 → 0.696 |
| 7 | `#BF9900` | yellow | 0.698 | L 0.891 → 0.698 |

**The order is load-bearing — do not sort these into rainbow order.** The hue
*angles* are the reference's, untouched; two of the seven are the reference's
exact hexes. Only two things changed, and both were forced by measurement:

- **Lightness, pulled into the validator's band.** The `dataviz` checks hold a
  categorical mark to OKLCH L 0.48–0.70 in dark mode and 0.43–0.78 in light;
  the app draws on both kinds of ground, so the band is the intersection. Five
  of the sampled hues sat above it — the reference's yellow at L 0.891 was the
  worst — and each was lowered to the top of the band at the same hue angle,
  with chroma raised to the sRGB gamut limit to keep it saturated.
- **The cycle order, re-derived for colour-vision separation.** In the
  reference's own order the green and the pink are consecutive and collapse to
  OKLab ΔE **1.0** under simulated deuteranopia: two legs in a row that a
  red-green dichromat sees as one colour. Enumerating all 720 cyclic orders of
  these seven and taking the one with the strongest weakest-pair gives the order
  above, at ΔE **10.0** — a 10× improvement without moving a hue.

### What the validation says

`dataviz`'s `validate_palette.js`, run over the cycle's adjacent pairs — slot 7
back to slot 1 included, which a flat list check misses — in both modes and
against every ground the app draws on:

| Ground | Result |
|---|---|
| Casing (`#0D0D0D`), dark | **all checks pass** — contrast 6.3–7.6:1 |
| Dark-gray canvas (`#333333`) | **all checks pass** |
| Satellite, ocean (`#12304F`) | **all checks pass** |
| Satellite, bright land (`#6B6450`) | pass, contrast WARN (1.9–2.3:1) |
| Light-gray canvas (`#D9D9D9`) | pass, contrast WARN (1.8–2.2:1) |
| Topo relief (`#C8C0B0`) | pass, contrast WARN (1.4–1.7:1) |

- Weakest cycle-adjacent pair: green ↔ orange, ΔE **10.0** (deuteranopia,
  Machado 2009 at severity 1.0) against a target of 8.
- Weakest under normal vision: ΔE **23.8** against a floor of 15.
- Chroma: every slot ≥ 0.10, so none of them reads as gray.

**The contrast WARNs are answered by the casing, which is therefore not
optional.** No hue inside the lightness band reaches 3:1 against a light-gray
canvas, and a hue dark enough to manage it unaided is too dark to read on the
dark-gray canvas or over ocean — the two requirements have no overlap. The
documented answer to that WARN is a relief channel, so the route carries one.

Known limit, recorded so nobody re-derives it as a gap: on the **all-pairs**
pairlist — any two legs that happen to cross, rather than only consecutive ones
— seven hues cannot pass. The orange and the yellow sit at ΔE 0.1 under
deuteranopia, and a search over the whole in-band gamut could not find seven
mutually separable hues; the skill's own cap for an all-pairs form is three
series. Seven cycling hues is a product requirement, so the mitigation is the
cycle order (orange and yellow are never consecutive), the casing between
crossing lines, and the fact that a leg is a continuous path between two named
stops rather than an anonymous dot.

### Weight

| Value | Setting | Why |
|---|---|---|
| Default | **8 px** | Measured off the reference at 1920 wide |
| Range | 2–16 px, step 0.5 | Below 2 the line stops reading as a path at globe zoom; above 16 it swallows the stop markers |
| Zoom scaling | ×0.7 at z0, ×1.0 at z3, ×1.45 at z9, linear | A constant pixel width mats the globe at z0 and reads as a hairline at city zoom |
| Casing colour | `rgba(8, 12, 20, 0.82)` | The relief channel above; not themed, because the light grounds are where it works hardest |
| Casing width | line width + 3.5 px, blur 1.5 px | An even edge either side of the stroke |
| Look-ahead width | 0.4 × line width | Keeps the dashed preview from being promoted by a heavier route |

The weight is a `style`-slice setting (`routeWidth`, bounds exported as
`ROUTE_WIDTH`); FV-14 builds the control. The zoom multiplier is applied in the
layer, so the stored number stays "pixels at the framing this was measured at".

Colour and width are carried in GeoJSON feature properties and read with
`['get','color']` / `['get','width']` expressions (see A4 in `CLAUDE.md`), never
as a per-layer paint value. FV-03's themed glow is gone: under per-leg colour it
painted one theme's hue beneath seven different lines, and the casing does the
job it was there for.


### Elevated arcs (FV-26)

The route is drawn by one MapLibre custom layer, `fv-route-arcs`
(`src/map/layers/arc3d.ts`), in raw WebGL 2 inside the map canvas, so it is in
every exported frame. It replaces the three flat line layers, which remain only
as the fallback for a WebGL 1 context.

| Value | Setting | Why |
|---|---|---|
| Apex height | **`H(d) = 0.2·d / (1 + d / 4000 km)`**, in metres above the sphere | Linear for short hops, saturating for long ones. 161 km (DC ↔ UVA) → 31 km, which matches the reference bow at t = 20.2 s; 6,000 km → 480 km, which stops long legs looping into space. Never above 800 km |
| Profile | **`h(s) = H(d)·sin(πs)`**, `s` = fraction of the leg's great circle | Leaves the ground at a shallow angle and lands the same way, as the reference does. deck.gl's ArcLayer launches near-vertically |
| Samples | the flat line's own `arcPoints` (24–256 per leg, one per ~25 km) | Same great circle as before, so endpoints and the vehicle's ground track are unchanged |
| Colour, width, casing | §3 above, unchanged: leg hue `n mod 7`, `routeWidth` × the zoom multiplier, casing `+3.5 px` at `rgba(8, 12, 20, 0.82)` with a 1.5 CSS px edge | Same source as the flat layer (`legColor`, `ROUTE_WIDTH_ZOOM`); the stroke is drawn in drawing-buffer pixels as `setting × zoomScale × bufferHeight / 1080`, so it is a fraction of output height at 720p, 4K and 9:16 alike |
| Ribbon | Screen-space, extruded from each sample's projected neighbours | Constant width however foreshortened the arc is |
| Drawn progress | Current leg drawn up to `s = dist(from, vehicle) / dist(from, to)` | The vehicle sits at a slerp of the eased fraction, so this *is* the timeline's eased path fraction in both pacings: the arc's head and the vehicle's ground point are the same `s` |
| Depth | Test on (`LEQUAL`), writes off | The globe writes depth, so a leg on the far side is hidden behind it; arcs do not occlude one another |
| Look-ahead (FV-09, off by default) | Same elevated geometry, theme `ahead` colour, `0.4 ×` width, no casing; dashed by arc fraction at 12 dashes per 1,000 km, clamped to 6–120 per leg, 40 % ink (the flat `[2, 3]` ratio) | A ground-draped preview under elevated flown legs would read as a different route. Dash length is per leg, not per screen pixel — a shader cannot integrate screen length without a second pass |
| Reciprocal / repeated flights (FV-42) | Flights sharing an unordered endpoint pair (A→B, B→A, a repeated A→B) are fanned laterally: ground track moved `L(s) = c·H(d)·sin(πs)` along the great circle's normal, heights unchanged. Slots `c` spaced **`ARC_OFFSET_STEP = 0.6`** (× apex), fan bounded to **`ARC_OFFSET_SPREAD = 1.2`**, first leg of the pair rightmost; a reciprocal pair sits `0.3·H` to each one's own right. Lone flights and surface legs: `c = 0`, bit-identical | Owner comparison 2026-12-31: the return from New York drew over the outbound route. Tapers to zero at the shared stops; two-way-traffic convention; the 3D vehicle rides the same offset samples, nose yawed by `atan(dL/ds / d)` |
| Past legs (FV-42) | Flown legs other than the current one (in flight, or at rest the one just landed) at **`ARC_PAST_OPACITY = 0.7`** opacity and **`ARC_PAST_WIDTH = 0.85`** width, colour and casing alike | The current leg reads strongest; a return flight stands out from its outbound twin |

Place pills still sit on the ground. The vehicle rides the arc since FV-34
(below).


### Terrain (FV-23)

The Style setting *3D terrain* — **Off · Walking legs (default) · Always** —
applied per frame by `src/map/terrain.ts` (`TerrainController`, driven from
`RouteLayers.apply`) to whichever basemap is loaded. With terrain off for a
frame the map is exactly the pre-terrain one; a trip with no walking leg in
*Walking legs* never adds the DEM source and makes no DEM requests.
`VITE_TERRAIN=on` (dev) makes *Always* the initial value.

| Value | Setting | Why |
|---|---|---|
| Keyless DEM | Terrarium PNG on AWS Open Data, `elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`, 256 px, `R·256 + G + B/256 − 32768` m | No key, CORS `*`. Validated by content: z9 Everest tile decodes to a max of 8,461 m, a z6 Atlantic tile to −4,738 … 3,904 m, ~2,000 distinct heights per tile; z16 is a 319-byte 404 |
| Keyed DEM | MapTiler `terrain-rgb-v2` TileJSON, `mapbox` encoding | The DEM mult.dev's styles are built for |
| DEM max zoom | **12** (overzoomed above) | Past z12 the detail is invisible at the zooms the camera holds; each level quadruples the tiles a sweep requests |
| Exaggeration | **1.3** | Judgement: at 1.0 the Alps barely read under the flight camera's 30° pitch at z6–9; above ~1.6 valleys read as canyons |
| Drapes | Released after every frame | MapLibre's per-tile drape cache is history-dependent (a stale region-highlight drape broke preview = export on 3/6 probe frames); re-draping every frame restores invariant 1 |
| Walking legs: envelope | Full relief while the walker moves (after any auto-pacing hold); smoothstep ramps of **1,200 ms** either side; terrain switched on at zero relief **1,000 ms** before the ramp so the DEM is loading before it rises; overlapping walks take the max. Pure function of timeline position (`terrainStateAt`) |
| Walking legs: exaggeration | **1.3** (the same value), rounded to **0.01** — each distinct value is one `setTerrain` (~0.1 ms main thread) |
| Surface legs under terrain (FV-54) | Drawn by the arc layer on the relief: every vertex lifted to `getDrawnElevationForLngLat` under it, sampled every frame terrain is on (≈ 1.5 µs a vertex), plus **`SURFACE_LIFT_PX` = 3** CSS px of screen height in metres at the camera centre. The leg being walked (or driven) is drawn twice: stretches hidden by the relief as a ghost at **`SURFACE_GHOST_OPACITY` = 0.4**, then the visible ones. The walker card lies on the slope the drawn ground makes across its box, raised by the same lift, and ghosts the same way | Owner bug 2027-01-01 ("drawn over the 3D terrain … phasing"). The former draped line layer got its data a worker round-trip late, so in preview the line ran ahead of or behind the walker, and a ridge hid the trail outright under the tilted walking camera; a flat walker card sank half into the slope. The lift covers the terrain mesh vs DEM gap and vertex chords across convex slopes. Resampling per frame (not per drawn-tile set) keeps scrub = export: a tile-keyed cache kept heights sampled before the DEM finished |
| Arcs and vehicle under terrain | Lifted linearly from the ground under one stop to the other's (`getDrawnElevationForLngLat`, drawn tiles only, so history cannot change it); a surface vehicle stands on the drawn ground |
| Cost (50-stop fixture, M4 Air, headless Metal, 1600×900) | GPU-synced frame **8.2 → 11.2–13.0 ms mean**, p95 15–17 → 23–27 ms; playback still a steady 60 fps | Why it is off by default |

Known limitation: MapLibre picks the DEM level of detail for distant,
near-horizon tiles partly from its tile cache, so a frame reached by a big
scrub jump (z7 → z11) can differ from the same frame reached sequentially in
the top ~10 % of the frame. Playback and export are both sequential and agree;
this is the same with *Always* and predates the setting.


### Vehicle (FV-13)

The vehicle is a symbol layer in the map canvas (`fv-vehicle`), not a DOM
marker, so it is in every exported frame. Artwork is one shaded top-down SVG
per transport mode in `public/transports/`, nose to north, on a 128 × 128 box.

| Value | Setting | Why |
|---|---|---|
| Sprite box | **0.12** of output height, at zoom scale 1 | Measured off the reference: the airliner's nose-to-tail runs 0.09 (t = 21 s, wider framing, foreshortened) to 0.15 (t = 7 s) of frame height. 0.12 is the middle |
| Zoom scaling | ×0.6 at z1, ×1.0 at z6, linear, clamped outside | Judgement. A whole-globe framing shrinks it so it does not cover a country; leg framings (z6+) all get the full size |
| Heading | `icon-rotate` = `frame.heading` (great-circle bearing at `t`), normalised to [0, 360) | `icon-rotation-alignment: map`, so MapLibre subtracts the camera bearing; correct in every camera mode with no extra input |
| Pitch | `icon-pitch-alignment: map` — lies on the globe (pass 2: kept; standing it up is non-deterministic, see below) | `viewport` reads closer to the reference's model but MapLibre rotates that combination on the CPU from the previous frame's camera, so scrubbed and played frames hashed differently |
| Raster | Each SVG rasterised once at 2 × the map's pixel ratio | Only ever minified, so it stays sharp at 1× and 2× DPR |
| Collision | `icon-allow-overlap`, `icon-ignore-placement` | Never hidden by a label, never hides one |
| During a dwell | Hidden | Unchanged from before |

### Vehicle in 3D (FV-34)

On a WebGL 2 context the vehicle is a raw-WebGL custom layer,
`fv-vehicle-3d` (`src/map/layers/vehicle3d.ts`), drawn last through the same
`projectTileFor3D` as the arcs. FV-13's ground symbol above is now only the
WebGL 1 fallback, chosen exactly as the flat route is.

| Value | Setting | Why |
|---|---|---|
| Position | The arc's drawn head: the point at `s` on the chord between the two `legSamples()` either side, `s` from the same `headProgress()` as the arc | The ribbon is straight chords once projected, so this is the head pixel for pixel, in both pacings |
| Heading | Great-circle tangent at the anchor, `(Â × B̂) × P̂` | Exact on the sphere; continuous across the antimeridian |
| Tilt | **`pitch = clamp(0.6 × climb, ±12°)`**, `climb = atan2(dh/ds, θ·(R + h))` of the arc profile | Nose up leaving, level at the apex, down landing. 0.6 keeps it slight: ≈ 6° on a 10,000 km leg, the 12° cap on short hops (true climb up to 31°). No bank: a great circle does not turn |
| Model | Plane: original procedural low-poly airliner (284 triangles: octagonal fuselage, swept low wings with dihedral, two engines, tailplane, blue fin), colours from `plane.svg`. Car / walk: their FV-13 SVG on a card, posed and tilted the same way | Built in code: no asset, no licence. Ground modes ride their line: since FV-44 a `surface` leg (car, walk) is drawn flat and the vehicle sits on it (§7, "Travelling a routed leg") |
| Size | Nose-to-tail **0.85 ×** the FV-13 sprite box (the airliner fills 0.85 of it), so 0.102 of output height at zoom scale 1 with the same zoom multiplier; card = the whole box. Metres per CSS px = `2πR·cos(centreLat) / (512·2^zoom)` | Same on-screen size as the sprite it replaces; MapLibre scales the globe to match mercator at the camera centre |
| Lighting | Flat-shaded Lambert, `0.52 + 0.48·max(0, n·l)`, light `(−0.35 E, 0.45 N, 1 U)` in the local frame | High from the north-west, as the SVG artwork is shaded |
| Drop shadow | Silhouette flattened onto the model's lowest plane, offset **0.04 E, 0.055 S** (× length), black at **35 %**, stencilled so overlaps do not darken | The SVG's own shadow; without it the white airliner vanished on the Light basemap |
| Occlusion | Depth test against the globe, depth pre-pass then colour (no inner faces show while fading); lifted along up only as far as needed for its lowest point to clear the ground by **0.02 × length** | Hidden behind the horizon with its leg, partly at the limb; nose never buried at take-off or landing. Mid-flight the lift is zero |
| Draw order | Moved to the top on every `install()` | A diffed `setStyle` keeps custom layers but lands the new basemap above them; `arc3d.ts` got the same fix (it was hidden after any basemap switch) |

---

## 4 · Motion

| Element | Duration | Curve | Note |
|---|---|---|---|
| Label fade in/out | 280 ms | ease-out / ease-in | Never cross-fade two labels for the same stop |
| Vehicle fade-out (FV-34) | **180 ms** after landing, capped to end where the next fade-in starts (a 20 ms hold + 5 % of a 1 s flight = 70 ms) | smoothstep, 1 → 0 | Parked at the stop it landed on (arc end, s = 1), arrival pose |
| Vehicle fade-in (FV-34) | invisible for the first **5 %** of the leg's flight time (after any hold), then in over a further **8 %** | smoothstep, 0 → 1 | Every leg, the first included, both pacings. Out and in never overlap: one vehicle on screen at most |
| Arrival ring | 650 ms | scale `cubic-bezier(.16,1,.3,1)`; opacity `1 - p^2` (FV-30) | Fires once on arrival; scale 1→3.6 (pass 2: it must read as an expanding circle, not a static ring); stays ~90% bright through the first 150 ms |
| Distance readout | 280 ms in, hold through dwell, 280 ms out | ease-out / ease-in | Appears **on arrival**; between auto flights gone by **15 %** of the next flight (FV-41) |
| Destination pill reveal (FV-41) | Starts **12 %** of the inbound flight before touchdown (`LABEL_LEAD_FRACTION`), then the 280 ms label fade | ease-out cubic (as above) | Registers before the landing beat; see "Arrival choreography" |
| Vehicle heading turn (FV-41) | The fade-in window: 5 % → 13 % of the flight | smoothstep (same as the fade-in) | From the inbound leg's arrival heading to the new leg's, the short way round, about the local vertical. First leg: none |
| Country title | 400 in / 900 hold / 500 out | ease-out / ease-in | Hold = 900 × total / 30 s, clamped ×0.6–1.6; a left-to-right wipe (soft edge 0.25 of width) both ways, as the reference |
| Region highlight (FV-46, FV-49) | 250 in / 500 hold / 500 out | ease-out / ease-in (`envelope`) | On entering a new state/province, else country; outline and fill together; see below |

Durations are in timeline milliseconds, resolved against timeline position —
**not** CSS transitions and not wall-clock. See invariant 1 in `CLAUDE.md`.
A 520 ms ring at 24 fps preview is 12.5 frames and at 60 fps export is 31.2
frames; both must sample the same easing function at the same normalised
progress.

### Arrival choreography (FV-41)

One arrival clock: `FrameState.arrivalAgeMs` (timeline ms since touchdown).
The pulse, the readout and the landed vehicle's fade-out read it minus their
offset in `ARRIVAL_CLOCK` (`src/map/layers/arrivalRing.ts`); the pill is the
one element that leads it. Times are relative to touchdown (t = 0).

| Element | Starts | Ends | Source |
|---|---|---|---|
| Destination pill | −12 % of the inbound flight (`LABEL_LEAD_FRACTION`, `labelPlacement.ts`) | fully in 280 ms after it starts; persists | `labelRevealAt()`: count + age from the timeline's segments, so a longer arrival dwell (FV-51) needs no change |
| Arrival ring | **0** (`ARRIVAL_CLOCK.ringMs`) | 650 ms | `ringAt()` |
| Landed vehicle fade-out | **0** (`ARRIVAL_CLOCK.vehicleFadeOutMs`) | 180 ms, or the next fade-in's start if sooner | `vehicleDraws()` |
| Distance readout | **0** (`ARRIVAL_CLOCK.readoutMs`) | dwell end (manual, outro); else hold + **15 %** of the next flight, ≤ 800 ms (`AUTO_HOLD_FRACTION`, was 0.4) | `distanceReadoutAt()` |
| Next vehicle fade-in + heading turn | hold + 5 % of the next flight | hold + 13 % | `fadeInAlpha()`, `turnWeight()` |

With a 1 s auto flight the readout is on screen for 20 + 150 = 170 ms (its two
280 ms fades compress proportionally, peaking at full opacity); with a 3 s
flight, 470 ms. The aircraft is not held: `ARRIVAL_HOLD_MS` stays 20 ms
(FV-27); a longer hold is the owner's decision.

### Arrival ring geometry (FV-08)

Values the table above left open. Changing any of them is a spec change.

| Value | Setting | Why |
|---|---|---|
| Ring at scale 1 | **9.5 / 1080 = 0.88 % of canvas height**, matching the arrived-at dot's outer edge (`MARKER.dotActive` + `MARKER.stroke`) | The ring has to leave the marker, not appear beside it, so its start is the marker's edge rather than an independent size |
| Ring stroke | **10 / 1080 = 0.93 %** of height, no fill (FV-33; was 6, FV-30; was 2.5) | "A thin white ring" in the reference: the outline carries it. A filled disc reads as a splash |
| Ring casing / glow | **None (FV-33).** The ring is one outline stroke: no dark casing, no blurred glow (owner: not a filled circle, no black border). On the Light theme the stroke takes the theme accent (`dotHalo`) because white vanishes there | White reads on Satellite, Hybrid, Dark and Terrain; Light needs the accent, never a dark outline |
| Colour | The theme's `dot` colour (white on all three themes today), carried as a feature property | Styling-as-data per `CLAUDE.md` A4 |
| Curve applies to | **Both** scale and opacity | One `cubic-bezier(.16,1,.3,1)` transition on both properties. The curve is front-loaded, so the ring is faint for the back half — that is the intended blip, not a bug |
| Fires for | Every stop **except the first** | Nothing has arrived at stop 0; the animation opens resting on it |

### Stop marker sizes (FV-29)

Fractions of the map canvas height (invariant 4), the same height `pill.ts` uses
(`canvas.clientHeight`); the 1080 px values they replace are the reference.
`MARKER` in `src/map/sprites/pill.ts` is the source.

| Token | Fraction | At 1080 |
|---|---|---|
| `dot` | 4.5 / 1080 | 4.5 px |
| `dotActive` | 7 / 1080 | 7 px |
| `stroke` | 2.5 / 1080 | 2.5 px |
| `ringStart` | 9.5 / 1080 | 9.5 px |
| `ringWidth` | 10 / 1080 | 10 px |

The newest stop's pill fades in and grows 0.88x to 1x (`icon-size`, per feature) over **280 ms, ease-out cubic**, keyed on
`FrameState.arrivalAgeMs` and carried as the feature property `labelOpacity`
(`icon-opacity`). No fade-out is implemented: pills persist once reached.
Under `prefers-reduced-motion` the ring is **not yet** swapped for a static
marker — that needs a flag from the player, outside FV-29's files.

### Distance readout behaviour (FV-11)

Corrected from an earlier draft — this is what the product owner asked for and
what the reference does:

- Appears **when a leg completes**, not counting up during flight.
- Lower-centre of frame.
- Whole kilometres, no decimals. Rough is fine; it is a visual effect.
- Format `+229 km`, `km` suffix at 45% of the numeral size.
- Holds through the dwell at that stop, then fades out as the next leg starts.
- Keyed on `FrameState.arrivalAgeMs`, never on dwell segments. Window: the dwell at that stop if one exists (manual interior stops; outro in both modes); otherwise (auto, between flights) `min(800 ms, hold + 0.15 × next flight)` (FV-41; was `0.4 ×`, FV-11 pass 2), so it is gone before the next flight gains speed.
- Type (FV-30): Medium 500, 100% white, numeral **0.052** of output height, rises 0.012 of height into place as it fades in (same ease-out cubic), tracking −0.02 em, baseline at **0.80** of height, centred on x. Unit gap 0.12 em of the numeral. Optional `HudFrameState.distanceUnit` (`'km'` default, `'mi'`); no UI control yet.

### Camera (FV-05)

- Default: `bearing = 0` for the entire animation. Pitch carries the
  dimensionality.
- Heading-follow stays available as a selectable mode, but reframed as **one
  constant bearing per leg** — eased in over roughly the first 20% of the leg
  while the camera pulls back, then held.
- **No rotation during a dwell, in any mode.**
- `zoomForDistance(km) = clamp(log2(50000/km) − 1.4, 0.9, 11)` — unchanged.

Values FV-05 had to pin down because this section left them open. Changing any
of them is a spec change, not an implementation detail:

| Value | Setting | Why |
|---|---|---|
| Heading-follow turn window | First **0.20** of the leg | "Roughly the first 20%", made exact |
| Turn curve | Smoothstep, `3t²−2t³` | The curve `timeline.ts` already eases legs with, so the turn and the flight share one feel |
| The leg's one bearing | Its **initial** great-circle bearing, `bearing(from, to)` | Same value `timeline.ts` holds as `heading` through a dwell, so camera and vehicle never disagree at a stop |
| Dwell bearing | The inbound leg's bearing; `0` at the first stop | Nothing to arrive on before the first leg |
| Orbit rotation | `360° × (flying time elapsed / total flying time)` | Rotation accrues only in flight, so orbit obeys the no-dwell-rotation rule |
| Overview bearing | `0` | Was a 12°/trip drift, which rotated through dwells |

Modes are `follow` (default, north-up), `heading`, `overview`, `orbit`.

**Pitch may still animate during the first and last dwell** — the intro rise and
the outro pull-back. This is deliberate and is not the defect FV-05 removed: the
complaint was about *orientation*, the reference has its own intro and outro
camera move, and a tilt reads as cinematography where a rotation reads as
wobble. The no-dwell-rotation rule governs bearing. Do not "fix" this.

### Auto pacing (FV-27)

Two pacing modes, `TimelineOptions.pacing`. **Manual** (default in the engine)
is the original model: one fixed total, legs weighted by `sqrt(km)`, smoothstep
per leg, a dwell at every stop — byte-identical to before FV-27. **Auto** gives
each flight its own duration and velocity profile and makes the total the sum.

| Value | Setting | Why |
|---|---|---|
| Walk duration (FV-54) | `T(d) = 3 + 2·√(d / 20)` s, `d` = the trail's length, clamped to **[3 s, 5 s]** (`walkDurationMs`, `AUTO_WALK_MIN_MS` / `AUTO_WALK_MAX_MS`). Manual pacing unchanged (`sqrt` weights): a walk there gets its share of the chosen length | Owner request 2027-01-01: at `T(d)` a 9.8 km hike got ≈ 1.04 s and the relief never read; now 4.4 s. Every other leg keeps `T(d)` exactly |
| Flight duration | `T(d) = 1 + 2·√(d / 20000)` s, `d` = the leg's `LegPath.lengthKm` — great-circle km for a flight, **driving km for a routed car leg** (FV-44) — clamped to **[1 s, 3 s]** | Square root compresses short-haul against long-haul: a long flight takes a little longer while moving proportionally faster |
| Flight easing | `f(t) = 0.5·t + 0.5·(1 − cos πt)/2`; `f'(t) = 0.5 + (π/4)·sin πt` | Velocity 50% → 129% → 50% of the mean (10% → 74%, 25% → 106%). Never reaches zero, so consecutive flights hand over without a standstill. Maps [0,1]→[0,1], so it cannot change a duration |
| Dwells | Intro (first stop) and outro (last stop) keep `dwellMs`; **none between flights** — only the `arrivalHoldMs` beat (FV-31, below) | The next flight departs on arrival |
| Total | `intro + Σ (T(dᵢ) + arrivalHoldMs) + outro`; `totalMs` option ignored. FV-50's zoom-aware minimum was removed by FV-52 (below): every flight is plain `T(d)` | Adding or removing a flight changes no other flight |
| Boundary zoom | **Superseded by FV-32 (home zoom, below).** Was: at stop *k*: `restZoom(mean(cruise(leg k−1), cruise(leg k)))` over whichever neighbours exist; `restZoom(c) = clamp(c + 2.6, 2.5, 12)`, `cruise = zoomForDistance`. **Both pacing modes since FV-31** | One value shared by the arriving and departing flight, so zoom is C0 across the boundary. At the first and last stop it reduces to the intro/outro rest zoom, so those joins are continuous too |
| Flight zoom | Superseded by FV-31 below (both modes; pulls toward `flightPeakZoom` rather than `cruise`) | |
| Intro and outro progress | `smootherstep(t)` since FV-32 (was `smoothstep(t)`, FV-31) over the first / last dwell — both modes (manual used linear `t` before) | The flights either side have zero zoom velocity at the join; a linear ramp would arrive at full speed and stop dead |
| Heading-follow turn window (auto) | First **0.50** of the flight | A fifth of a 1–3 s flight is a 200–600 ms swing of the whole frame |
| Arrival effects | Keyed on `FrameState.arrivalAgeMs` (timeline ms since the last landing; `null` before the first) — never on dwell segments | With no dwell between flights, the arrival ring plays over the opening 520 ms of the next flight. FV-11's readout keys on the same field |

### Flight camera (FV-31)

Product-owner feedback: flights pulled back too far, even long ones, and the
pull-back should be eased and depend on how far the next stop is. One zoom
model now serves **both pacing modes**; manual keeps its totals and only its
zoom curve changes.

| Value | Setting | Why |
|---|---|---|
| Peak (widest) zoom of a flight | `flightPeakZoom(d) = zoomForDistance(d) + 1.8` (reference-frame zoom) | At `zoomForDistance` a leg spans only ~30% of the frame's short side, so pulling back to it overshot on every leg. Reference, 3,630 km State College → LAX at mid-flight: zoom ≈ 4.2 (4.27 from the leg's ground scale, 4.10 from a pixel match against our render) = `zoomForDistance(3630) + 1.8`, both ends in frame. Non-increasing in `d` |
| Flight zoom | **Superseded by FV-32 (below).** Was: `ramp(t) = Z₀ + (Z₁ − Z₀)·smoothstep(t)`; `zoom = ramp − max(0, ramp − flightPeakZoom(d))·sin²(πt)`; `Z₀`, `Z₁` the boundary zooms, `t` normalised *flight* time (hold excluded) | Ease-out on the way up, ease-in on the way down; every term has zero slope at `t = 0, 1`, so zoom is C1 at every boundary. Never zooms in past the ramp: a short hop between long legs just rides it |
| Resulting pull-back | A lone flight: **0.8 levels** (`restZoom − peak`; 0 under ~10 km where rest clamps). Was 2.6 on every leg. In a trip the ends are shared boundary zooms, so a long flight between short hops pulls back as far as it takes to frame the leg (e.g. Reims → Tokyo 6.7 → 2.8) and a short hop after a long leg pulls back not at all | "If it's close you don't need to zoom out so far." A ~100 km hop pulls back < 1 level in any company (tested) |
| Dwell zoom (manual) | The boundary zoom of that stop | Before FV-31 a manual leg ended on `restZoom(cruise(inbound))` and the dwell cut to `restZoom(cruise(outbound))` — a jump at every arrival |
| Arrival hold | **`ARRIVAL_HOLD_MS = 20`** (`src/anim/timeline.ts`), auto pacing only, after every landing. Between flights it leads the next travel segment (`Segment.holdMs`), vehicle drawn and still at the stop; after the last landing it lengthens the outro | Owner asked for "a .02 second pause". At 60 fps that is ~1 frame — a beat, not a visible stop; confirm or bump. A dwell segment would blink the vehicle out for that frame. `arrivalAgeMs` still counts from the landing, so the ring and readout start on touchdown, not after the hold. Manual pacing already dwells and ignores it |

**Known gap — closed by FV-32.** The reference rests wider than we did (its
stop zoom ≈ `zoomForDistance(inbound) + 0.9` against our `+ 2.6`); FV-32
replaces `restZoom` with a home zoom.

### Home zoom and camera path (FV-32)

Product-owner direction: hold one medium perspective, move laterally where
possible, zoom in only for very close stops and out only for far ones, always
returning to the medium view; and decouple the camera from the aircraft. All
values below are in reference-frame zoom (800 px short side, before FV-15's
`framingFor` offset), and apply to both pacing modes and every chase mode.

| Value | Setting | Why |
|---|---|---|
| Home zoom `Z_home` | **7.2** (`HOME_ZOOM`, `camera.ts`) | Reference State College ↔ UVA ↔ DC section: SIFT zoom track anchored on FV-31's ground-scale points runs 7.1–7.9. Low end, because the reference's steeper pitch shows more ground at the same scale, and the owner found the old 8.7–9.3 "a bit too close" |
| Leg target `Z(d)` | `flightPeakZoom(d)` if that is `< Z_home` (zoom out); `Z_home` if the leg fits (`d ≲ 450 km`); `Z_home + min(3, log2(40 / d))` for `d < 40 km` | Continuous and non-increasing in `d`. Lateral pan for everything that fits |
| Short-hop threshold | **Superseded by FV-37 (distance bands, below).** Was: **`SHORT_HOP_KM = 40`**, max zoom-in **3** levels (reached at 5 km), 1 level per halving | At home zoom a 40 km leg is ~1/7 of the frame's short side; below that the ends merge. The reference flies its 5 km hop ~4.5 levels in; 3 keeps the return gentle |
| Stop zoom | `I`, `O` = targets of the inbound/outbound leg (a missing one takes the other's; a lone stop is `Z_home`). If `min(I, O) < Z_home`: `min(Z_home, max(I, O), (I + Z_home)/2, (O + Z_home)/2)`; else `max(Z_home, min(I, O), (I + Z_home)/2, (O + Z_home)/2)` | Anticipation: the leg before a long one opens up half-way; a long leg lands half-way home and the next leg finishes the return. Between two wide legs the stop stays at the less wide one, so a short hop between long flights never zooms in then out. Mirror image for very short hops. Medium both sides → `Z_home` |
| Flight zoom | **Superseded by FV-53 (§ Zoom timeline).** Was: `ramp = Z₀ + (Z₁ − Z₀)·smootherstep(u)`; `zoom = ramp + reach·sin⁴(πu)`, `reach = −max(0, ramp − Z(d))` for a wide leg, `+max(0, Z(d) − ramp)` for a short hop, 0 otherwise; `u` = normalised flight time | Velocity and acceleration zero at both ends: C² at every join, no jerk spike at stops. A leg that fits between two home stops is a flat line |
| Camera centre | Independent path (`cameraPath.ts`), not the aircraft | Owner: the camera was "excessively coupled to the aircraft's position" |
| Stop anchor | The stop, moved toward the next stop by `min(0.12 × frame span at the stop's zoom, 0.25 × next leg)` | Lead room ahead of the direction of travel |
| Leg anchor | The point at `0.5 + lead / d` along the leg, `lead = min(0.12 × frame span at Z(d), 0.25 d)` | Just past the midpoint, so the aircraft — at the midpoint at mid-time — trails the centre |
| In-flight target | Aircraft + lead (departure lead → lead along the leg, weight `sin²(πu)` → arrival lead, `smootherstep(u)`), then pulled toward the leg anchor by `0.5 · sin⁴(πu)` (`FRAME_HOLD`) | Lets go of the aircraft only as fast as the zoom widens; the aircraft drifts across a frame holding the leg |
| Damping | Target sampled every **5 ms**; each axis of the unit vector filtered by a critically damped (two-stage) lag of **τ = 80 ms** forward, then backward; Catmull-Rom between samples | Zero-phase: anticipation before departure and follow-through after arrival of the same size (σ ≈ 160 ms), no overshoot, C² and smoother. Computed once per timeline and cached — no frame-to-frame state, so scrub-to-*t* equals play-to-*t* |
| Frame span | `800 × 2π·6371 km·cos(lat) / (512 · 2^z)` | Converts the frame fractions above to km |

### Camera refinement (FV-36)

Owner feedback on FV-32: keep the behaviour, dial back its intensity, and stop
a much longer upcoming flight from zooming the current one out of sight. The
current flight keeps visual priority. Supersedes the FV-32 rows it names.

| Value | Setting | Why |
|---|---|---|
| Default tilt | **30°** (`DEFAULT_CAMERA.pitch`, was 35°). FV-15's 9:16 scale (×0.7) still applies on top | "Slightly reduce the camera tilt" |
| Zoom amplitude | **`ZOOM_AMPLITUDE = 0.85`**: `Z(d) = Z_home + 0.85 · (Z_FV-32(d) − Z_home)`, both directions | "Slightly reduce overall zoom amplitude". State College → LAX mid-flight 4.18 → 4.64; a 5 km hop peaks 2.55 above home instead of 3 |
| Anticipation cap | Where a neighbour is wider than home: `C = max(I, O)` (the closer-framed leg), FV-32's stop zoom `raw`, then `stop = C − Δ · tanh((C − raw) / Δ)` with **`ANTICIPATION_MAX` Δ = 1.0** level | A soft saturating cap, never a hard clamp: slope 1 for small anticipations, asymptote Δ. The current leg is never framed more than 1 level wider than its own target. Between two wide legs `raw = C` and nothing changes |
| Deferred zoom-out | **Superseded by FV-53 (§ Zoom timeline).** Was: Unchanged FV-32 flight curve (smootherstep ramp + `sin⁴` excursion to `Z(d)`) | Whatever the capped stop zoom left undone, the long leg reaches during its own flight, peaking at mid-flight with the aircraft |

### Adaptive zoom (FV-37)

Product-owner comparison against the reference, 2026-12-31: the 5 km
Pittsburgh → CMU hop was barely larger than the aircraft. Legs are now framed
by **distance band** (owner decision, 2026-12-31). This supersedes FV-32's
`SHORT_HOP_KM` / 3-level cap and FV-36's amplitude on zoom-*in*; everything
else in FV-32/36 is unchanged.

| Quantity | Value (`camera.ts`) | Why |
|---|---|---|
| Bands | **short** `< MEDIUM_LEG_KM = 100` km · **medium** 100–`LONG_LEG_KM = 1000` km · **long** ≥ 1000 km (`legBand`) | Owner: "short hops under 100 km vs 100–1000 km vs 1000 km and above" |
| Short band | Zoom at which the endpoints' projected separation is **`SHORT_LEG_SPAN = 0.32`** of the frame's short side, under the actual camera pitch (north-south component × `cos(pitch)`), at the leg's mid-latitude. Smooth-max'd with `Z_home` (width 1 level) — a short leg never frames wider than home | Middle of the issue's 25–40 % band. Short-side framing holds at 16:9 and 9:16 (FV-15 normalisation) |
| Short → medium | Close-in fades to home over the last **`SHORT_BAND_FADE_OCTAVES = 0.5`** octave below 100 km (smootherstep in log-distance); exactly `Z_home` from 100 km | A 99 km and a 101 km leg frame alike (< 0.01 level) |
| Medium band | `Z_home`, widened only as far as the leg needs: `Z_home + 0.85·min(0, flightPeakZoom(d) − Z_home)`; range `[legTargetZoom(1000) ≈ 6.2, 7.2]` | Regional; same as FV-32/36 |
| Long band | Same fit curve (FV-36), `≤ 6.2` | Continuous at 1000 km by construction |
| Ceiling | **`MAX_LEG_ZOOM = 12`** reference-frame zoom, approached by a C¹ smooth-min (width 1 level) | Topo (World_Shaded_Relief) has native 256 px tiles to level 13 = map zoom 12; dark/light reach 15, satellite/hybrid 18. Checked by content at map zoom 12.08 on all five |
| Late anticipation (FV-52) | **Superseded by FV-53 (§ Zoom timeline).** Was: Flight zoom = **own framing** `from → own`, `own = clamp(Z(d), min(from, to), max(from, to))`, plus **anticipation** `(to − own) · late(p)`. `late(p) = smootherstep((p − ANTICIPATION_LATE_START) / (1 − ANTICIPATION_LATE_START))`, **`ANTICIPATION_LATE_START = 0.65`** of the leg's **distance**; `p` = the vehicle's eased progress (`autoEase` / smoothstep). Settling in toward `own` (and leaving a close-in) completes in the first `CLOSE_IN_RETURN`; zooming out runs over the flight with the `sin⁴` reach. Replaces FV-37's `ANTICIPATION_DEFER = 0.6` of *time*, which deferred zoom-outs only | Owner, 2026-12-31: anticipatory zoom came in too early, stacking on the mid-flight pan. Nothing of the next leg is applied before 65 % of the distance; it arrives on the final approach, steepest where the vehicle is closing on the destination, flat at both ends (C²). Targets, boundary zooms and durations unchanged. Peak rate stays within `MAX_ZOOM_RATE` on the tested trips |
| Anticipatory zoom-in | Zoom-in stop rule `max(H, min(I, O), H + a·(I − H), H + a·(O − H))` with **`ANTICIPATION_IN` a = 0.75** (FV-32 used ½) | Owner feedback on #90: "just as we pre-emptively zoom out for longer stretches, pre-emptively zoom in for the shorter ones". The camera reaches ¾ of the hop's close-in during the previous leg's arrival and the dwell. Strength scales with the close-in excess, which fades to 0 across the short → medium fade, so medium legs get none |
| Close-in flight | **Superseded by FV-53 (§ Zoom timeline).** Was: `ramp + max(0, Z(d) − ramp) · smootherstep(u / CLOSE_IN_RISE) · (1 − late(u))`, **`CLOSE_IN_RISE = 0.3`**, `late` = the late-anticipation weight (FV-52) | Rises the last ¼ in the first 30 % of the hop, holds the leg's framing until 65 % of its distance, then lets go: the whole path is readable for most of the hop (was a `sin⁴` peak at mid-flight only). C² at both ends |
| Leaving a close-in | **Superseded by FV-53 (§ Zoom timeline).** Was: A leg departing a stop closer than home returns to its own framing over the first **`CLOSE_IN_RETURN = 0.5`** of its flight (smootherstep) | Otherwise the aircraft outruns a street-level frame on the way out |
| Rate budget | Close-in excess over home soft-capped (smooth-min, width 1) at `MAX_ZOOM_RATE · flyingMs / ((1 − a) · 15/8 / CLOSE_IN_RISE)`, **`MAX_ZOOM_RATE = 0.015`** levels/ms | The rise after departure is the steepest part of a close-in. A hop squeezed to ~370 ms by manual pacing next to a 3,600 km leg closes in less rather than snapping |
| Clusters | No new rule: between two short legs the stop sits at `max(Z_home, min(I, O), …)` ≥ the less close-in neighbour, so a run of short legs never returns to home | Tested on a 4-leg Pittsburgh cluster |

### Zoom-aware pacing (FV-50) — removed by FV-52

FV-50 raised the auto-paced minimum flight of a leg crossing a distance band
(`ZOOM_CHANGE_MS_PER_BAND = 700` ms per band, capped at 2400 ms). The owner
asked for it to be removed on 2026-12-31: flights are plain `T(d)` again, and
band changes are absorbed by the late anticipation blend (§ Adaptive zoom,
"Late anticipation (FV-52)") instead of extra time.

### Adaptive zoom scheduling (FV-51)

Owner request, 2026-12-31, retried on top of FV-52's late blend (#110). An
extreme zoom-in (a 10,000 km flight into a 5 km hop) ran ≈ 7 levels in the
last ≈ 0.8 s of the flight, peaking at 17 levels/s, while the camera centre
was still catching up with the destination; the hop departed at ≈ 46 % of its
framed span. Auto pacing only; same-band arrivals keep FV-52's curve exactly. Since
2027-01-01 every band change is extended (see "Band-change dwell" below).
A/B: `?adaptiveZoom=0` turns it off (`TimelineOptions.adaptiveZoom`), band-change
dwell included — the exact pre-FV-51 timeline.

| Quantity | Value | Why |
|---|---|---|
| Adaptive arrival dwell | `timeline.ts`: `need = Δ / ZOOM_TRANSITION_RATE`, **8 levels/s**; `available = share · LATE_APPROACH_FRACTION · T(inbound)`; the hold grows by the shortfall, capped at **`ADAPTIVE_DWELL_CAP_MS` = 1100** (1500 before the 2027-01-01 owner trim) | 8 levels/s mean is a smootherstep peaking at FV-37's 15 levels/s. `Δ` runs from the inbound leg's framing to the stop's (`legZoomEstimate`, mirroring `boundaryZoom`). `share` = 1 after a home-zoom leg, ½ after one widened ≥ 1 level, which is still crossing the ground fast when its approach opens. 10,000 km → 5 km: +610 ms. The widest gap needs ≈ 1.1 s, so the cap is a backstop. Zoom-outs: 0 |
| Dynamic transition window | **Superseded by FV-53 (§ Zoom timeline).** Was: The inbound flight's late blend runs on through the extension, handing over (by the departure-framing weight) from distance pacing to time pacing across approach + extension | One even zoom hump that grows with `Δ`; 10,000 km → 5 km peaks at 10.2 levels/s, 25 levels/s² (was 17 / 73) |
| Minimum departure framing | At an extended stop the zoom moves from FV-37's 0.75 anticipation to the hop's own framing by `smootherstep(ext / DEPARTURE_FRAMING_RAMP_MS)`, **500 ms**; tolerance **0.25 level** | The hop departs framed (span 0.297 of the short side, target 0.32; was 0.078 on screen) |
| Bounds on scheduled zoom-ins | **Superseded by FV-53 (§ Zoom timeline).** Was: Velocity ≤ `MAX_ZOOM_RATE` × **1.06**, acceleration ≤ **`MAX_ZOOM_ACCEL` = 80 levels/s²** over 2,000–19,000 km into 2–20 km | Pure functions of `t`. Not applied to ordinary arrivals: FV-52's late blend reaches ≈ 15 levels/s and ≈ 140 levels/s² on the reference trip by owner-approved design |
| Logarithmic interpolation | Confirmed: every zoom blend in `camera.ts` is linear in zoom level (log2 of scale) | No change |
| **Band-change dwell** (owner request 2027-01-01, supersedes the shortfall-only rule above) | One rule, `adaptiveDwellMs` (`timeline.ts`): **0 when both legs are in the same FV-37 band** (`legBand`: < 100 km, 100–1000 km, ≥ 1000 km); on any band change, either direction, **`BAND_CHANGE_DWELL_FLOOR_MS` = 350** + **`BAND_CHANGE_DWELL_PER_LEVEL_MS` = 90** per level (owner: "slightly less", 2027-01-01; was 500 + 125) of `|legZoomEstimate(out) − legZoomEstimate(in)|`, never less than the zoom-in shortfall above, capped at **1100**; `DEPARTURE_FRAMING_RAMP_MS` = 350 matches the floor so any band change departs fully framed | "If the next path requires a perspective change, put a longer delay upon arriving". On the arrival dwell, not the flight (FV-50's padding was removed). Examples at the original 500 + 125 values (NYC → London → Oxford → Edinburgh → Tokyo): +0.94 s at London, +0.57 s at Oxford, +0.95 s at Edinburgh; now roughly 30 % shorter. Same-band stops keep FV-52's late blend exactly (the old shortfall never exceeded 15 ms inside a band). The floor applies even where the framings barely differ (99 km ↔ 101 km): the band, not the zoom, is the trigger |
| Perspective change while parked | **Superseded by FV-53 (§ Zoom timeline).** Was: Zoom-in: the inbound late blend runs on through the extension (as above). Zoom-out: the inbound flight lands on FV-37's anticipation unchanged (`arrivalZoom`), then the stop widens to the outbound leg's framing across the whole hold, smootherstep in time (`zoomFor`). Both: the stop departs at `departureFramingWeight(ext)` = 1 of the way (ext ≥ 500 ms) to the next leg's own framing (`boundaryZoom`) | The next leg starts already at its framing; zoom is at rest at touchdown and at departure (C²). The camera path frames lead room for the closer of the two stop zooms |
| Manual pacing | Unchanged (no extension) | Manual pacing keeps a fixed total; every stop already has a `dwellMs` pause, and taking time from the flights would re-pace every leg (the reason FV-44 keeps manual weights fixed) |

### Zoom timeline (FV-53)

Owner request, 2027-01-01: zoom-outs and pre-zooms felt disconnected — they ran
one per segment, each forced to rest at every touchdown and departure, so one
zoom-out split in two (reference trip at CMU: −6.6 → −0.03 → −7.7 levels/s)
and the sin⁴ reach left small in-flight reversals. Zoom now gets the centre
path's treatment: one precomputed, damped timeline per trip. Owner-approved
pure-core change (`camera.ts`, `cameraPath.ts`; option A). Both pacing modes,
every chase mode; targets (`legZoomFor`, `boundaryZoom`) and durations unchanged.

| Quantity | Value | Why |
|---|---|---|
| Keyframes | `zoomKeyframes` (`camera.ts`): spans of the timeline held at one zoom, in time order | The camera's zoom intent, independent of segment boundaries |
| Leg hold | Each leg holds its framing over **`LEG_HOLD_WINDOW` = 30–65 %** of its distance (the vehicle's eased progress) | Framed while it is flown; leaves where FV-52's late anticipation began (#110) |
| Leg framing | `legZoomFor(i)`; a leg wider than home is not framed closer than both of its stops (`min(Z, max(stop zooms))`), faded out for close-ins over **`CLOSE_IN_HOLD_FADE` = 0.5** level above home | As FV-52's `own` clamp: a medium hop between long flights never zooms in then out |
| Departs framed | A close-in, or a leg zoomed in to across a band-change dwell, holds from **`CLOSE_IN_HOLD_LEAD` = 0.5** of the hold before its departure instead of from 30 % — unless the stop before it is itself held | The damper rounds the end of a zoom-in symmetrically; this keeps the hop within `DEPARTURE_FRAMING_TOLERANCE` (0.25) at departure (≤ 0.03 on the reference trip) |
| Stops | A stop between two legs holds `boundaryZoom` across its hold only if it is a turning point, `(z − I)(z − O) > 0` with `I`, `O` the two legs' framings; otherwise none. A manual-pacing dwell always holds its stop | No stop, and no in-then-out, on a zoom that spans two legs; a manual dwell settles, as the centre path does |
| Intro / outro | The first dwell holds `boundaryZoom(0)` (FV-25 descends to it); the final dwell holds the last stop's zoom (FV-35/#113 pull back from it) | Joins unchanged: within 0.002 level on the acceptance trips |
| Between keyframes | Linear in zoom level, sampled every **5 ms** (`PATH_STEP_MS`) | |
| Damping | The centre path's zero-phase damper (`smoothTable`): two-stage critically damped lag forward then backward, **`ZOOM_DAMPING_TAU_MS` = 110 ms** (σ ≈ 220 ms); Catmull-Rom between samples (`sampleTable`) | Rounds every corner into C² motion, no overshoot, no lag. At 80 ms hold windows start to read as stalls. Cached per timeline and pitch — a lookup, so scrub = play |
| Bounds | After the intro: speed ≤ **`MAX_ZOOM_SPEED` = 8** levels/s, acceleration ≤ **`MAX_ZOOM_ACCEL` = 40** levels/s²; a long leg within **0.15** level of its framing at mid-flight | Reference trip 4.8 levels/s, 12 levels/s² (7.7 / 67 before) |
| Band-change dwell | Kept (FV-51): a zoom-in into a closer leg is spent across the approach and the parked hold, and the leg departs framed. A zoom-out no longer waits: it runs from the inbound leg's hold through landing, hold and departure into the outbound leg's. A/B **`?zoomOutDwell=0`** (`TimelineOptions.zoomOutDwell`) drops the dwell before a wider leg; default on until the owner compares | With the dwell a zoom-out simply has more time; without it the trip is shorter (reference 16.3 → 14.9 s) |
| Known trade-off | A 1–2 s hop's hold is rounded by up to ~0.15 level at mid-flight (short-leg span ≥ 0.23 of the short side at worst, target 0.25–0.40); in manual pacing a close-in starts ~0.2 s before the dwell ends | The price of one continuous move at σ ≈ 220 ms |

### Walking camera (FV-54)

Owner request, 2027-01-01: walks follow real trails (#126) and the relief rises
around them (#124), but the camera framed them near top-down at zoom ≈ 11.5 for
≈ 1 s. Owner-approved pure-core change (`camera.ts`, `cameraPath.ts`,
`timeline.ts`). Trips without a walk are unchanged, pose for pose.

| Quantity | Value | Why |
|---|---|---|
| Walk pitch | **`WALK_PITCH` = 52°** at the default 30° tilt; scaled with the configured tilt (`walkPitch(p) = p · 52/30`), so 9:16's 21° gives 36° | The terrain agent's 50–55° proposal; steep enough for slopes to read, short of the horizon |
| Walk framing | FV-37's screen-space rule under the walk pitch with a wider span, **`WALK_LEG_SPAN` = 0.5** of the short side, approaching **`WALK_MAX_ZOOM` = 13.5** softly; never wider than the plain leg framing. Yosemite Valley → Glacier Point 13.4, Zermatt → Gornergrat 12.5 (fit-limited) | The camera follows the walker along the trail, so the frame need not hold all of it. Above the Topo basemap's native z12, which overzooms slightly |
| Walk hold | The zoom timeline holds a walk's framing from departure to **`WALK_HOLD_END` = 85 %** of its distance (other legs: 65 %) | Most of the hike is seen close before the pull-back to the next leg |
| Pitch timeline | `pitchKeyframes`: a walk holds its pitch across its whole segment (the landing before it to its arrival); other legs hold the configured pitch over `LEG_HOLD_WINDOW`; a dwell holds it unless a walk touches that stop (the ramp runs through, or the tilt stays between two walks). Linear between, damped with **`PITCH_DAMPING_TAU_MS` = 150 ms** (σ ≈ 300 ms). Intro ends and outro starts on it | Zoom's machinery (FV-53): one continuous move, no stop at a touchdown. Peak tilt rate ≈ 30°/s on both hikes (zoom ≤ 6.7 levels/s, inside FV-53's 8), one rise and one fall per walk |
| Known trade-off | North-up: a trail that climbs a north-facing wall (Yosemite's Four Mile Trail) faces away from the camera and hides behind its ridge at 52° where 30° still saw it; it now shows through as the ghost (§3 Terrain) | North-up is fixed (§1); the ghost keeps the trail readable |

### Closing screen (FV-35, FV-40)

Product-owner direction, 2026-12-30 (reverses the earlier "no outro" decision).
At the end the camera pulls back to the trip's centre of gravity and slows to
a stop while the trip's totals appear. Reference: the last 2.5 s of
`multidevsample.mp4` (`9 PLACES · 14 FLIGHTS · 1 COUNTRY · 5 540 KM`).

| Value | Setting | Why |
|---|---|---|
| Closing window | **`OUTRO_MS = 4500`** (`timeline.ts`; 2800 before FV-40), the sum of the four phases below, appended to the final dwell. Auto: added to the total (`intro + Σ(T + hold) + dwell + hold + OUTRO_MS`). Manual: `totalMs` unchanged, taken from the travel budget. `TimelineOptions.outroMs` (default 0 = pre-FV-35 bytes); the app passes it via `DEFAULT_TIMELINE`. `Timeline.outroMs` records it | Long enough to pull back, reveal and hold ~1.5 s, as the reference holds ~2 s |
| Phases (FV-40) | The last `outroMs` of the final dwell, in order: **arrival `OUTRO_ARRIVAL_MS = 500`** · **pull-back `OUTRO_PULLBACK_MS = 1800`** · **reveal `OUTRO_REVEAL_MS = 700`** (stats fade in and count up) · **hold `OUTRO_HOLD_MS = 1500`**. These time the statistics only; the camera ignores them (see Motion). Scaled proportionally for another `outroMs` (`outroPhases`) | Owner comparison 2026-12-31: pull-back 1.2–1.8 s, reveal 0.6–0.8 s, hold 1.5–2.0 s; the longest pull-back keeps the zoom change gentle |
| Closing anchor | Visit-weighted centroid of all stop entries, slerped **`OUTRO_HOME_PULL = 0.4`** toward the most-visited place (ties: first visited); the centroid alone when nothing is revisited. If even the max zoom-out cannot frame every stop at 16:9, the anchor may step 0.25 / 0.5 / 0.75 toward a visited place when that frames more places (`closingAnchor`) | "Toward, but not completely" onto the favourite; "capture as much as you can" |
| Fitting window | Stops fitted inside `x ∈ [0.11, 0.89]·W`, `y ∈ [OUTRO_PILL_HEADROOM·H, statsBandTop − 0.05·H]`; `OUTRO_PILL_HEADROOM` (`labelPlacement.ts`, FV-40) = label safe margin 0.05 + (pill height + dot gap) × `PILL_MIN_SCALE` ≈ **0.118** (was a fixed 0.15) (`OUTRO_FRAME`), anchor at the window's centre (the camera centre is offset screen-down by the lift), measured on the globe's orthographic projection | Keeps every place and its pill above the statistics |
| Closing zoom | Tightest that fits the window, clamped to **`[OUTRO_MAX_ZOOM_OUT = 2.0, last stop's zoom]`** (reference-frame zoom) | 2.0 ≈ a whole hemisphere (globe ~1.05× the short side at 40°); never zooms in at the end |
| Motion | `outroEase(t) = smootherstep(1 − (1 − t)²)` over the **whole final dwell** (FV-35 movement, restored by owner decision 2026-12-31; FV-40 had confined it to the pull-back phase), for centre, zoom and pitch (→ 0, top-down). Centre: a keyframe on the FV-32 camera path, through the same damper. Bearing untouched | Zero velocity and acceleration at both ends (comes to rest on the final frame; the stats fade in while it is still slowing), but front-loaded: peak speed at t ≈ 0.29 then a long deceleration. Not in overview or orbit mode, nor with `endingZoomOut` off |
| Pills in the pull-back (FV-40) | Progress `p` read off the camera (`1 − pitch / resting pitch`, which is `outroEase` of the final dwell; zoom when the camera is flat; 0 with no pull-back). Every pill × `1 − 0.2p` in size (`OUTRO_LABEL.scale = 0.8`, on top of the zoom scale); intermediate pills (not at the first or last place — a revisit of either counts) also × `1 − 0.45p` in opacity (`intermediateOpacity = 0.55`). `src/map/layers/stops.ts` | Owner comparison 2026-12-31: oversized labels competed with the statistics |
| Distance readout | At the final stop its window is the final dwell **minus** `outroMs` | Gone before the statistics take the lower third |
| Reveal | The reveal phase. Per column: fade **500 ms** ease-out, rise **0.012** H (ease-out cubic), stagger up to **90 ms** left to right, compressed so the last fade ends with the phase. Count-up: **one shared clock** over the whole phase (ease-out cubic), ceil but held one short of the total until the phase ends, so every counter lands on the hold's first frame (a total of 1 shows at once) | Reference fades and counts up together in ~0.5 s; FV-40: all counters finish on the same frame |
| Tabular numerals | Digits in equal cells (`tabular`), **right-aligned on the final value's width**, centred on the column, so no digit moves sideways while counting | Canvas has no reliable `font-variant-numeric` |
| Backdrop | Linear gradient, transparent at **0.08** H above `statsBandTop` to black at **45 %** at the bottom edge, opacity of the most-revealed column (`STATS_GRADIENT`) | Subtle; legible on Light and Satellite alike |
| Columns | places (unique; stops < **0.5 km** apart are one place) · **one per transport mode used**, largest total first (ties: plane, car, walk) · countries (unique ISO codes; omitted when none) · distance (km, or mi per `distanceUnit`) | |
| Labels | `PLACE(S)`, `FLIGHT(S)`, `TRAIN RIDE(S)`, `DRIVE(S)`, `BOAT TRIP(S)`, `WALK(S)`, `COUNTRY / COUNTRIES`, `KM` / `MI`; singular only for exactly 1 | |
| Transport | One column per mode in the same row, same size as the rest (FV-40, owner 2026-12-31; replaced FV-35's upward stack). Zero modes hidden | Stacking put counts over the globe |
| Type, wide (aspect ≥ 1) | One row. Numeral Medium 500, **0.10** H, tabular, −0.02 em, baseline **0.78** H; label Semibold 600, **0.024** H, +0.16 em, baseline 0.42 numeral-em below; column centres **0.23 W** apart, narrowed so the row spans at most **0.92 W** (more than four columns); white, shadow `rgba(0,0,0,.4)` blur 0.25 em | Reference: numeral cap 88/1080 (≈ 0.11), label ≈ 0.026, baselines 0.78 / 0.82, pitch 0.23 W |
| Type, tall (aspect < 1) | One row for up to **2** columns, else two rows, the top row taking the odd one (`statsGrid`): numeral **0.062** H, label **0.016** H, lower baseline **0.84** H, rows **0.115** H apart, centres **0.46 W** apart (narrowed to 0.92 W ÷ columns per row). Either layout shrinks uniformly if a column would exceed 0.9 of its slot | Four columns do not fit 9:16 or 4:5 at a legible size |

Known limits: a world trip clamps and drops its outliers out of frame; in 9:16
a long place name's pill can cross the frame edge (pills are sized to height).
`prefers-reduced-motion` does not yet reach the HUD (same gap as FV-29).

### Intro and country titles (FV-25)

| Value | Setting | Why |
|---|---|---|
| Descent | The first dwell (`introWindow`, `camera.ts`), `smootherstep`, zoom from the globe to the stop's rest zoom, pitch 0 → configured | Eased at both ends: no abrupt start, jerk-free hand-over to the first flight. `timeline.ts` is frozen, so the descent cannot outgrow the 900 ms dwell; the *sequence* scales with the trip through the title's hold |
| Opening globe | Visible disc **0.69** of the short side (`INTRO_GLOBE_DIAMETER`), solved per first-stop latitude through MapLibre's perspective (camera 1.5 heights away) — `introGlobeZoom`, 1.70 at 40° N | Reference frame 0: a 748 px disc in 1080. Was a fixed zoom 1.4: a 0.57 disc at 40° N, larger toward the poles |
| Intro title | Starts **0.3** of the way into the descent (`INTRO_TITLE_LEAD`), then the §4 envelope; rides into the first flight | Reference: starts ~0.6 s into a 2.25 s descent, gone as the aircraft leaves |
| Change title | Arriving at a stop whose country differs from the last stop that had a code, **after that stop's distance readout** (`readoutWindowMs`) | Same-country legs never fire; a stop with no code neither fires nor resets. Readout and title share the centre-low spot |
| Cut short | At the next title, the next touchdown (its readout) and the closing statistics' reveal; fades shrink in proportion | Never two lines stacked, never under the statistics |
| Settings | "Intro" (descent + intro title; `CameraOptions.startingZoomIn`) and "Country titles" (changes), both default on; session only (not yet persisted) | Issue: both suppressible |
| No colour-flag font (Windows) | Name only | Detected once by pixels, as FV-12's pill did |

### Region highlight (FV-46)

When the vehicle enters a new state/province (admin-1) — or, at continental
zoom, a new country — that region is filled and outlined in the active leg's
colour. Admin-1 is the finest tier: there is no city tier (FV-49). Values: `REGION_HIGHLIGHT`
(`src/map/regions.ts`) and `REGION_STROKE` (`src/map/layers/country.ts`).

| Value | Setting | Why |
|---|---|---|
| Look | Leg colour (`legColor(legIndex)`): outline with a glow underneath, interior filled at low opacity | Product-owner request (FV-46, FV-49) |
| Stacking | Fill → glow → line, bottom to top; all beneath every `fv-*` overlay (route, arcs, ring, pills, vehicle), above the basemap | Never competes with the route or labels |
| Stroke | line **5/1080** of output height (2.5× FV-46's 2/1080), `line-join: round`, `line-cap: round`; glow **14/1080** wide, blur **8/1080**, at **45 %** of the line's opacity | Invariant 4; legible on all five basemaps including Light |
| Fill | Region polygon (holes subtract), **16 %** of the line's opacity, no antialias edge (the line covers it) | Reads as a tint on Satellite and Light alike without hiding the basemap |
| Timing | **250** ms in (ease-out), **500** hold, **500** out (ease-in), timeline ms, the shared `envelope` — outline, glow and fill on the same envelope | |
| Trigger | Precomputed once per timeline: sample each leg's `LegPath` every **10 km** (24–800 samples per leg), point-in-polygon per tier, entry refined by bisection, mapped back to timeline ms through `sampleFrame`'s easing | Pure; scrub = play |
| Once per trip | Each region highlights at most once; the start region never | |
| Brief stay | Ignored when shorter than **40 km** *and* **8 %** of the leg it starts on; a stay that reaches a stop always counts | Corner clips and border-hugging |
| Water gaps | A trip that starts in no region (a riverside or coastal city Natural Earth cuts out) treats the first region within 40 km as the start's | Montréal, New York |
| Tier | Reference-frame camera zoom (default choreography) at the crossing: **≥ 6.3** → state/province, below → country. A country entry at regional zoom shows only if no state entry coincides | ≈ a 1,000 km leg under the FV-32 camera; owner's 100 / 1,000 km bands. Short hops (< 100 km) use the state/province tier — no city tier (FV-49) |
| One at a time | Per tier: a crossing inside the previous highlight's fade-in + hold (**750** ms) is dropped, unless it is an arrival; a later one cuts the earlier's fade-out (fades compress, nothing pops) | No strobing on fast flights over small regions |
| Data | Natural Earth admin-0 50m (**226 KB**, 75 KB gzip) and admin-1 10m (**1.07 MB**, 299 KB gzip), public domain, mapshaper-simplified (25 % / 2 %, keep-shapes), quantised 5·10⁴, TopoJSON in `public/boundaries/`; fetched on first install, never bundled; validated by content (Topology with ≥ 200 / ≥ 3,000 geometries) | An unknown path on a dev or static host returns the SPA page with HTTP 200 |

### Output framing (FV-15)

The editor's map viewport **is** the output frame: the stage's largest box of
the preset's aspect, letterboxed on `--bg`. The camera composes for that box,
and the export renders the same box at a higher pixel ratio, so composition is
identical and only resolution changes.

| Value | Setting | Why |
|---|---|---|
| Presets | 16:9, 9:16, 1:1, 4:5 × 720p / 1080p / 4K (short side 720 / 1080 / 2160) × 24 / 30 / 60 fps; default 16:9 1080p 60 fps | 1080p vertical is 1080×1920. Every combination is even and ≤ 4096 px, MapLibre's default `maxCanvasSize` |
| Editor frame | Whole multiples of the aspect in lowest terms (`k·w × k·h` CSS px), `16 px` (`--sp-4`) gutter to the stage edge | MapLibre sizes its canvas `round(clientSize × pixelRatio)` from integer client sizes; a `k·w × k·h` box at pixel ratio `output.height / (k·h)` is exactly the output size, so the map is never resampled |
| Export pixel ratio | `output.height / viewport CSS height`, cleared after the export | Raises resolution only; the camera, pills, route and vehicle are laid out in CSS px as fractions of the viewport, the HUD as fractions of the output, so all of them keep their proportion of output height |
| Zoom normalisation | `zoom += log2(min(w, h) / 800)`, viewport in CSS px | MapLibre zoom is absolute; normalising to the short side makes composition independent of window size and keeps a leg the same fraction of the narrow side at every aspect. The overview is already fitted to the viewport and is not offset |
| Pitch in tall frames | `pitch × (1 − 0.3·s)`, `s = clamp((1 − aspect) / (1 − 9/16), 0, 1)`: full pitch at 1:1 and wider, ×0.7 at 9:16 | The extra height of a tall frame sits above the vehicle, where a tilted camera looks down-range into space at globe zooms |
| Safe-area guide | 1 px dashed `--line-soft` rectangle at the HUD corner inset (0.028 of frame height); on by default, toggle in Output | Editor-only DOM; never reaches the video (invariant 3) |

### Framerates (FV-06)

Preview 24 fps, export 60 fps, fully decoupled. Both sample the same pure
timeline, so they must produce identical geometry at equal `t`.

---

## 5 · Editor surface

- Keep the existing token set in `styles.css`; migrate to CSS custom properties
  on `:root` during FV-02 so three agents extend one scale rather than three.
- Tokens in `:root` (`styles.css`): spacing `--sp-half/1/1h/2/2h/3/4/5/6` (2, 4,
  6, 8, 10, 12, 16, 20, 24 px; 6 and 10 are the only half steps), icon-button
  size `--icon-btn` (24 px), translucent fills `--fill-1..6`, `--line-soft`,
  `--accent-wash(-strong)`. Rules use these, never raw px or rgba. Below 900 px
  the panel scrolls as one column so the stop list is never squeezed out.
- Settings block (UI pass 2): primary controls (map, camera, pacing, frame,
  resolution, Export) stay visible; frame rate, quality, safe-area, route and
  preview rate live under "More settings". Auto and Manual pacing occupy the
  same 40 px body so switching never shifts what is below. At >900 px the block
  scrolls on its own (max 50% of the panel) and the stop list keeps a 144 px
  floor. Overview padding is 12% of the shorter frame side, 16-90 px. Aspect
  and resolution persist in `flightvis.prefs.v1`.
- Reorder motion (dnd-kit's inline transition) is disabled under
  `prefers-reduced-motion`.
- Spacing on a 4 px grid. Radii: 6 px controls, 10 px panels, 999 px pills.
- Every control reachable and operable by keyboard. Drag-and-drop always has a
  keyboard equivalent.
- **The map is the product** — chrome stays quiet. New controls go into
  existing groups before a new panel is invented.
- Beware CSS specificity: `input[type='date']` is (0,1,1) and beats a
  single-class rule like `.fv-date` at (0,1,0). This already cost one bug where
  stop names were invisible.

---

## 6 · Geocoding notes

Photon's `osm_value` is **unreliable for ranking** — Tokyo the city comes back
as `place=province`, and Tokyo International Airport as `place=island`. Rank on
Photon's normalised `type` field instead, as `src/geo/geocode.ts` already does.
Request `&lang=en` for Latin names.

Use a single font in `text-font`, not a stack: MapLibre comma-joins the array
into one glyph URL, and `['Noto Sans Bold','Open Sans Bold','sans-serif']`
returns a 2,725-byte stub where `['Open Sans Bold']` alone returns 80,025 bytes.

## 7 · Road routing (FV-43)

Car legs follow roads and walking legs follow footpaths and trails; every
other mode is a great circle until it gets a provider (`PATH_PROVIDERS` in
`src/store/routes.ts`, `ROUTE_PROFILES` in `src/geo/routing.ts`: car →
`driving`, walk → `foot`). Values live in `ROUTING` / `ROUTE_LIMITS`
(`src/geo/routing.ts`) and here. A walk leg gets everything a car leg does from
its routed path: timing by path length (FV-44), the drawn and draped line, the
walker's heading, the camera's smoothed track (FV-45), distance readout, stats
and region crossings.

| Value | Setting | Why |
|---|---|---|
| Provider (keyless) | FOSSGIS OSRM `routing.openstreetmap.de/routed-car` (car), `/routed-foot/route/v1/foot` (walk) | CORS `*`, no key. Central Park → Times Square: foot 3.49 km at 4.5 km/h, car 4.57 km — different geometry |
| Provider (keyed) | Mapbox Directions (`driving` / `walking`) when `VITE_MAPBOX_TOKEN` is set | OSRM-shaped, same validator |
| Simplification | Douglas–Peucker, tolerance = **1/2000 of the leg's routed length**, in a local km projection | Pittsburgh → State College: 3,369 → 127 points, 110 m tolerance; bends stay recognisable |
| Max waypoint snap | **5 km** | FOSSGIS answers `Ok` for New York → London by snapping New York to Portugal (5,529 km) |
| Length plausibility | routed ≥ **0.95 ×** great circle, ≤ **4 ×** great circle **+ 50 km** | Shorter is impossible; far longer is a wrong snap |
| Walk: max snap | **2 km** | A walk starts on a path; a farther snap is the wrong valley |
| Walk: length plausibility | ≤ **3 ×** great circle **+ 8 km** | Longer is a walk around a lake or bay nobody took → straight line. The slack keeps real hikes: Yosemite Valley → Glacier Point is 2.1 km straight, 9.8 km by trail (4.6 ×) |
| Walk: routed only up to | **100 km** straight line | Longer "walks" are multi-day treks shown at a zoom where trail detail is invisible; they stay a plain (not approximate) straight line and are never sent to the keyless service |
| Debounce | **600 ms** after the last stop change | One request per leg change |
| Spacing | ≥ **1 s** between requests, one at a time | FOSSGIS fair use |
| Cache | `flightvis.routes.v1`, keyed `provider\|mode\|from\|to` (6 dp), **300** entries, open trip never evicted | Reload and export work offline |

Validated by content: `code: "Ok"`, non-empty geometry, snap distance, length
ratio. A `NoRoute`, a far snap or an implausible length is a **no-route**
verdict (persisted); a network error or 5xx is **unavailable** (not persisted,
retried on the next change). Either way the leg draws as a surface great circle
flagged `approximate`, and the stop list says "No driving route — showing
straight line" ("No walking route" for a walk). Export is disabled while any
routed leg is pending.

### Travelling a routed leg (FV-44)

The timeline carries each leg's `LegPath` (`Timeline.paths`, from
`currentLegPaths` via `store/derived.ts`). A flight's path is its great circle,
so everything below leaves flights bit-identical.

| Value | Setting | Why |
|---|---|---|
| Auto duration | `T(lengthKm)`: Pittsburgh → State College is 218 km by road (184 km great circle) → **1.21 s** (1.19 s straight) | One duration law for every mode. Tuned for flights: a 2–3 h drive lasts about as long as a 200 km hop; see the PR for the owner's call |
| Manual duration | Unchanged: `sqrt(great-circle km)` weights | A route resolving never re-paces a manual trip |
| Position | `path.pointAt(s)`, **`s = f(t)` as a fraction of distance** (`FrameState.pathS`) | Constant speed profile however unevenly a road's vertices are spaced; exactly at the stop at the leg's end |
| Ends | A road that does not start / end on its stop (the router snaps to the nearest road) is joined to the stop with a straight piece (`anchorPath`) | The vehicle departs from and lands on the stop dot; the line touches it |
| Reveal | Travelled line sliced by distance (`sliceByDistance`), ending at `pointAt(s)`; the 3D layer's surface strip uses `s = cumKm / lengthKm` per vertex and `progress = pathS` | The line ends under the car, never ahead or behind it |
| Drawn | `kind: 'surface'` legs flat on the ground (elevation 0, or on the relief while terrain is on — §3, FV-54) in the arc layer's own pass; `kind: 'arc'` bowed as before | Same draw order and globe occlusion as flights. Walk legs are `surface` too (a foot route, or a great circle while pending / failed), so they lie flat as well |
| Vehicle | On the road at `pathS`, level (pitch 0). Heading (FV-45): mean of 9 chords, each from a point in a window centred on the car to the point one look-ahead further along the road, weighted by the road each spans; look-ahead = max(**2 km** — **0.1 km** for a walk, whose trail turns every hundred metres —, **1 car length** on the ground), window = 1 look-ahead, each ≤ **15 %** of the drive; window and chords are cut at the road's ends | A pure function of `s` and the car's drawn length: turns into a bend as it reaches it, never twitches at dense vertices, and a car drawn 40 km long zoomed out holds the general course instead of swinging through 2 km bends. FV-41's departure turn starts from the road's arrival heading |
| Car model (FV-45) | Original low-poly mesh built in code (`buildCarMesh`, ~240 triangles): chamfered body on a darker sill, tapered glasshouse, lighter roof, four wheels, head and tail lamps; colours from `car.svg`; **0.74** of the sprite box nose to tail; lit and drop-shadowed like the plane | Consistent with FV-34's plane; the same footprint FV-13's car sprite had. Walk stays a sprite card. Modes are plane, car and walk only: train and boat were removed (owner decision 2027-01-01); stored trips and old share links map train → car and boat → plane (`normalizeMode`) |
| Camera on a drive (FV-45) | `cameraPath` tracks a smoothed copy of the road (`roadTrack`): Gaussian mean of `pointAt` over ±2σ, **σ = 0.12** of the road length, end offsets faded out over 2σ so it starts and ends on the stops; 129-sample table. The leg's mid-flight anchor and lead along the leg read the same track. FV-37's zooms unchanged | The general trajectory, not every turn; no extra close-ups for driving. Flights and other modes take the great-circle path, bit-identical |
| Mode swap (FV-45) | Plane ↔ car within FV-34's arrival fade-out / delayed fade-in window (`VEHICLE_FADE_OUT_MS`, `VEHICLE_FADE_IN_DELAY`, `VEHICLE_FADE_IN`): never both visible | No pop |
| Distances (FV-45) | Outro total and the HUD distance readout use `Timeline.legKm` (`LegPath.lengthKm`: driving km on a drive) | A road trip counts the distance driven. `FrameState.distanceKm` (the Controls figure) is still great-circle |
| Pending route | The leg's straight surface line (`legPathFor`, `approximate`), timed by its straight length; the timeline rebuilds when the road arrives | Playback never waits on the network; export is disabled until it resolves |
| Region crossings | `RegionClock.legPaths = Timeline.paths` | A drive crossing a state line highlights when the car, on its road, crosses it |


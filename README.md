# FlightVis

Plot the places you travelled to during the year, then play the trip back as a
smooth animation on a 3D globe — and export it as a video.

A self-hosted take on [mult.dev](https://mult.dev)'s map animation editor.

## How it works

The globe is **MapLibre GL JS** in globe projection. That is the key choice: it
provides a real 3D globe with satellite imagery and a camera that already
understands bearing, pitch and zoom, so none of that has to be rebuilt.

| Concern | mult.dev uses | FlightVis uses |
| --- | --- | --- |
| Renderer | MapLibre GL JS (globe projection) | the same |
| Basemaps | MapTiler (satellite, hybrid, topo, dark/light) | MapTiler if you add a key, otherwise keyless Esri tiles |
| Place search | Google Places Autocomplete | [Photon](https://photon.komoot.io) — keyless OSM geocoder |
| Ground routes | Google Directions (road-following) | great-circle arcs (see *Limitations*) |
| Video render | server-side | in-browser `MediaRecorder` |

Everything works with no API keys and no account.

## Quick start

```bash
npm install
npm run dev
```

Then open http://localhost:5173.

1. Search for a place and press Enter to add it.
2. Keep adding stops in the order you travelled. Reorder with ↑/↓, or set dates
   and press **Sort by date**.
3. Pick how you arrived at each stop (plane, train, car, boat, walk).
4. Choose a map style, camera mode and length, then press play.
5. **Export video** renders the animation to a WebM file.

Your itinerary is saved to `localStorage`, so a refresh will not lose it.

## Optional: MapTiler styles

The default basemaps need no key. For the exact style set mult.dev uses:

```bash
cp .env.example .env
# add your key from https://cloud.maptiler.com/account/keys/
```

The app picks the key up automatically and switches the style list over.

## Camera modes

| Mode | Behaviour |
| --- | --- |
| **Follow** | Chases the vehicle heading-up, pulling back at mid-leg and closing in on arrival. |
| **Overview** | Holds the whole route in frame with a slow drift. |
| **Orbit** | Follows the vehicle while rotating around it. |

## Architecture

```
src/
  geo/greatCircle.ts   great-circle interpolation, bearings, antimeridian unwrapping
  geo/geocode.ts       Photon place search
  trip.ts              trip model: stops, legs, transport modes
  anim/timeline.ts     pure "where is the traveller at time t" model
  anim/camera.ts       pure camera pose for a given moment
  anim/player.ts       drives the map from the timeline (rAF loop)
  anim/export.ts       frame-locked canvas capture to WebM
  map/basemaps.ts      style registry (keyless + MapTiler)
  map/layers.ts        route lines, stop pins, moving vehicle marker
  map/useMapInstance.ts  MapLibre lifecycle
  ui/                  sidebar, search, transport bar
```

The timeline and camera are **pure functions of time** with no frame-to-frame
state. That is what makes a scrubbed preview, 30 fps playback and a 60 fps
export agree exactly rather than drifting apart.

## Tests

```bash
npm test
```

Covers the great-circle math against published city-pair distances, the
antimeridian cases that are easy to get wrong and invisible until a route
snaps across the map, and timeline sampling (monotonic progress, contiguous
segments, exact endpoints).

## Export notes

- Capture is frame-locked (`captureStream(0)` + `requestFrame()`), so the output
  is correct even when tiles load slowly — but it runs at roughly 8× the clip
  length. A 30-second animation takes a few minutes.
- Output is WebM (VP9) in Chrome and Firefox. Safari records MP4.
- The recording is exactly what is on the canvas, at the window's current size.
  Resize the window before exporting to change the output resolution.

## Limitations

- **Ground routes are great-circle arcs, not roads.** A "car" leg draws the
  direct line rather than following the road network. Adding real routing means
  wiring in a directions service (OSRM is the keyless option).
- **3D terrain** is a Style setting (*More style settings → 3D terrain*):
  **Off**, **Walking legs** (default) or **Always**. Walking legs eases the
  relief in around each walk — for hikes at close zoom — and keeps every other
  leg flat; a trip with no walk never loads elevation data. It needs **no key**:
  the elevation comes from the keyless Terrarium tiles on AWS Open Data, or
  MapTiler's `terrain-rgb-v2` DEM when `VITE_MAPTILER_KEY` is set. **Always**
  costs roughly 40–60 % more GPU time per frame on the 50-stop fixture.
  `VITE_TERRAIN=on` (dev) makes Always the initial value.
- Photon is a shared public instance. It is rate-limited and occasionally slow.

## Attribution

Imagery © Esri, Maxar, Earthstar Geographics. Place data © OpenStreetMap
contributors. Terrain (when enabled) © Mapzen, AWS Open Data. Attribution is shown on the map and must be kept.

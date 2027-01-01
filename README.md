# FlightVis

Turn a list of places into an animated trip on a 3D globe. Arrange stops,
preview the route, and export a video from your browser.

FlightVis runs without an account or server-side rendering. Trip documents are
stored in your browser; place search, map tiles, and routed legs use the
configured external providers.

## Get started

Requires Node.js 22.

```bash
npm ci
npm run dev
```

Open <http://localhost:5173>.

## Make a trip

1. Search for places and add them in travel order, or import a GPX, KML, or
   GeoJSON file. Reorder stops or sort them by date.
2. Choose how you travelled between stops: plane, car, or walk.
3. Adjust the map, camera, titles, pacing, and route style in **Style**.
4. Play or scrub the preview, then choose the frame shape, resolution, frame
   rate, and quality in **Export**.
5. Export a video, save the trip in your browser, or share it with a link.

## Features

- Four camera modes: Follow, Heading, Overview, and Orbit.
- Auto or fixed-length pacing, with timeline-based playback and scrubbing.
- Great-circle flight paths and road or foot routing for ground legs.
- Landscape, vertical, square, and portrait video framing.
- MP4/H.264 when supported, with WebM as a fallback. Browsers without
  WebCodecs use MediaRecorder and may produce approximate timing.
- Optional 3D terrain, intro and country titles, and place-label flags.
- Multiple locally saved trips, undo/redo, and shareable trip links.

## Providers and configuration

The default map styles and Photon place search work without API keys. Optional
keys enable MapTiler styles and terrain, or Mapbox Directions routing. Without
a Mapbox token, routed legs use the public OSRM service.

Set keys before starting Vite:

```bash
VITE_MAPTILER_KEY=your-key VITE_MAPBOX_TOKEN=your-token npm run dev
```

Terrain can use keyless Terrarium elevation tiles or MapTiler terrain. The
**3D terrain** setting offers Off, Walking legs, and Always; Always uses more
GPU resources.

Public geocoding and routing services may be rate-limited or unavailable.

## Development

```bash
npm run build
npm test
npm run lint
```

Built with React, TypeScript, Vite, and MapLibre GL JS.

## Data attribution

Map imagery © Esri, Maxar, Earthstar Geographics. Place data © OpenStreetMap
contributors. Terrain data © Mapzen and AWS Open Data. Required attribution is
shown on the map.

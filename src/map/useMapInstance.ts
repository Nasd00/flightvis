/**
 * Creates and owns the MapLibre instance.
 *
 * Globe projection is the whole reason this app uses MapLibre rather than a
 * hand-rolled three.js sphere: it gives a real globe with satellite imagery,
 * terrain-correct tiles and a camera that already understands bearing/pitch.
 */

import { useEffect, useRef, useState } from 'react';
import { Map as MLMap, type StyleSpecification } from 'maplibre-gl';
import { attachCompositor, destroyCompositor } from '../anim/compositor';
import { getBasemap, styleFor } from './basemaps';
import { RouteLayers, THEMES } from './layers';
import { attachTerrain } from './terrain';

export interface MapInstance {
  map: MLMap | null;
  layers: RouteLayers | null;
  ready: boolean;
  error: string | null;
}

/**
 * Force globe projection.
 *
 * Keyless styles declare it inline, but a MapTiler style URL arrives as plain
 * mercator, so it has to be set again every time a style loads.
 */
function applyGlobe(map: MLMap): void {
  try {
    map.setProjection({ type: 'globe' });
  } catch {
    // Older MapLibre builds fall back to mercator; the app still works.
  }
}

export function useMapInstance(
  containerRef: React.RefObject<HTMLDivElement | null>,
  basemapId: string,
): MapInstance {
  // Held in state, not a ref: consumers render against the map, so they need a
  // re-render when it appears. Reading `ref.current` during render would hand
  // them a stale null on the first pass.
  const [instance, setInstance] = useState<{
    map: MLMap;
    layers: RouteLayers;
  } | null>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Which basemap the map currently has loaded, so we never call setStyle with
  // the style that is already applied — that would tear down the route layers
  // for no reason.
  const appliedRef = useRef<string | null>(null);
  // Read inside the creation effect only, so changing it never recreates the map.
  const initialBasemapRef = useRef(basemapId);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const basemap = getBasemap(initialBasemapRef.current);
    let map: MLMap;
    try {
      map = new MLMap({
        container,
        style: styleFor(basemap) as string | StyleSpecification,
        center: [10, 25],
        zoom: 1.4,
        attributionControl: { compact: true },
        canvasContextAttributes: {
          // Required so the canvas can be captured for video export.
          preserveDrawingBuffer: true,
          antialias: true,
        },
        maxPitch: 75,
        // MapLibre fades symbols in over 300 ms of *wall clock* when label
        // collision changes. That is invariant 1's prohibition, and it is
        // measurable: with the default fade, the exported frame at t and the
        // preview frame at t differ wherever a label has just appeared, and two
        // renders of the same t do not even agree with each other. At 0 a
        // frame is a pure function of timeline position again. Timeline-driven
        // label fades are FV-12's, where they can be sampled per frame.
        fadeDuration: 0,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not initialise the map');
      return;
    }

    const layers = new RouteLayers(map, THEMES[basemap.theme]);
    // The preview is the composite canvas, not the map canvas — see A1 in
    // CLAUDE.md. Mounting it here rather than in App.tsx keeps the one thing
    // that owns the map's canvases in the one place that owns the map.
    attachCompositor(map);
    // FV-23: no-op unless VITE_TERRAIN is set; re-applies itself after restyles.
    const detachTerrain = attachTerrain(map);

    map.on('load', () => {
      applyGlobe(map);
      layers.install();
      appliedRef.current = basemap.id;
      setReady(true);
    });
    map.on('error', (e) => {
      // Tile 404s are common on keyless providers at high zoom; only surface
      // failures that stop the map working entirely.
      const message = (e as { error?: { message?: string } }).error?.message ?? '';
      if (message.includes('style') || message.includes('Failed to fetch')) {
        setError(message);
      }
    });

    setInstance({ map, layers });

    return () => {
      detachTerrain();
      destroyCompositor(map);
      layers.destroy();
      map.remove();
      setInstance(null);
      setReady(false);
      appliedRef.current = null;
    };
  }, [containerRef]);

  // Swap basemaps without tearing the map down.
  useEffect(() => {
    if (!instance || !ready) return;
    if (appliedRef.current === basemapId) return;

    const { map, layers } = instance;
    const basemap = getBasemap(basemapId);
    const theme = THEMES[basemap.theme];

    // setStyle drops every custom source and layer, so reinstall after it
    // lands. RouteLayers replays its cached data, so the route survives.
    const reinstall = () => {
      applyGlobe(map);
      layers.setTheme(theme);
      layers.install();
      layers.setTheme(theme);
    };

    appliedRef.current = basemapId;
    map.once('styledata', reinstall);
    map.setStyle(styleFor(basemap) as string | StyleSpecification);

    return () => {
      map.off('styledata', reinstall);
    };
  }, [basemapId, instance, ready]);

  return {
    map: instance?.map ?? null,
    layers: instance?.layers ?? null,
    ready,
    error,
  };
}

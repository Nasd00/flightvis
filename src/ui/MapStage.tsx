/**
 * The globe, and the player that drives it.
 *
 * This is where the imperative world is bounded: the map instance and the
 * `Player` are created here, registered with the playback slice so buttons can
 * reach them, and fed from slice state through effects. Nothing above it in the
 * tree knows either object exists.
 *
 * The player is held in state rather than a ref so the effects below can depend
 * on it. That replaced an explicit epoch counter whose only job was to re-run
 * the route effect after the player appeared — without it, a restored trip built
 * its timeline before the map was ready and drew nothing.
 */

import { useEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { CameraOptions } from '../anim/camera';
import { getCompositor } from '../anim/compositor';
import { fitFrame } from '../anim/export';
import { HUD_SAFE_AREA } from '../hud';
import { Player } from '../anim/player';
import type { Timeline } from '../anim/timeline';
import { useMapInstance } from '../map/useMapInstance';
import { clearFrame, writeFrame } from '../store/frame';
import { useTimeline } from '../store/derived';
import { selectOutputSize, useExportStore } from '../store/export';
import { attachMap, attachPlayer, usePlaybackStore } from '../store/playback';
import { selectCameraOptions, useStyleStore } from '../store/style';
import { countRender } from './renderLog';

/** Clear space between the editor frame and the stage edge, CSS px (`--sp-4`). */
const FRAME_GUTTER = 16;

/**
 * Where a playhead on `from` sits on `to` after a pacing switch: the same leg
 * (or the same stop's dwell) at the same fraction of it. Auto has no dwell at
 * intermediate stops, so there the playhead lands on that leg's arrival.
 * Null when the two timelines are not the same trip, so the caller resets.
 */
function remapPlayhead(from: Timeline, to: Timeline, ms: number): number | null {
  if (from.pacing === to.pacing || from.legs.length !== to.legs.length) return null;
  const a = from.segments;
  let i = a.length - 1;
  while (i > 0 && ms < a[i].startMs) i--;
  const seg = a[i];
  const frac = seg.durationMs > 0 ? Math.min(1, (ms - seg.startMs) / seg.durationMs) : 0;
  const same = to.segments.find((t) =>
    seg.kind === 'travel'
      ? t.kind === 'travel' && t.legIndex === seg.legIndex
      : t.kind === 'dwell' && t.stopIndex === seg.stopIndex,
  );
  if (same) return same.startMs + frac * same.durationMs;
  const arrive = to.segments.find((t) => t.kind === 'travel' && t.legIndex === seg.stopIndex - 1);
  return arrive ? arrive.startMs + arrive.durationMs : null;
}

interface Box {
  width: number;
  height: number;
}

/**
 * The editor frame: the stage's largest box of the output aspect (FV-15).
 *
 * The map viewport *is* this box, so the camera composes for the output's
 * shape and every map overlay sized as a fraction of the viewport is already a
 * fraction of the output. The export then renders this same viewport at a
 * higher pixel ratio — see `exportVideo`.
 */
function useFrameBox(stageRef: RefObject<HTMLDivElement | null>): Box {
  const aspect = useExportStore((s) => s.aspect);
  const resolution = useExportStore((s) => s.resolution);
  const [stage, setStage] = useState<Box>({ width: 0, height: 0 });

  useEffect(() => {
    const el = stageRef.current;
    if (!el) return;
    const measure = () => {
      const width = el.clientWidth;
      const height = el.clientHeight;
      setStage((prev) =>
        prev.width === width && prev.height === height ? prev : { width, height },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [stageRef]);

  const { width, height } = fitFrame(
    stage.width,
    stage.height,
    selectOutputSize({ aspect, resolution }),
    FRAME_GUTTER,
  );
  return useMemo(() => ({ width, height }), [width, height]);
}

export function MapStage() {
  countRender('MapStage');

  const stageRef = useRef<HTMLDivElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const basemapId = useStyleStore((s) => s.basemapId);
  const styleCamera = useStyleStore(selectCameraOptions);
  const showSafeArea = useExportStore((s) => s.showSafeArea);
  const aspect = useExportStore((s) => s.aspect);
  const resolution = useExportStore((s) => s.resolution);
  // Narrow layouts size the stage to the output's shape (styles.css).
  const out = selectOutputSize({ aspect, resolution });
  const stageStyle = { '--frame-ratio': out.height / out.width } as CSSProperties;
  const box = useFrameBox(stageRef);
  const cameraOptions = useMemo<CameraOptions>(
    () => (box.width > 0 ? { ...styleCamera, viewport: box } : styleCamera),
    [styleCamera, box],
  );
  const speed = usePlaybackStore((s) => s.speed);
  const setMapReady = usePlaybackStore((s) => s.setMapReady);
  const setPlaying = usePlaybackStore((s) => s.setPlaying);
  const timeline = useTimeline();

  const { map, layers, ready, error } = useMapInstance(containerRef, basemapId);
  const [player, setPlayer] = useState<Player | null>(null);

  useEffect(() => {
    setMapReady(ready);
    // MapLibre opens its compact attribution on load, and at editor-frame
    // sizes that pill covers a tenth of the map. Start it collapsed to the (i)
    // button: the credit stays one click away, as the imagery licence needs.
    if (ready) {
      containerRef.current
        ?.querySelector('.maplibregl-ctrl-attrib')
        ?.classList.remove('maplibregl-compact-show');
    }
  }, [ready, setMapReady]);

  useEffect(() => {
    if (!map || !layers || !ready) return;
    // The camera is read imperatively so that changing it does not tear the
    // player down; the effect below pushes every later change.
    const camera = selectCameraOptions(useStyleStore.getState());
    const instance = new Player(map, layers, camera, {
      onFrame: (frame, timeline) => {
        writeFrame(frame);
        // The preview HUD samples the same state the exporter hands it, so the
        // frame at t matches in both (invariant 2).
        getCompositor(map).setHudState({ timeMs: frame.timeMs, frame, timeline });
      },
      onEnd: () => setPlaying(false),
    });
    attachMap(map);
    attachPlayer(instance);
    setPlayer(instance);
    return () => {
      instance.destroy();
      attachPlayer(null);
      attachMap(null);
      setPlayer(null);
    };
  }, [map, layers, ready, setPlaying]);

  // Resize before the camera hears about the new frame: the player fits its
  // overview with `cameraForBounds`, which reads the map's current size, and
  // MapLibre's own resize observer would only catch up a frame later.
  useEffect(() => {
    if (map && box.width > 0) map.resize();
  }, [map, box]);

  useEffect(() => {
    player?.setCamera(cameraOptions);
  }, [player, cameraOptions]);

  // A new frame shape while paused: recompose the frame on screen.
  useEffect(() => {
    if (!player || player.isPlaying || box.width === 0) return;
    if (player.currentMs > 0) player.seek(player.currentMs);
    else player.showFullRoute();
  }, [player, box]);

  useEffect(() => {
    player?.setSpeed(speed);
  }, [player, speed]);

  // Rebuild the route whenever the itinerary changes. While paused this also
  // re-renders the static preview so edits show up immediately.
  const prevTimeline = useRef<Timeline | null>(null);
  useEffect(() => {
    if (!player) return;
    const before = prevTimeline.current;
    const beforeMs = player.currentMs;
    prevTimeline.current = timeline;
    player.setTimeline(timeline);
    if (!timeline) {
      player.reset();
      clearFrame();
      return;
    }
    if (!player.isPlaying) {
      // Switching pacing rebuilds the same segments with new lengths, so a
      // paused playhead keeps its leg and its place within it.
      const mapped = before && beforeMs > 0 ? remapPlayhead(before, timeline, beforeMs) : null;
      if (mapped !== null) {
        player.seek(mapped);
      } else {
        player.showFullRoute();
        clearFrame();
      }
    }
  }, [player, timeline]);

  return (
    <>
      <div className="fv-stage" ref={stageRef} style={stageStyle}>
        <div className="fv-frame" style={{ width: box.width, height: box.height }}>
          <div className="fv-map" ref={containerRef} />
          {showSafeArea && box.height > 0 && (
            // Editor-only guide at the HUD's corner inset. It is DOM, so it can
            // never reach the video (invariant 3).
            <div
              className="fv-safe-area"
              aria-hidden="true"
              style={{ inset: Math.round(box.height * HUD_SAFE_AREA) }}
            />
          )}
        </div>
      </div>
      {!ready && !error && (
        <div className="fv-boot" role="status">
          <span className="fv-spinner" aria-hidden="true" />
          Loading the globe…
        </div>
      )}
      {error && (
        <div className="fv-boot fv-boot-error" role="alert">
          <strong>Map failed to load.</strong>
          <span>{error}</span>
        </div>
      )}
    </>
  );
}

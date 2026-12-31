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

import { useEffect, useRef, useState } from 'react';
import { getCompositor } from '../anim/compositor';
import { Player } from '../anim/player';
import { useMapInstance } from '../map/useMapInstance';
import { clearFrame, writeFrame } from '../store/frame';
import { useTimeline } from '../store/derived';
import { attachMap, attachPlayer, usePlaybackStore } from '../store/playback';
import { selectCameraOptions, useStyleStore } from '../store/style';
import { countRender } from './renderLog';

export function MapStage() {
  countRender('MapStage');

  const containerRef = useRef<HTMLDivElement>(null);
  const basemapId = useStyleStore((s) => s.basemapId);
  const cameraOptions = useStyleStore(selectCameraOptions);
  const speed = usePlaybackStore((s) => s.speed);
  const setMapReady = usePlaybackStore((s) => s.setMapReady);
  const setPlaying = usePlaybackStore((s) => s.setPlaying);
  const timeline = useTimeline();

  const { map, layers, ready, error } = useMapInstance(containerRef, basemapId);
  const [player, setPlayer] = useState<Player | null>(null);

  useEffect(() => {
    setMapReady(ready);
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

  useEffect(() => {
    player?.setCamera(cameraOptions);
  }, [player, cameraOptions]);

  useEffect(() => {
    player?.setSpeed(speed);
  }, [player, speed]);

  // Rebuild the route whenever the itinerary changes. While paused this also
  // re-renders the static preview so edits show up immediately.
  useEffect(() => {
    if (!player) return;
    player.setTimeline(timeline);
    if (!timeline) {
      player.reset();
      clearFrame();
      return;
    }
    if (!player.isPlaying) {
      player.showFullRoute();
      clearFrame();
    }
  }, [player, timeline]);

  return (
    <>
      <div className="fv-map" ref={containerRef} />
      {!ready && !error && <div className="fv-boot">Loading the globe…</div>}
      {error && (
        <div className="fv-boot fv-boot-error" role="alert">
          <strong>Map failed to load.</strong>
          <span>{error}</span>
        </div>
      )}
    </>
  );
}

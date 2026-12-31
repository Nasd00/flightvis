/**
 * Highlights the stop the animation is currently at, without rendering.
 *
 * The active stop changes as the animation plays, so driving it through props
 * would reconcile the whole itinerary — fifty rows — on every readout tick.
 * Instead the list is rendered once and the class is toggled directly on the
 * row elements, which is a handful of `classList` calls against nodes React has
 * already placed.
 *
 * React owns `className` on those rows, so the class is re-applied after every
 * render as well as on every publish: a render that rewrites `className`, or a
 * keyed reorder that moves a row to a different index, must not leave the
 * highlight stranded on the wrong stop.
 */

import { useCallback, useEffect, type RefObject } from 'react';
import { getFrameSnapshot, subscribeFrame } from '../store/frame';

export const ACTIVE_CLASS = 'is-active';
export const INDEX_ATTR = 'data-stop-index';

export function applyActiveStop(root: HTMLElement | null, activeIndex: number): void {
  if (!root) return;
  const rows = root.querySelectorAll<HTMLElement>(`[${INDEX_ATTR}]`);
  for (const row of rows) {
    const index = Number(row.dataset.stopIndex);
    row.classList.toggle(ACTIVE_CLASS, index === activeIndex);
  }
}

export function useActiveStopHighlight(ref: RefObject<HTMLElement | null>): void {
  const apply = useCallback(() => {
    applyActiveStop(ref.current, getFrameSnapshot()?.activeStopIndex ?? -1);
  }, [ref]);

  useEffect(() => subscribeFrame(apply), [apply]);
  // Deliberately dependency-free: runs after every render of the list.
  useEffect(apply);
}

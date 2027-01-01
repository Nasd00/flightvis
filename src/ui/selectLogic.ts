/**
 * Pure logic behind <Select>: keyboard, type-ahead and menu placement.
 *
 * Kept free of React and the DOM so the WAI-ARIA select-only combobox
 * behaviour is covered by unit tests rather than by eye.
 */

/** Rows a PageUp / PageDown jumps, as in a native listbox. */
export const PAGE_STEP = 10;
/** A pause longer than this starts a new type-ahead search. */
export const TYPEAHEAD_RESET_MS = 500;

export type SelectKeyResult =
  /** Open the menu with this option active. */
  | { kind: 'open'; active: number }
  /** Move the active option; the value does not change yet. */
  | { kind: 'move'; active: number }
  /** Choose the active option and close. */
  | { kind: 'commit'; active: number }
  /** Choose the active option, close, and let Tab move focus on. */
  | { kind: 'tab'; active: number }
  /** Close without changing the value. */
  | { kind: 'close' }
  | { kind: 'none' };

export interface SelectKeyState {
  open: boolean;
  /** The highlighted option while open. */
  active: number;
  /** The option holding the current value, or -1. */
  selected: number;
  disabled: readonly boolean[];
}

export function firstEnabled(disabled: readonly boolean[]): number {
  return disabled.findIndex((d) => !d);
}

export function lastEnabled(disabled: readonly boolean[]): number {
  for (let i = disabled.length - 1; i >= 0; i--) if (!disabled[i]) return i;
  return -1;
}

/**
 * The enabled option `by` rows from `from` in direction `dir`, not wrapping.
 * Skips disabled rows onward; if none remain that way, stays put.
 */
export function stepEnabled(disabled: readonly boolean[], from: number, dir: 1 | -1, by = 1): number {
  const n = disabled.length;
  if (n === 0) return -1;
  const target = Math.max(0, Math.min(n - 1, from + dir * by));
  for (let i = target; i >= 0 && i < n; i += dir) if (!disabled[i]) return i;
  // Nothing enabled beyond the target: take the last enabled row between here and it.
  for (let i = target - dir; i !== from && i >= 0 && i < n; i -= dir) if (!disabled[i]) return i;
  return from;
}

/** Where the highlight starts when the menu opens: the current value if it can be chosen. */
export function openingActive(selected: number, disabled: readonly boolean[]): number {
  return selected >= 0 && !disabled[selected] ? selected : firstEnabled(disabled);
}

export function selectKey(key: string, s: SelectKeyState, altKey = false): SelectKeyResult {
  const { disabled } = s;
  if (firstEnabled(disabled) < 0) return { kind: 'none' };

  if (!s.open) {
    switch (key) {
      case 'ArrowDown':
      case 'ArrowUp':
      case 'Enter':
      case ' ':
        return { kind: 'open', active: openingActive(s.selected, disabled) };
      case 'Home':
        return { kind: 'open', active: firstEnabled(disabled) };
      case 'End':
        return { kind: 'open', active: lastEnabled(disabled) };
      default:
        return { kind: 'none' };
    }
  }

  switch (key) {
    case 'ArrowDown':
      return { kind: 'move', active: stepEnabled(disabled, s.active, 1) };
    case 'ArrowUp':
      return altKey ? commitOrClose(s) : { kind: 'move', active: stepEnabled(disabled, s.active, -1) };
    case 'PageDown':
      return { kind: 'move', active: stepEnabled(disabled, s.active, 1, PAGE_STEP) };
    case 'PageUp':
      return { kind: 'move', active: stepEnabled(disabled, s.active, -1, PAGE_STEP) };
    case 'Home':
      return { kind: 'move', active: firstEnabled(disabled) };
    case 'End':
      return { kind: 'move', active: lastEnabled(disabled) };
    case 'Enter':
    case ' ':
      return commitOrClose(s);
    case 'Escape':
      return { kind: 'close' };
    case 'Tab':
      return s.active < 0 || disabled[s.active] ? { kind: 'close' } : { kind: 'tab', active: s.active };
    default:
      return { kind: 'none' };
  }
}

function commitOrClose(s: SelectKeyState): SelectKeyResult {
  return s.active >= 0 && !s.disabled[s.active] ? { kind: 'commit', active: s.active } : { kind: 'close' };
}

/**
 * Type-ahead: the first enabled option whose label starts with `query`.
 * Repeating one letter ("ppp") cycles through the options starting with it,
 * from the row after the active one; a longer query searches from the active row.
 */
export function typeaheadMatch(
  labels: readonly string[],
  disabled: readonly boolean[],
  query: string,
  active: number,
): number | null {
  const q = query.toLocaleLowerCase();
  if (!q || labels.length === 0) return null;
  const repeated = [...q].every((c) => c === q[0]);
  const needle = repeated ? q[0] : q;
  const start = repeated ? active + 1 : Math.max(active, 0);
  const n = labels.length;
  for (let k = 0; k < n; k++) {
    const i = (((start + k) % n) + n) % n;
    if (!disabled[i] && labels[i].toLocaleLowerCase().startsWith(needle)) return i;
  }
  return null;
}

/** Whether a key press is a printable character for type-ahead. */
export function isTypeaheadKey(key: string, mods: { ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return key.length === 1 && !mods.ctrlKey && !mods.metaKey && !mods.altKey;
}

export interface MenuPlacement {
  side: 'below' | 'above';
  /** Distance from the viewport top to the menu's top (below), or from the viewport bottom to its bottom (above). */
  offset: number;
  maxHeight: number;
}

/**
 * Open below the trigger when the menu fits there or there is at least as much
 * room below as above; otherwise flip up. The menu never leaves the viewport.
 */
export function placeMenu(
  trigger: { top: number; bottom: number },
  viewportH: number,
  naturalH: number,
  opts: { gap: number; margin: number; maxH: number },
): MenuPlacement {
  const below = viewportH - trigger.bottom - opts.gap - opts.margin;
  const above = trigger.top - opts.gap - opts.margin;
  const want = Math.min(naturalH, opts.maxH);
  if (want <= below || below >= above) {
    return { side: 'below', offset: trigger.bottom + opts.gap, maxHeight: Math.max(0, Math.min(opts.maxH, below)) };
  }
  return { side: 'above', offset: viewportH - trigger.top + opts.gap, maxHeight: Math.max(0, Math.min(opts.maxH, above)) };
}

/** Left edge that keeps a menu of `width` inside the viewport, aligned to the trigger's left where possible. */
export function clampLeft(triggerLeft: number, width: number, viewportW: number, margin: number): number {
  return Math.max(margin, Math.min(triggerLeft, viewportW - margin - width));
}

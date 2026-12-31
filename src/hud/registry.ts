/**
 * Element discovery.
 *
 * The acceptance bar for FV-10 is that adding an element touches no existing
 * one — and, because FV-11 and FV-25 run in the same wave and list only their
 * own element file under _Touches_, it must not touch a shared list either.
 * So the draw list is not written down anywhere: every module under
 * `elements/` is picked up by Vite's `import.meta.glob`, and its default
 * export, if it is a `HudElement`, joins the list.
 *
 * Order is declared by each element (`order`), never by file name or import
 * order, so renaming a file cannot reshuffle the frame.
 */

import type { HudElement } from './types';

export function isHudElement(value: unknown): value is HudElement {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Partial<HudElement>;
  return (
    typeof v.id === 'string' &&
    v.id.length > 0 &&
    typeof v.draw === 'function' &&
    (v.order === undefined || Number.isFinite(v.order))
  );
}

/** Low `order` first; `id` breaks ties so the result never depends on input order. */
export function sortElements(elements: readonly HudElement[]): HudElement[] {
  return [...elements].sort(
    (a, b) => (a.order ?? 0) - (b.order ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * Turn a `{ path: module }` map into the draw list.
 *
 * Throws on a duplicate id or on an element module with no valid default
 * export: either is a mistake in a new element, and failing loudly at startup
 * beats a readout that silently never appears.
 */
export function collectElements(modules: Record<string, unknown>): HudElement[] {
  const found: HudElement[] = [];
  const seen = new Map<string, string>();
  for (const path of Object.keys(modules).sort()) {
    if (/\.test\.[jt]s$/.test(path)) continue;
    const element = (modules[path] as { default?: unknown } | null)?.default;
    if (!isHudElement(element)) {
      throw new Error(`${path}: a HUD element module must default-export a HudElement.`);
    }
    const clash = seen.get(element.id);
    if (clash) {
      throw new Error(`HUD element id "${element.id}" is used by both ${clash} and ${path}.`);
    }
    seen.set(element.id, path);
    found.push(element);
  }
  return sortElements(found);
}

/**
 * `import.meta.glob` is a Vite compile-time transform; under plain node (the
 * test runner) it does not exist and the call throws. Tests build their draw
 * lists explicitly, and `registry.test.ts` reproduces this discovery from the
 * file system, so the fallback is never what ships.
 */
function discover(): Record<string, unknown> {
  try {
    return import.meta.glob(['./elements/*.ts', '!./elements/*.test.ts'], { eager: true });
  } catch {
    return {};
  }
}

/** Every element under `elements/`, in paint order. */
export const DISCOVERED_HUD_ELEMENTS: readonly HudElement[] = collectElements(discover());

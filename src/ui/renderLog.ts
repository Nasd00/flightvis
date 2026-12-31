/**
 * Dev-only render instrumentation.
 *
 * FV-02's claim is that the stop list does not re-render during playback, and a
 * claim about re-renders needs a number. `window.__fvRenders` carries one per
 * instrumented component; read it in the console before and after a playback
 * and diff it. Compiled out of production builds by the `import.meta.env.DEV`
 * guard, so this costs nothing in the shipped bundle.
 */

declare global {
  interface Window {
    __fvRenders?: Record<string, number>;
  }
}

export function countRender(name: string): void {
  if (!import.meta.env.DEV) return;
  const counts = (window.__fvRenders ??= {});
  counts[name] = (counts[name] ?? 0) + 1;
}

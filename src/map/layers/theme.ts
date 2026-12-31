/**
 * The palette every overlay reads.
 *
 * One entry per basemap theme, because a route that is legible on satellite
 * imagery disappears on a light canvas. This is the *fallback* palette: it is
 * what a feature gets when it carries no colour of its own. FV-07's per-leg
 * hues (`docs/SPEC.md` §3) arrive as feature properties and win over these.
 *
 * This module holds values and types only — it is not a layer, and importing it
 * from a layer does not make two layers aware of each other.
 */

export interface RouteTheme {
  line: string;
  glow: string;
  ahead: string;
  dot: string;
  dotHalo: string;
  label: string;
  labelHalo: string;
}

export const THEMES: Record<'satellite' | 'dark' | 'light', RouteTheme> = {
  satellite: {
    line: '#ffd24a',
    glow: 'rgba(255, 170, 40, 0.45)',
    ahead: 'rgba(255, 255, 255, 0.5)',
    dot: '#ffffff',
    dotHalo: '#ff9f1a',
    label: '#ffffff',
    labelHalo: 'rgba(0, 0, 0, 0.85)',
  },
  dark: {
    line: '#5ad1ff',
    glow: 'rgba(60, 170, 255, 0.4)',
    ahead: 'rgba(170, 200, 230, 0.45)',
    dot: '#ffffff',
    dotHalo: '#3aa6ff',
    label: '#eaf2ff',
    labelHalo: 'rgba(5, 10, 25, 0.9)',
  },
  light: {
    line: '#e5484d',
    glow: 'rgba(229, 72, 77, 0.3)',
    ahead: 'rgba(90, 100, 120, 0.4)',
    dot: '#ffffff',
    dotHalo: '#e5484d',
    label: '#1a2030',
    labelHalo: 'rgba(255, 255, 255, 0.92)',
  },
};

/**
 * The one font name allowed in `text-font`.
 *
 * MapLibre comma-joins a font *stack* into a single glyph URL, and
 * openmaptiles answers the combined name with a 2,725-byte stub that fails to
 * parse, where `Open Sans Bold` alone returns 80,025 bytes. See `docs/SPEC.md`
 * §6. Never turn this into a stack.
 */
export const LABEL_FONT: [string] = ['Open Sans Bold'];

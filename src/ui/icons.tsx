/**
 * The editor's one icon family: 16 px grid, 1.5 px round stroke, currentColor.
 * Play, pause and the grip are filled, as media and drag glyphs conventionally
 * are. Icons are always decorative — the button that holds one carries the
 * accessible name.
 */

const PATHS = {
  play: <path d="M5 3.5v9l7.5-4.5z" fill="currentColor" stroke="none" />,
  pause: (
    <g fill="currentColor" stroke="none">
      <rect x="4" y="3.5" width="2.75" height="9" rx="0.75" />
      <rect x="9.25" y="3.5" width="2.75" height="9" rx="0.75" />
    </g>
  ),
  undo: <path d="M5.5 4 3 6.5 5.5 9M3 6.5h6.25a3.25 3.25 0 0 1 0 6.5H7" />,
  redo: <path d="M10.5 4 13 6.5 10.5 9M13 6.5H6.75a3.25 3.25 0 0 0 0 6.5H9" />,
  grip: (
    <g fill="currentColor" stroke="none">
      <circle cx="6" cy="4" r="1.1" />
      <circle cx="10" cy="4" r="1.1" />
      <circle cx="6" cy="8" r="1.1" />
      <circle cx="10" cy="8" r="1.1" />
      <circle cx="6" cy="12" r="1.1" />
      <circle cx="10" cy="12" r="1.1" />
    </g>
  ),
  pencil: <path d="m3 13 .6-2.6L10.4 3.6a1.4 1.4 0 0 1 2 2L5.6 12.4zM9.3 4.7l2 2" />,
  up: <path d="M8 13V3.5M4 7.5l4-4 4 4" />,
  down: <path d="M8 3v9.5M4 8.5l4 4 4-4" />,
  close: <path d="m4.5 4.5 7 7m0-7-7 7" />,
  chevron: <path d="m6.5 4 4 4-4 4" />,
  check: <path d="m3.5 8.5 3 3 6-7" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  link: (
    <path d="M7 9a2.5 2.5 0 0 0 3.5 0l2-2A2.5 2.5 0 0 0 9 3.5l-.75.75M9 7a2.5 2.5 0 0 0-3.5 0l-2 2A2.5 2.5 0 0 0 7 12.5l.75-.75" />
  ),
  route: <path d="M4 12.5a1.5 1.5 0 1 0 0-.01M12 4.5a1.5 1.5 0 1 0 0-.01M5.5 11.5C9 10.5 7 5.5 10.5 4.5" />,
  sort: <path d="M5 3v10M2.5 10.5 5 13l2.5-2.5M11 13V3M8.5 5.5 11 3l2.5 2.5" />,
  file: <path d="M9 2.5H4.5v11h7V5zM9 2.5V5h2.5M8 11V7.5M6.5 9 8 7.5 9.5 9" />,
  download: <path d="M8 2.5v7.5M4.75 6.75 8 10l3.25-3.25M3 13h10" />,
  search: <path d="M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.25 10.25 13.5 13.5" />,
  trash: <path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.5 8.5h6l.5-8.5" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return (
    <svg
      className={className ? `fv-icon ${className}` : 'fv-icon'}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

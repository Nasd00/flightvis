/**
 * A trip, packed into a URL fragment (FV-24).
 *
 * No account, no server, no storage: the whole document travels in the part of
 * the URL after `#`, which browsers never send to a server. Pure apart from the
 * platform's `CompressionStream`, which Node 22 and every evergreen browser
 * ship, so the encoder is tested in Node exactly as it runs in the tab.
 *
 * The wire shape is deliberately terse — a stop is a positional array, a mode
 * is a small integer — because the budget is a link that survives a chat app,
 * and keys repeated twenty times are what deflate would otherwise spend it on.
 * It is versioned (`1.` prefix) so a later layout can be read beside this one.
 *
 * What is *not* carried: stop ids (client-side identity, regenerated on open —
 * a place can be visited twice, so ids are never meaningful across devices)
 * and road geometry for car legs, which `store/routes.ts` re-fetches and caches
 * from the leg's endpoints and mode. The leg mode itself is carried, so the
 * receiver routes the same legs the sender did.
 */

import type { SavedTrip } from '../store/savedTrip';
import { coerceSavedTrip } from '../store/savedTrip';
import { newStopId, normalizeMode, type Stop } from '../trip';

/** The fragment key: `#trip=1.<base64url>`. */
export const FRAGMENT_KEY = 'trip';
const VERSION = '1';

/**
 * Index order is the wire format — append only, never reorder. Train (1) and
 * boat (3) are retired but keep their slots so old links decode (`normalizeMode`).
 */
const MODES: readonly string[] = ['plane', 'train', 'car', 'boat', 'walk'];

export interface SharedTrip {
  name?: string;
  doc: SavedTrip;
}

/**
 * `[name, context, lng, lat, mode, date?, countryCode?, shortName?]` — trailing
 * optionals elided, an absent one before a present one written as `0`. The
 * 8th slot (FV-47) is new; links made before it simply lack it and decode as
 * "no override".
 */
type WireStop = [string, string, number, number, number, (string | 0)?, (string | 0)?, string?];

interface WireTrip {
  n?: string;
  s: WireStop[];
  b?: string;
  d?: number;
  c?: string;
  w?: number;
  u?: 1 | 0;
  p?: 'a' | 'm';
}

function toWireStop(stop: Stop): WireStop {
  const out: WireStop = [
    stop.name,
    stop.context,
    stop.coord[0],
    stop.coord[1],
    Math.max(0, MODES.indexOf(stop.mode)),
  ];
  const tail: Array<string | 0 | undefined> = [stop.date, stop.countryCode, stop.shortName || undefined];
  while (tail.length && tail[tail.length - 1] === undefined) tail.pop();
  for (const v of tail) out.push(v ?? 0);
  return out;
}

function fromWireStop(value: unknown): unknown {
  if (!Array.isArray(value)) return null;
  const [name, context, lng, lat, mode, date, countryCode, shortName] = value as unknown[];
  return {
    id: newStopId(),
    name,
    context,
    coord: [lng, lat],
    mode: normalizeMode(MODES[typeof mode === 'number' ? mode : -1]),
    ...(typeof date === 'string' ? { date } : {}),
    ...(typeof countryCode === 'string' ? { countryCode } : {}),
    ...(typeof shortName === 'string' && shortName.trim() ? { shortName } : {}),
  };
}

/** The document as the wire shape. Exported for the size test. */
export function toWire(trip: SharedTrip): WireTrip {
  const { doc } = trip;
  const wire: WireTrip = { s: doc.stops.map(toWireStop) };
  if (trip.name) wire.n = trip.name;
  if (doc.basemapId) wire.b = doc.basemapId;
  wire.d = doc.durationSec;
  wire.c = doc.cameraMode;
  if (doc.routeWidth !== undefined) wire.w = doc.routeWidth;
  if (doc.showUpcomingRoute !== undefined) wire.u = doc.showUpcomingRoute ? 1 : 0;
  if (doc.pacing !== undefined) wire.p = doc.pacing === 'auto' ? 'a' : 'm';
  return wire;
}

/**
 * The wire shape back to a document, through the same tolerant coercion the
 * saved-trip reader uses — a hand-edited or truncated link degrades the way a
 * half-written save does, stop by stop, rather than by throwing.
 */
export function fromWire(value: unknown): SharedTrip | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const w = value as Record<string, unknown>;
  if (!Array.isArray(w.s)) return null;
  const coerced = coerceSavedTrip({
    stops: w.s.map(fromWireStop),
    basemapId: w.b ?? '',
    durationSec: w.d,
    cameraMode: w.c,
    routeWidth: w.w,
    showUpcomingRoute: w.u === undefined ? undefined : w.u === 1,
    pacing: w.p === 'a' ? 'auto' : w.p === 'm' ? 'manual' : undefined,
  });
  const doc: SavedTrip = {
    stops: coerced.stops ?? [],
    basemapId: coerced.basemapId ?? '',
    durationSec: coerced.durationSec ?? 30,
    cameraMode: coerced.cameraMode ?? 'follow',
    ...(coerced.routeWidth === undefined ? {} : { routeWidth: coerced.routeWidth }),
    ...(coerced.showUpcomingRoute === undefined ? {} : { showUpcomingRoute: coerced.showUpcomingRoute }),
    ...(coerced.pacing === undefined ? {} : { pacing: coerced.pacing }),
  };
  return { ...(typeof w.n === 'string' && w.n ? { name: w.n } : {}), doc };
}

/* -- Bytes ---------------------------------------------------------------- */

async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error('not base64url');
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/* -- Public API ----------------------------------------------------------- */

/** The fragment value, without `#trip=`: `1.<base64url(deflate-raw(json))>`. */
export async function encodeTrip(trip: SharedTrip): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(toWire(trip)));
  const packed = await pipe(json, new CompressionStream('deflate-raw'));
  return `${VERSION}.${toBase64Url(packed)}`;
}

/** Never throws: anything unreadable is `null`, and the caller opens an empty editor. */
export async function decodeTrip(value: string): Promise<SharedTrip | null> {
  try {
    const dot = value.indexOf('.');
    if (dot < 0 || value.slice(0, dot) !== VERSION) return null;
    const bytes = await pipe(fromBase64Url(value.slice(dot + 1)), new DecompressionStream('deflate-raw'));
    return fromWire(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  } catch {
    return null;
  }
}

/** The `trip=` value out of a `location.hash`, or `null` when there is none. */
export function readFragment(hash: string): string | null {
  const body = hash.startsWith('#') ? hash.slice(1) : hash;
  for (const part of body.split('&')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq) === FRAGMENT_KEY) return part.slice(eq + 1);
  }
  return null;
}

/** A full share URL for `base` (any URL; its own fragment is replaced). */
export async function shareUrl(base: string, trip: SharedTrip): Promise<string> {
  const url = new URL(base);
  url.hash = `${FRAGMENT_KEY}=${await encodeTrip(trip)}`;
  return url.toString();
}

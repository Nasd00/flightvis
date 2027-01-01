/**
 * Import a route from a GPX, KML or GeoJSON file.
 *
 * Drop a file on the strip or press "Choose file" (a real button, so the file
 * picker is reachable from the keyboard). Nothing is added until the preview is
 * confirmed. Confirming is one `addStops` call, which the trip store records as
 * a single undo step. A bad file shows its specific message and leaves the
 * trip untouched.
 */

import { useEffect, useId, useRef, useState } from 'react';
import { useTripStore } from '../store/trip';
import { ImportError, MAX_FILE_BYTES, parseGeoFile, type ImportPreview } from '../import/parse';
import { Icon } from './icons';
import './importDropzone.css';

const PREVIEW_ROWS = 5;
const ACCEPT = '.gpx,.kml,.geojson,.json,application/gpx+xml,application/vnd.google-earth.kml+xml,application/geo+json,application/json';

export function ImportDropzone() {
  const addStops = useTripStore((s) => s.addStops);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<(ImportPreview & { filename: string }) | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const errId = useId();

  useEffect(() => {
    if (preview) confirmRef.current?.focus();
  }, [preview]);

  async function load(file: File | undefined) {
    if (!file) return;
    setError(null);
    setPreview(null);
    if (file.size > MAX_FILE_BYTES) {
      setError(`${file.name} is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB, which is more than a route needs.`);
      return;
    }
    setBusy(true);
    try {
      const result = parseGeoFile(file.name, await file.text());
      setPreview({ ...result, filename: file.name });
    } catch (e) {
      setError(e instanceof ImportError ? `${file.name}: ${e.message}` : `${file.name} could not be read.`);
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  function confirm() {
    if (!preview) return;
    addStops(preview.stops);
    setPreview(null);
  }

  if (preview) {
    const n = preview.stops.length;
    return (
      <section
        className="fv-import"
        aria-label="Import preview"
        onKeyDown={(e) => e.key === 'Escape' && setPreview(null)}
      >
        <div className="fv-import-card">
          <h2>{preview.filename}</h2>
          <p role="status">
            {preview.source === 'track'
              ? `${preview.trackPoints?.toLocaleString()} track points simplified to ${n} stops.`
              : `${n} ${n === 1 ? 'place' : 'places'} found.`}{' '}
            They will be added after your current stops.
          </p>
          <ul className="fv-import-list">
            {preview.stops.slice(0, PREVIEW_ROWS).map((s) => (
              <li key={s.id}>
                <span>{s.name}</span>
                {s.date && <span>{s.date}</span>}
              </li>
            ))}
            {n > PREVIEW_ROWS && (
              <li>
                <span>and {n - PREVIEW_ROWS} more</span>
              </li>
            )}
          </ul>
          {preview.warnings.map((w) => (
            <p key={w} className="fv-notice">{w}</p>
          ))}
          <div className="fv-import-actions">
            <button type="button" className="fv-btn fv-btn-sm" onClick={() => setPreview(null)}>Cancel</button>
            <button type="button" className="fv-btn fv-btn-sm fv-btn-primary" ref={confirmRef} onClick={confirm}>
              Add {n} {n === 1 ? 'stop' : 'stops'}
            </button>
          </div>
        </div>
      </section>
    );
  }

  return (
    <div className="fv-import">
      <div
        className="fv-import-zone"
        data-over={over}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void load(e.dataTransfer.files[0]);
        }}
      >
        <span className="fv-import-text" role="status">
          {busy ? (
            <>
              <span className="fv-spinner" aria-hidden="true" />
              Reading file…
            </>
          ) : over ? (
            'Drop to preview the route'
          ) : (
            'Have a GPX, KML or GeoJSON route? Drop it here.'
          )}
        </span>
        <button
          type="button"
          className="fv-btn fv-btn-sm"
          disabled={busy}
          aria-busy={busy}
          onClick={() => inputRef.current?.click()}
          aria-describedby={error ? errId : undefined}
        >
          <Icon name="file" />
          Import file
        </button>
        <input
          ref={inputRef}
          className="fv-import-input"
          type="file"
          accept={ACCEPT}
          tabIndex={-1}
          aria-label="Import route file"
          onChange={(e) => void load(e.target.files?.[0])}
        />
      </div>
      {error && (
        <p className="fv-error fv-import-error" id={errId} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/**
 * The editor panel, grouped by task: Trip → Style → Export.
 *
 * Three tabs rather than one long column, so each task shows only its own
 * controls (Hick's law) while the primary action — Export video — stays pinned
 * to the panel's foot whichever tab is open. Every tab stays mounted and is
 * only hidden, so a half-typed search, an open rename or a probed encoder
 * survives a tab switch.
 *
 * Tabs follow the WAI-ARIA pattern: one tab stop for the list, arrows move
 * between tabs and activate them, Home and End jump. The panels share one grid
 * cell so a switch is a short crossfade rather than a blank frame; inactive
 * panels are `inert` (out of the tab order and the accessibility tree) and
 * hidden once they have faded.
 */

import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { addPlace, useTripStore } from '../store/trip';
import { ExportAction } from './ExportAction';
import { ExportPanel } from './ExportPanel';
import { ImportDropzone } from './ImportDropzone';
import { SearchBox } from './SearchBox';
import { SettingsPanel } from './SettingsPanel';
import { StopList } from './StopList';
import { TripBar } from './TripBar';
import { TABS, nextTabIndex, type TabId } from './panelLogic';
import { countRender } from './renderLog';

export function EditorPanel() {
  countRender('EditorPanel');

  const [tab, setTab] = useState<TabId>('trip');
  const stopCount = useTripStore((s) => s.stops.length);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const base = useId();
  const tabId = (id: TabId) => `${base}-tab-${id}`;
  const panelId = (id: TabId) => `${base}-panel-${id}`;

  const onTabKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const current = TABS.findIndex((t) => t.id === tab);
    const next = nextTabIndex(current, e.key, TABS.length);
    if (next === null) return;
    e.preventDefault();
    setTab(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  return (
    <aside className="fv-panel" aria-label="Editor">
      <header className="fv-head">
        <h1>FlightVis</h1>
      </header>

      <div className="fv-tabs" role="tablist" aria-label="Editor sections" onKeyDown={onTabKey}>
        {TABS.map((t, i) => (
          <button
            key={t.id}
            ref={(el) => {
              tabRefs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={tabId(t.id)}
            className="fv-tab"
            aria-selected={tab === t.id}
            aria-controls={panelId(t.id)}
            tabIndex={tab === t.id ? 0 : -1}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'trip' && stopCount > 0 && (
              <span className="fv-tab-count" aria-label={`, ${stopCount} places`}>
                {stopCount}
              </span>
            )}
          </button>
        ))}
      </div>

      <div className="fv-tabpanels">
        <section
          className="fv-tabpanel fv-trip-panel"
          role="tabpanel"
          id={panelId('trip')}
          aria-labelledby={tabId('trip')}
          inert={tab !== 'trip'}
          data-active={tab === 'trip' || undefined}
        >
          <TripBar />
          <SearchBox onPick={addPlace} />
          <StopList />
          <ImportDropzone />
        </section>

        <section
          className="fv-tabpanel"
          role="tabpanel"
          id={panelId('style')}
          aria-labelledby={tabId('style')}
          inert={tab !== 'style'}
          data-active={tab === 'style' || undefined}
        >
          <SettingsPanel />
        </section>

        <section
          className="fv-tabpanel"
          role="tabpanel"
          id={panelId('export')}
          aria-labelledby={tabId('export')}
          inert={tab !== 'export'}
          data-active={tab === 'export' || undefined}
        >
          <ExportPanel />
        </section>
      </div>

      <footer className="fv-panel-foot">
        <ExportAction />
      </footer>
    </aside>
  );
}

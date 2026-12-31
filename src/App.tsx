/**
 * Layout only.
 *
 * Every piece of state this component used to hold now lives in a slice under
 * `src/store`, and every piece of behaviour lives in the component that owns the
 * surface it belongs to. What is left is the arrangement of the editor, which is
 * the one thing all three agents have to agree on.
 */

import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';

import { usePersistence } from './store/persist';
import { addPlace } from './store/trip';
import { Controls } from './ui/Controls';
import { ImportDropzone } from './ui/ImportDropzone';
import { MapStage } from './ui/MapStage';
import { SearchBox } from './ui/SearchBox';
import { SettingsPanel } from './ui/SettingsPanel';
import { StopList } from './ui/StopList';
import { TripBar } from './ui/TripBar';
import { countRender } from './ui/renderLog';

export default function App() {
  countRender('App');
  usePersistence();

  return (
    <div className="fv-app">
      <MapStage />

      <aside className="fv-panel" aria-label="Trip editor">
        <header className="fv-head">
          <h1>FlightVis</h1>
          <p>Plot where you went, then watch the year play back.</p>
        </header>

        <TripBar />

        <SearchBox onPick={addPlace} />

        <ImportDropzone />

        <div className="fv-panel-scroll">
          <StopList />
        </div>

        <SettingsPanel />
      </aside>

      <footer className="fv-bar">
        <Controls />
      </footer>
    </div>
  );
}

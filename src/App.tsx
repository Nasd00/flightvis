/**
 * Layout only.
 *
 * Every piece of state lives in a slice under `src/store`, and every piece of
 * behaviour lives in the component that owns the surface it belongs to. What
 * is left is the arrangement of the editor: the stage, the transport bar under
 * it, and the editor panel beside it (below both on narrow screens). DOM order
 * is the narrow reading order; the wide layout places the same three by grid
 * area.
 */

import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';

import { usePersistence } from './store/persist';
import { Controls } from './ui/Controls';
import { EditorPanel } from './ui/EditorPanel';
import { MapStage } from './ui/MapStage';
import { countRender } from './ui/renderLog';

export default function App() {
  countRender('App');
  usePersistence();

  return (
    <div className="fv-app">
      <MapStage />

      <div className="fv-bar">
        <Controls />
      </div>

      <EditorPanel />
    </div>
  );
}

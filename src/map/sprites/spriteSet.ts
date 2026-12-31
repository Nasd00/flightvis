/**
 * Reference-counted-by-sync registry of map images.
 *
 * `sync(specs)` makes the registered pill images exactly the set the current
 * stops need: new ones are rasterised and added, ones no longer wanted are
 * removed. Nothing leaks on stop deletion, rename, resize or dpr change,
 * because the id encodes all of those. It also re-adds any image the map has
 * forgotten (`setStyle` drops them), so a basemap switch needs no special case.
 */

import { pillId, renderPill, type PillImage, type PillSpec } from './pill';

export interface ImageSink {
  hasImage(id: string): boolean;
  addImage(id: string, image: PillImage, options?: { pixelRatio?: number }): void;
  removeImage(id: string): void;
}

export class SpriteSet {
  private owned = new Set<string>();
  private sink: ImageSink;
  private render: (spec: PillSpec) => PillImage;

  constructor(sink: ImageSink, render: (spec: PillSpec) => PillImage = renderPill) {
    this.sink = sink;
    this.render = render;
  }

  /** Images this set currently has registered. */
  get size(): number {
    return this.owned.size;
  }

  /** Returns the image id for each spec, in order. */
  sync(specs: PillSpec[]): string[] {
    const ids = specs.map(pillId);
    const wanted = new Set(ids);
    specs.forEach((spec, i) => {
      const id = ids[i];
      if (!this.sink.hasImage(id)) {
        const img = this.render(spec);
        this.sink.addImage(id, img, { pixelRatio: img.pixelRatio });
      }
      this.owned.add(id);
    });
    for (const id of [...this.owned]) {
      if (wanted.has(id)) continue;
      if (this.sink.hasImage(id)) this.sink.removeImage(id);
      this.owned.delete(id);
    }
    return ids;
  }

  clear(): void {
    this.sync([]);
  }
}

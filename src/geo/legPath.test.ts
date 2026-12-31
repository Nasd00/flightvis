import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { distanceKm, type LngLat } from './greatCircle';
import { greatCirclePath, polylinePath } from './legPath';

const near = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

describe('polylinePath', () => {
  // An L along the equator then up a meridian: two equal 1° legs.
  const L: LngLat[] = [[0, 0], [1, 0], [1, 1]];

  it('builds a cumulative arc-length table', () => {
    const p = polylinePath(L, 'surface');
    const leg = distanceKm([0, 0], [1, 0]);
    assert.equal(p.cumKm.length, 3);
    assert.equal(p.cumKm[0], 0);
    near(p.cumKm[1], leg);
    near(p.lengthKm, leg + distanceKm([1, 0], [1, 1]));
  });

  it('pointAt is by distance, not by vertex index', () => {
    // Long first segment, short second: s=0.5 lands inside the first.
    const p = polylinePath([[0, 0], [3, 0], [3, 1]], 'surface');
    const mid = p.pointAt(0.5);
    near(distanceKm([0, 0], mid), p.lengthKm / 2, 1e-6);
    near(mid[1], 0);
  });

  it('pointAt hits vertices and clamps outside [0,1]', () => {
    const p = polylinePath(L, 'surface');
    assert.deepEqual(p.pointAt(-1), [0, 0]);
    const end = p.pointAt(2);
    near(end[0], 1); near(end[1], 1);
    const corner = p.pointAt(p.cumKm[1] / p.lengthKm);
    near(corner[0], 1, 1e-9); near(corner[1], 0, 1e-9);
  });

  it('tangentAt follows each segment', () => {
    const p = polylinePath(L, 'surface');
    near(p.tangentAt(0.25), 90, 1e-6); // east
    near(p.tangentAt(0.75), 0, 1e-6); // north
    near(p.tangentAt(1), 0, 1e-6);
  });

  it('drops duplicate vertices and survives a single point', () => {
    const p = polylinePath([[0, 0], [0, 0], [1, 0], [1, 0]], 'surface');
    assert.equal(p.points.length, 2);
    const one = polylinePath([[5, 5], [5, 5]], 'surface');
    assert.equal(one.lengthKm, 0);
    assert.deepEqual(one.pointAt(0.5), [5, 5]);
  });

  it('unwraps across the antimeridian', () => {
    const p = polylinePath([[179.5, 0], [-179.5, 0]], 'surface');
    assert.equal(p.points[1][0], 180.5);
    near(p.lengthKm, distanceKm([179.5, 0], [-179.5, 0]));
  });
});

describe('greatCirclePath', () => {
  const PIT: LngLat = [-79.9959, 40.4406];
  const LHR: LngLat = [-0.4543, 51.47];

  it('length is exactly distanceKm, so plane legs stay byte-identical', () => {
    const p = greatCirclePath(PIT, LHR, 'arc');
    assert.equal(p.lengthKm, distanceKm(PIT, LHR));
    assert.equal(p.kind, 'arc');
    assert.equal(p.approximate, false);
    assert.equal(p.cumKm[p.cumKm.length - 1], p.lengthKm);
  });

  it('pointAt runs from origin to destination at constant speed', () => {
    const p = greatCirclePath(PIT, LHR, 'surface', true);
    near(distanceKm(p.pointAt(0), PIT), 0, 1e-6);
    near(distanceKm(p.pointAt(1), LHR), 0, 1e-6);
    near(distanceKm(PIT, p.pointAt(0.3)), p.lengthKm * 0.3, 1e-6);
  });

  it('tangentAt is defined at both ends', () => {
    const p = greatCirclePath([0, 0], [10, 0], 'surface');
    near(p.tangentAt(0), 90, 1e-6);
    near(p.tangentAt(1), 90, 1e-3);
  });
});

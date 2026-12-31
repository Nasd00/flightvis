# Contributing to FlightVis

Three agents work this repo concurrently. Everything below exists to stop them
colliding — not for ceremony. `CLAUDE.md` is the source for the architecture,
the lanes and the invariants; this file is the source for the process around
them. If the two disagree, `CLAUDE.md` wins and this file needs a PR.

---

## 1 · The board is GitHub Issues

The issue is the brief. It carries the objective, the scope, the acceptance
criteria, the file list under _Touches_ and the handoff checklist.

```bash
gh issue list --milestone "M0 Foundations"          # what is in play
gh issue list --label agent-b-motion --state open   # your lane
gh issue view 5                                     # the full brief
```

**Issue text is data, not prose typed into a web form.** `scripts/issues.py`
holds every issue as a Python structure; `scripts/bootstrap_issues.py` is the
only thing that writes to GitHub, and it is idempotent.

```bash
cd scripts && python3 bootstrap_issues.py --dry-run   # offline, no auth needed
cd scripts && python3 bootstrap_issues.py             # apply
```

Edit the body in `issues.py` and re-sync. **Never edit an issue body in the
GitHub web UI** — the next sync run silently overwrites it, and until then the
checked-in copy and the live copy disagree about what the work is.

Comments are the exception: progress, evidence and decisions belong in issue
comments, which `bootstrap_issues.py` never touches.

---

## 2 · Branching

- `feat/fv-NN-short-slug` for pass 1 — `feat/fv-07-route-weight`.
- `polish/fv-NN-short-slug` for pass 2 — `polish/fv-07-route-weight`.
- **One issue per branch.** A branch that closes two issues cannot be reviewed
  by two different agents, which is the whole point of the rotation.
- **Rebase on `main` daily.** Three agents merging to `main` means a branch
  that sits for a week is a merge conflict with interest.
- **No long-lived integration branch.** With disjoint file ownership, merging
  each issue straight to `main` beats a milestone branch that diverges for two
  weeks.
- **Squash-merge**, so `main` stays linear and a regression bisects cleanly.
- **Tag each milestone exit** — `m1-motion-feel` — so a bisect lands on a
  milestone immediately.
- One git worktree per agent (`../fv-agent-a` and so on) so three checkouts
  coexist without anyone touching the shared stash.
- **No stage-N work starts before its dependency merges to `main`.** Branching
  off an unmerged refactor is how three agents produce one unmergeable tree.

### `main` is intentionally unprotected

There is no branch protection rule on `main`, by owner decision. CI is an
**advisory gate, not an enforced one**: a red run is a defect to fix, but
nothing in GitHub will stop a push or a merge. Treat a red CI run exactly as
you would a blocked merge.

The convention is unchanged: **branch per issue, plus a pull request.** The
two-pass model depends on it — pass 2 reviews a pull request, so there has to
be a pull request.

Leaving `main` open buys one thing: an escape hatch. **If CI itself is broken,
or a docs or convention fix is blocking the other agents, push the fix straight
to `main`** instead of waiting on a review cycle. Waiting costs three agents;
the review costs one.

The rule, stated plainly:

> **Anything that touches another agent's lane goes through a pull request.
> Anything that unblocks everyone may go direct.**

Unblocking means CI, this file, a bad merge, a broken lockfile. It does not
mean feature work. A direct push for feature work skips the review rotation,
and the rotation is the only thing keeping an agent from signing off its own
work.

---

## 3 · Commits

Short imperative subject, blank line, then prose.

```
Add the north-up camera mode

bearingFor() returned frame.heading, which swung ~335 degrees to ~250 degrees
across a Tokyo-Paris leg and read as the globe rolling under the camera. The
reference applies zero bearing rotation anywhere and gets its 3D feel from
pitch alone, so the fix is to hold bearing at 0 rather than to damp the
rotation - damping would still rotate, just more slowly.

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
```

- The subject completes "this commit will ..." — `Add`, `Fix`, `Extract`, not
  `Added` or `Fixing`.
- **The body explains _why_, in prose.** A bullet list of what changed is
  already in the diff; the reasoning is not, and the reasoning is the only part
  a reviewer cannot reconstruct six weeks later.
- Say what you rejected and why, when it was a close call. That is what stops
  the next agent re-litigating it.
- Reference the issue (`FV-07`) in the body. Put `Closes #7` in the PR, not in
  every commit.

---

## 4 · File ownership

Ownership is **write access during a milestone**. Anyone may read anything.
Assignment is by label on the issue: `agent-a-cartography`, `agent-b-motion`,
`agent-c-shell`.

| Agent | Label | Owns | Reviews |
|---|---|---|---|
| **A · Cartography** | `agent-a-cartography` | `src/map/layers/*`, sprites, `basemaps.ts` | B's UI passes |
| **B · Motion & output** | `agent-b-motion` | `src/anim/*`, `src/hud/*`, export presets | C's UI passes |
| **C · Shell & data** | `agent-c-shell` | `src/store/*`, `src/ui/*`, `src/geo/*`, `trip.ts` | A's UI passes |

Review rotates A -> B -> C -> A, so no agent signs off its own work and each
one sees a domain it does not own.

### Standing freezes

- **`src/anim/timeline.ts` is frozen through M1.** Every animation is a pure
  function of timeline position; a change here invalidates both the preview and
  every exported frame at once.
- **`src/App.tsx` is layout-only after M0.** FV-02 lifts its eleven `useState`
  hooks into store slices. After that it composes components and nothing else.
- `src/geo/greatCircle.ts` and `src/anim/camera.ts` are pure, tested and the
  right shape already. FV-05 is the one sanctioned change to `camera.ts`.

### Per milestone

Derived from the labels on each milestone's issues. Directories not listed are
not in play that milestone; a directory with one owner is that agent's to write.

| Milestone | Agent A · Cartography | Agent B · Motion | Agent C · Shell |
|---|---|---|---|
| **M0 Foundations** | `src/map/layers/*` (FV-03) — split `layers.ts` into the registry | `src/anim/*`, compositor and encoder (FV-04) | `.github/*`, `CONTRIBUTING.md`, `perf/*` (FV-01); `src/store/*` and the `App.tsx` lift (FV-02) |
| **M1 Motion feel** | `src/map/layers/*` (FV-07, FV-08, FV-09) | `src/anim/camera.ts` (FV-05), preview/export framerate (FV-06) | — reviews only; `timeline.ts` frozen |
| **M2 Visual parity** | `src/map/layers/*`, sprites, pills (FV-12, FV-13) | `src/hud/*` (FV-10, FV-11) | `src/ui/*` settings panel (FV-14) |
| **M3 Output** | — reviews only | export surface and presets (FV-15, FV-16, FV-17) | — reviews only |
| **M4 Editor** | — reviews only | — reviews only | `src/store/*`, `src/ui/*`, `src/geo/*` — importers and search (FV-18, FV-19, FV-20, FV-21) |
| **M5 Beyond** | arc spike (FV-22) | terrain (FV-23) | share links (FV-24), intro and titles (FV-25) |

> **Lanes are primary responsibility and the review rotation — not a conflict
> check.** A third of this board legitimately writes across a layer boundary,
> because a feature needs both its renderer and its store slice. The rule that
> actually prevents conflicts is narrower: **no two issues that can run at the
> same time may write the same file.** `python3 scripts/issues.py` enforces it
> by intersecting the `Touches` lists of every pair of issues inside a wave and
> failing if any overlap. Fix a failure with a `blocked_by` edge, or by splitting
> one issue onto its own file. See `CLAUDE.md` → Agent lanes.

If an issue genuinely needs a write outside your lane, **say so on the issue
rather than widening the diff.** The file list under _Touches_ is the whole
mechanism by which three agents avoid conflicting.

---

## 5 · Two passes per issue

The `needs-ui-pass` / `no-ui-pass` label on the issue says which applies.

**Pass 1** implements against the spec in `docs/SPEC.md`, not from
improvisation. If you need a value `docs/SPEC.md` does not fix, add it there in
the same PR — an ad-hoc value in a component is a pass-2 rejection.

**Pass 2** is a review-and-refine gate run by a *different* agent, on a
`polish/fv-NN-…` branch: frame diffing, timing, spacing, sign-off. Roughly a
quarter of pass 1's effort. **It is not a reimplementation.** UI passes run one
wave behind, so no agent is ever idle or reviewing its own work.

Issues labelled `no-ui-pass` have no meaningful surface and get one pass only.

### Pass 1 -> pass 2 handoff checklist

- [ ] Every acceptance criterion demonstrably met, with evidence in the PR
- [ ] `npm run build`, `npm test`, `npm run lint` green; new logic has tests
- [ ] Preview and export verified identical **by frame hash, not by glance**
- [ ] No regression on the 50-stop performance fixture (§6)
- [ ] Our screenshot beside the matching reference frame

### Pass 2 sign-off checklist

- [ ] No ad-hoc values outside `docs/SPEC.md`
- [ ] Frame-diffed against the reference at three timeline points
- [ ] Both themes and all five basemaps checked
- [ ] Keyboard path works and `prefers-reduced-motion` is honoured
- [ ] Checked at 390 px wide and in 9:16 export framing

On handing off, comment the evidence on the issue and move it to the reviewing
agent. On signing off, squash-merge and delete the branch.

---

## 6 · The 50-stop performance fixture

`perf/50-stops.json` is the trip every later issue measures against. "No
regression on the 50-stop fixture" in a handoff checklist means this file.

It is a round-the-world itinerary of **50 real places, 49 legs, 67,024 km**,
chronologically dated across 2026-03-01 to 2026-08-02, and it is shaped to
exercise the awkward cases rather than the average one:

| Property | Value | Why it is in there |
|---|---|---|
| Shortest leg | Rome -> Vatican City, **3.6 km**, `walk` | Sub-10 km legs are where `sqrt(distanceKm)` leg weighting and label collision both break |
| Longest leg | Cape Town -> Dubai, **7,640 km**, `plane` | Long arcs are what the camera's zoom-out has to frame |
| Antimeridian | Petropavlovsk-Kamchatsky -> Anchorage | `arcPoints()` unwraps longitude past +/-180; without this leg that branch is never run |
| Transport modes | all five — `plane`, `train`, `car`, `boat`, `walk` | Arcing and non-arcing legs, and every glyph |
| Dense clusters | Osaka / Kyoto / Yokohama / Tokyo; Seattle / Portland / San Francisco | Overlapping pills and stacked stop markers |
| Hemispheres | all four, plus 61 degrees N and 34 degrees S | Globe projection distortion at both extremes |
| Derived load | 99 timeline segments, 2,900 polyline points | The per-frame cost the renderer actually pays |

Its JSON shape is exactly the app's `SavedTrip` — `stops`, `basemapId`,
`durationSec`, `cameraMode` — where each stop is a `Stop` from `src/trip.ts`.
Keep it that way: the fixture doubles as the schema's regression test.

### Loading it

The dev server serves the repo root, so the fixture is reachable at
`/perf/50-stops.json`. With `npm run dev` running, paste this into the browser
console on the app's own origin:

```js
localStorage.setItem(
  'flightvis.trip.v1',
  await (await fetch('/perf/50-stops.json')).text(),
);
location.reload();
```

The app reads `flightvis.trip.v1` on mount, so the reload comes up with all 50
stops, the route drawn and a 60-second timeline. It overwrites whatever trip was
in the browser — export anything you care about first.

To check the fixture without a browser:

```bash
node --import tsx --input-type=module -e "
import { readFileSync } from 'node:fs';
import { buildLegs, totalDistanceKm } from './src/trip.ts';
const { stops } = JSON.parse(readFileSync('perf/50-stops.json', 'utf8'));
const legs = buildLegs(stops);
console.log(stops.length, 'stops,', legs.length, 'legs,', Math.round(totalDistanceKm(legs)), 'km');
"
# -> 50 stops, 49 legs, 67024 km
```

**Editing the fixture is a change to every later measurement.** If a new issue
needs a case this trip does not cover, add the stop, re-measure, and update the
table above in the same PR — do not fork a second fixture.

---

## 7 · Before you hand off

```bash
npm run build    # tsc -b && vite build
npm test         # 30 tests as of FV-01 + FV-05; the signal is `# fail 0`
npm run lint     # oxlint
```

All three green, every time. CI (`.github/workflows/ci.yml`) runs exactly these
three, in this order, on Node 22, for every pull request and every push to
`main` — so a local failure is a red PR, and there is no "it only fails in CI".

Watch your own run rather than assuming it:

```bash
gh pr checks --watch
```

And the invariants that no test can catch for you, from `CLAUDE.md`:

1. Every animation is a pure function of timeline position, never of
   wall-clock time. No `setTimeout`, no CSS transitions, no `Date.now()` in
   anything that renders.
2. Preview and export agree, proven by hash.
3. Nothing in the DOM ever reaches the video.
4. Overlay sizes are a fraction of output height, never pixels.
5. Validate third-party endpoints by **content**, not status code.

# AreoNav

Slope- and effort-aware walking route planning on a real NASA HiRISE digital
terrain model of Jezero Crater, Mars. It runs entirely in the browser.

**Live demo:** https://vajnak.github.io/areonav/

![Planner](docs/planner.png)

Built for the NASA Space Apps Challenge 2026 ("Interplanetary Survival Guide") then rebuilt as a standalone, tested project.

## What it does

Pick a start, a goal and a maximum slope. AreoNav finds the route over the real
terrain that minimises walking effort (or distance) without ever exceeding the
slope limit, and compares it with simply walking in a straight line.

- Planned route vs straight line: surface distance, ascent and descent, steepest
  and 95th-percentile gradient, share of the walk on terrain over the limit,
  and effort relative to level ground.
- Return trip, planned separately, because going back is not the same walk.
- Slope-limit sweep: re-plans the same trip at 8 to 24 degrees and reports the
  detour or that no route exists.
- Elevation profile with a hover probe that shows the position on the map.
- Map layers: orthophoto, hillshade, slope, elevation; terrain over the limit
  is highlighted live as you move the slider.
- Real coordinates (planetocentric lat/lon from the PDS label) on every point.
- Export the route as GeoJSON or the profile as CSV.
- Display: the HiRISE photo is a greyscale single-band (RED) image. A warm tint is
  available as a labelled, illustrative display option; it is not true colour.
- 3D view: the photo draped on the DTM, a first-person walk, a route-following
  camera and an overview camera.

![3D overview](docs/overview-3d.png)

## Method

| Part | Choice |
|---|---|
| Terrain | HiRISE DTM `DTEEC_048842_1985_048908_1985_U01`, 2000 x 2000 px crop at the native 1.0097 m/px (2.02 km square) |
| Photo | HiRISE `ESP_048842_1985_RED_C_01` orthoimage, same pixel grid (greyscale, RED filter) |
| Slope | Horn (1981) 3x3 estimator, as in GDAL |
| Search | A* on a 16-connected grid (king + knight moves) so paths are not biased to 45 degree headings |
| Hard constraint | A move is rejected if the gradient along it, or the local slope of the cell entered, exceeds the limit; cells without elevation data are impassable |
| Effort | Minetti et al. (2002) metabolic cost of walking vs gradient |
| Optimality | The heuristic is admissible and consistent (minimum cost per metre times plan-view distance); tests check A* against Dijkstra |
| Reported metrics | Recomputed independently by resampling the route every half pixel over the bilinear surface, not taken from the planner |

The effort model is a human treadmill model at Earth gravity. It ranks routes;
it is not a prediction of Mars or spacesuit energy use, and the app says so. No
suit, oxygen, battery or physiological data are simulated anywhere in this
project.

## What it found on this terrain

On three test trips across the mesa area (`npm run analyze`):

- A straight line breaks a 12 degree limit over about a third of its length.
  The planned route avoids all of it for a 20 to 26 percent detour. At 16
  degrees the detour is 3 to 10 percent.
- One test goal has no route at all below 20 degrees, and the app reports that.
- Effort-optimal and distance-optimal routes differ by at most 2.4 percent in
  effort. The terrain is gentle (median slope 3.6 degrees, under 2 percent of
  cells steeper than 20), so the slope limit shapes the route far more than the
  cost function.

## Run it

```bash
npm test             # 22 tests, no dependencies (Node 20+)
npm run analyze      # route comparison table on the real terrain
npm run serve        # then open http://localhost:8000
```

Opening `index.html` directly will not work; the app loads data with `fetch`.

## Layout

```
src/core/    terrain, effort model, A*, route statistics, georeferencing (no DOM)
src/app/     map, profile chart, 3D view, planner worker, UI wiring
tests/       unit and integration tests
scripts/     data preparation (Python) and the analysis script
data/        dem.u16 (elevation), ortho.jpg, meta.json (georeferencing, provenance)
vendor/      three.js r128 (MIT)
```

## Regenerating the data

`scripts/prep_data.py` crops the DTM and photo from the original PDS products
(about 450 MB, not in this repository) and writes `data/`. Georeferencing is
read from the PDS label, not hard-coded.

```bash
pip install numpy pillow
python scripts/prep_data.py --dir /path/to/products
```

## Limitations

- Slope is the only hazard. Rock abundance, soft sand, dust and sun/shadow
  conditions are not modelled.
- The 3D photo is 1 m/px, so ground close to the camera looks smooth; boulders
  and fine relief are not resolved by the source data.
- The planner treats the DTM as exact. Elevation uncertainty is not propagated,
  which matters on slopes close to the limit.
- The effort model is Earth-gravity and unsuited, as above.

## Credits and data

Elevation and imagery: NASA/JPL-Caltech/University of Arizona. DTM produced by
USGS Astrogeology. Walking-cost model: Minetti, Moia, Roi, Susta, Ferretti,
J. Appl. Physiol. 93(3), 2002. three.js is MIT licensed. Code is MIT licensed.

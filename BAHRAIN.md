# Slop Bahrain: plan and status

How this repository is being turned into an explorable 1:1 Bahrain. The plan is based on reading the generators and the
runtime of Slop New York, and on measuring the real Bahrain data (Overture Maps release 2026-12-16.0).

**Status:** Phase 1 is done on this branch: central Manama can be driven, walked, cycled and flown. What it turned out to
be, and where it differs from the plan, is in [section 4](#phase-1-drivable-central-manama-done). Phases 2 to 5 have not
been started, so the facades, the trees and the vehicles are still New York's.

![Proposed zones](docs/bahrain-zones.png)

## 1. How New York is made

There are no textures, models or map tiles to swap. Everything is real geometry data plus code that draws it.

```
Open data ──> tools/ (offline) ──> js/*-geodata.js ──> js/ builders (at load) ──> WebGPU scene
```

**Map data (offline).** `tools/geo-base.mjs` projects longitude and latitude onto a flat plane in metres (x east, z south,
y up). Three kinds of output follow:

| Output | What it holds | City-specific? |
|---|---|---|
| `building-geodata` | 37,353 footprints, each with a height and construction decade | No, the format is generic |
| `tree-geodata` | 70,680 tree positions | No |
| `nyc-geodata.js` | Streets, blocks, parks, piers, shorelines, landmarks, road graph | Yes |

Blocks are the clever part. `geo-blocks.mjs` paints every road at its real width onto a 1 m grid of the island. Whatever
land is left over becomes the raised sidewalks.

**Visuals (at load).**

- Buildings are the footprints extruded to their height. `tsl-materials.js` paints windows, lit rooms and shopfronts
  procedurally in the shader. The facade style is chosen by construction year.
- Roof details, awnings and fire escapes exist only within 560 m of the player and stream as you move.
- Roads, sidewalks, water and trees are procedural too. Cars, buses and people are generated geometry.
- Traffic and pedestrians follow a road graph derived from the streets.
- The four times of day place the sun by real elevation and bearing. Reflections, ambient occlusion, bloom and upscaling
  are added in `main.js`.

About 30% of the runtime code is New York itself (`city-config`, `city-grid`, `boroughs`, `landmarks`, `street-details`,
`nyc-map`, subway). The rest is engine and can stay.

## 2. What the Bahrain data looks like

| | Land km² | Buildings | Road links | Blocks |
|---|---|---|---|---|
| Manhattan (today) | 42.8 | 37,353 | 3,030 plus the grid | 2,691 |
| Zone 1: Central Manama | 10.9 | 5,631 | 3,822 | 1,097 |
| Zone 2: All Manama | 49.4 | 30,940 | 13,907 | 3,716 |
| Zone 3: Manama and Muharraq | 113.4 | 58,576 | 26,731 | 7,032 |
| Whole country | | 193,415 | 81,409 | |

Zone 2 is close to what the engine already handles in buildings, with a larger road graph. The whole country has about five
times the buildings that load today, so it cannot all be full detail at once.

**Good news**

- Roads and buildings line up: only 0.3% of footprints in Zone 2 touch a road centreline.
- 99% of named road segments have an English name as well as the Arabic one.
- One-way directions, 419 traffic signals, 1,452 crossings and 216 piers are mapped in Zone 3.
- Bahrain drives on the right, like the engine.
- **The existing road builder already works on Manama.** I ran `road-network.js` unmodified on the street graph of Zone 2
  (stretched west to the fort). It built in 1.1 s and 85% of the edges formed one connected network. The non-grid streets
  of the shipped New York build connect at 78%. This run had no curbs or obstacles in it, so expect some lanes to drop.

**Problems to solve**

| Problem | Measured | Answer |
|---|---|---|
| Heights are mostly missing | Known for 2.3% of Zone 2 buildings | See below |
| OpenStreetMap alone is half empty | 15,658 of 30,940 Zone 2 buildings | Use Overture, which adds Microsoft footprints. `tools/build-osm.mjs` on its own would leave half the city out |
| Road widths are missing | 1 segment of 26,731 has one | Start from the road class, then narrow to the measured gap between buildings. Class widths alone would run 22% of footprints into the road |
| No street grid | Best bearing holds 18% of street length | Use true north and send every street through the road graph |
| No construction years | None in the source | Choose facades by building type, height and district |
| Few mapped trees | 2,738 in Zone 3 | Add palms along main roads, and greenery where the canopy raster shows it |

**Heights are the biggest risk to realism.** The towers are fine: 101 buildings of 100 m or more are tagged in Zone 2, so
the skyline will be right. The villas and mid-rises are not tagged. I tested satellite elevation (Copernicus 30 m) as a
substitute and it failed: towers above 100 m read about 5 m. The plan is therefore to estimate from building type,
footprint size and district, with a small overrides file for anything you know is wrong. About 98% of heights in Zone 2
will be estimates.

**Update:** heights now come from [GlobalBuildingAtlas](https://github.com/zhu-xlab/GlobalBuildingAtlas) (TU Munich),
corrected by a model trained on the 1,760 heights and floor counts on record. Tested on recorded buildings it had not
seen, the estimate is within 30% for 67% of them, with a typical error of 2.5 m. The atlas on its own manages 42% and
4.4 m. Towers without a record remain the weak spot: above 60 m the estimate is typically 23 m too low.
[`docs/heights-to-check.csv`](docs/heights-to-check.csv) lists the 124 tallest estimates with a map link each, and
`tools/data/bahrain/height-overrides.csv` takes corrections. The atlas lists its heights as CC BY-NC 4.0, so this map is
for non-commercial use as long as it relies on them.

The atlas also has outlines that Overture leaves out, mostly in the old town, whose blocks would stand half empty without
them. They were compared with Sentinel-2 images of autumn 2026. Shades over parked cars and shapes on roads are left out.

## 3. Decisions

| Decision | Choice | Why |
|---|---|---|
| Origin | Bab Al Bahrain (26.2340, 50.5756) | Historic centre, near the first zone |
| Bearing | 0, true north | No dominant grid |
| Data source | Overture Maps | Most complete, and downloadable from this environment |
| Full-detail area | Grows zone by zone | Keeps load time and frame rate under control |
| Rest of the country | Low detail from the start | Same trick as the boroughs today, so the helicopter always sees all of Bahrain |
| Repository | Replace New York on a branch | `main` keeps the original. Supporting both cities at once would mean abstracting code we are about to delete |

## 4. Phases

### Phase 1: Drivable Central Manama (done)

Spawn at Bab Al Bahrain and drive, walk, cycle and fly through real streets with real footprints.

| In the detailed area | |
|---|---|
| Size | 4.9 × 3.7 km, from Reef Island to the Corniche |
| Buildings | 6,650 |
| Road graph | 5,850 links, 231 km open to cars |
| Signals | 109 mapped junctions, which make 55 signalled ones after merging |
| Rest of the country | 174,761 buildings at low detail |

How it is made:

1. `tools/fetch-bahrain.py` downloads the open data, estimates the heights and saves a trimmed snapshot (16 MB) in
   `tools/data/bahrain/`. It only has to run again to update the data.
2. `tools/build-bahrain.py` turns the snapshot into `js/bahrain-geodata.js` (land, blocks, road graph, landmarks) and the
   packed buildings, trees and country. It takes half a minute. Kerbs are exact outlines, not a 1 m grid.
3. `js/city-config.js` answers what is ground, block or water anywhere, from outlines and a distance grid. There is no
   list of shores any more.
4. The road network, signals, paint and walks are built from the road graph when the page loads.

**Checked by simulation**, with traffic, people, street furniture and signal poles in place:

- A simulated driver in full traffic arrived in all nine drives, five to the Diplomatic Area (3.3 km the way traffic may
  go, 4 to 5 minutes) and four to the Corniche (4.7 km). It never touched a wall or left the ground, but it does need
  to reverse or steer round a car now and then, in three drives over the kerb, as a person would. A driver who only ever waits gets
  stuck nose to nose with another car in about half the drives, because traffic cannot reverse.
- About 1,420 attempts at full speed to get into the sea all failed.
- Traffic keeps moving at six busy places, in three runs of five minutes each with nothing taken away: one car out
  of all of them waited over 100 s. In the game, cars out of sight are also taken away after 75 s at a standstill.
- Still slow: the end of the motorway at (-203, -273), where the single lane after it fills up and a car can wait two
  minutes, and the roundabout at (2015, 667).
- Traffic uses 90% of the road length open to cars, and all ten places in the teleport menu can be reached by car.

**Decided along the way:**

- The western edge moved 400 m out, to 50.5560° E, because the only road to Reef Island leaves just outside it.
- The ground is flat, so 40 flyovers cross other roads at grade, with a junction where they meet. Three of those are
  crossings of three roads that two signal phases cannot part: (-18, -297), (1709, -1061) and (1436, -1383).
- The generators of New York, its data and `js/nyc-geodata.js` are still in the repository, for reference and for their
  test. The game loads none of it.

**Left for later:** cars, buses and plates are New York's; only about two thirds of the mapped crossings are usable, since
walls stand too close to the others; the water does not reflect the city at night; nine bridge lamps stand within 12 cm of
a parapet.

### Phase 2: Make it look like Bahrain

- **Facades:** cream and white rendered villas, plain mid-rise apartments, old Manama shopfronts, and the existing glass
  for towers.
- **Roofs:** flat with parapets, water tanks, satellite dishes and AC units in place of cedar water towers and fire escapes.
- **Trees:** a date palm species, which `trees.js` does not have.
- **Light:** sun positions for 26° N, dustier haze, and dry roads (New York's are wet at night).
- **Water:** shallow turquoise near the shore in place of river grey. The night reflections need rebuilding because they
  are hard-wired to Manhattan's shores.
- **Street life:** thobes and abayas among the clothing, local taxi, bus and plate designs, bilingual street signs.

### Phase 3: Landmarks

Modelled by hand on their real footprints, in this order: Bahrain World Trade Center with its turbines, Bahrain Financial
Harbour, Bab Al Bahrain, Four Seasons, United Tower, National Museum, National Theatre, Al Fateh Grand Mosque, Bahrain
Fort. Add a reusable mosque with minaret for the mapped mosques (152 buildings are tagged as mosques nationwide).

### Phase 4: All of Manama, then Muharraq

Extend to Zone 2, stretched about 1 km west to take in Bahrain Fort, then Zone 3 with the airport and old Muharraq. Raised
flyovers belong here (78 segments in Zone 3 are bridges), because the engine's ground is flat. Zone 3 is roughly 1.5 times
Manhattan's buildings, so this is where performance needs measuring.

### Phase 5: The whole country

Bahrain International Circuit, Tree of Life, Riffa and the King Fahd Causeway as separate full-detail pockets. This needs
data loaded in tiles around the player, and terrain, since the centre of the island is not flat.

## 5. Checking the work

- **Tests:** `node --test tests/*.test.* tests/tools/*.test.*`. All 323 pass.
- **In the cloud session:** the game logic runs headless, the page loads to the end, and single pictures can be rendered
  off screen on the software GPU, at a few minutes each. That GPU gives up on the page itself, with the original New York
  as well. Frame rate, handling and sound have to be judged in a real browser with WebGPU.

## 6. Credits to carry

Map data © OpenStreetMap contributors and Microsoft building footprints, both under the ODbL, via Overture Maps. Building
heights from GlobalBuildingAtlas, TU Munich, CC BY-NC 4.0. If the canopy raster is used, credit Meta and WRI after
confirming its licence. The MIT licence of this project stays.

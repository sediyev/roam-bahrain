# Porting plan: Slop Bahrain

A plan for turning this repository into an explorable 1:1 Bahrain. It is based on reading the generators and the runtime,
and on pulling the real Bahrain data and measuring it (Overture Maps release 2026-12-16.0). Nothing in the game has been
changed yet.

![Proposed zones](docs/bahrain-zones.png)

## 1. How New York is made today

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

## 3. Decisions

| Decision | Choice | Why |
|---|---|---|
| Origin | Bab Al Bahrain (26.2338, 50.5753) | Historic centre, near the first zone |
| Bearing | 0, true north | No dominant grid |
| Data source | Overture Maps | Most complete, and downloadable from this environment |
| Full-detail area | Grows zone by zone | Keeps load time and frame rate under control |
| Rest of the country | Low detail from the start | Same trick as the boroughs today, so the helicopter always sees all of Bahrain |
| Repository | Replace New York on a branch | `main` keeps the original. Supporting both cities at once would mean abstracting code we are about to delete |

## 4. Phases

### Phase 1: Drivable Central Manama

The goal is to spawn at Bab Al Bahrain and drive, walk, cycle and fly through real streets with real footprints.

1. `tools/fetch-overture.py`: download the Bahrain area and save trimmed inputs in `tools/data/`.
2. `tools/build-bahrain.mjs`: write buildings, trees and a new `js/bahrain-geodata.js` (coastlines, blocks, road graph,
   parks, landmarks). It reuses the packing code in `build-osm.mjs` and the raster method in `geo-blocks.mjs`.
3. `city-config.js`: rewrite for Bahrain. The key change is the shoreline. Today it assumes one west shore and one east
   shore for every z, which cannot describe islands, bays and reclaimed land. A land test and a distance-to-shore grid
   replace it in `road-network.js`, `controllers.js`, `tsl-materials.js` and the map.
4. `city-grid.js`: keep water, ground and blocks. Remove Times Square, Central Park, the piers and the highways. Add plain
   parks, sand lots and the corniche.
5. `road-network.js`: handle roundabouts and dual carriageways. Nearly all main roads are mapped as two one-way lines, and
   the builder merges junctions closer than 14 m, which can swallow a small roundabout.
6. Signals and crossings: place them at mapped junctions of any angle. Today they assume four square arms.
7. Swap the map, HUD names, teleports, spawn point and title. Show km/h and metres.
8. Remove `landmarks.js`, `boroughs.js`, the subway and the steam stacks. Update the tests.

**Done when:** the tests pass, you can drive from Bab Al Bahrain to the Diplomatic Area without leaving the road, traffic
circulates, and nobody can drive into the sea.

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

- **Tests:** 246 of 247 pass today. The failure predates this plan: the geodata test copies the project without
  `js/polygon.js`, which `city-config.js` now imports. Phase 1 fixes it.
- **In the cloud session:** the game logic, HUD and minimap run headless, but the 3D view rendered black on the software
  GPU. The look has to be checked in a real browser with WebGPU, by you or on a deployed preview.

## 6. Credits to carry

Map data © OpenStreetMap contributors and Microsoft building footprints, both under the ODbL, via Overture Maps. If the
canopy raster is used, credit Meta and WRI after confirming its licence. The MIT licence of this project stays.

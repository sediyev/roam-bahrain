# Roam Bahrain: plan and status

How this repository is being turned into an explorable 1:1 Bahrain. The plan is based on reading the generators and the
runtime of Slop New York, and on measuring the real Bahrain data (Overture Maps release 2026-12-16.0).

**Status:** All five phases are done. Nineteen areas are there in full detail: all of Manama, Muharraq and its islands, and
Riffa, the circuit at Sakhir, the Tree of Life and the King Fahd Causeway as places of their own. The rest of the country is
around them in low detail. What each phase turned out to be is in [section 4](#4-phases), what is weak in
[section 6](#6-known-limits).

![The areas in full detail: yellow the first two, blue the later ones](docs/bahrain-areas.png)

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
[`docs/heights-to-check.csv`](docs/heights-to-check.csv) lists the 309 tallest estimates with a map link each, and
`tools/data/bahrain/height-overrides.csv` takes corrections. Six are there already, measured in photographs whose camera
positions could be worked out: the NBB tower for one is 118 m, not 101. The atlas lists its heights as CC BY-NC 4.0, so this map is
for non-commercial use as long as it relies on them.

The atlas also has outlines that Overture leaves out, mostly in the old town, whose blocks would stand half empty without
them. They were compared with Sentinel-2 images of autumn 2026. Shades over parked cars and shapes on roads are left out.

## 3. Decisions

| Decision | Choice | Why |
|---|---|---|
| Origin | Bab Al Bahrain (26.2340, 50.5756) | Historic centre, near the first zone |
| Bearing | 0, true north | No dominant grid |
| Data source | Overture Maps | Most complete, and downloadable from this environment |
| Full-detail area | Nineteen areas, one loaded at a time | Keeps memory, load time and frame rate under control |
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
2. `tools/build-bahrain.py` turns the snapshot into one set of files per area in `js/areas/` (land, blocks, road graph,
   landmarks, buildings, trees), an index of all areas and the country. It takes two to three minutes for everything, some
   seconds with `--only AREA`. Kerbs are exact outlines, not a 1 m grid. `tools/build-bahrain-shops.py` runs after it.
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
- The ground was flat at first, and flyovers crossed other roads at grade. They have their height now, see phase 4.
- The generators of New York, its data and `js/nyc-geodata.js` are still in the repository, for reference and for their
  test. The game loads none of it.

**Left for later:** only about two thirds of the mapped crossings are usable, since walls stand too close to the others.

### Phase 2: Make it look like Bahrain (done)

| Part | What it is now | Where |
|---|---|---|
| Looks | A style and a wall colour for every building, from its class, size, height and neighbourhood | `tools/bahrain_looks.py`, `js/building-styles.js` |
| Walls | 27 rendered and 8 glass designs in two materials | `js/facade-materials.js` |
| Roofs | Parapets, water tanks, dishes, AC units, balconies, clotheslines; dome and minaret for the 11 mosques | `js/roof-*.js`, `js/mosque-details.js` |
| Shops | 425 real shops by name on 8,431 fronts, bilingual trade signs on the others | `js/shop-signs.js`, `js/shop-geodata.js` |
| Streets | About 2,080 bilingual signs whose arrows follow the road network, painted kerbs, Gulf signals and lamps | `js/street-signs.js`, `js/kerb-paint.js` |
| Trees | Date palm, Washingtonia, ficus, conocarpus, ghaf | `js/trees.js` |
| Light and ground | Sun for 26° N in April, dusty haze, dry asphalt, interlocking pavements, sand | `js/lighting.js`, `js/ground-maps.js` |
| Sea | Turquoise by its distance to the shore, the skyline's lights on it at night | `js/tsl-materials.js` |
| Traffic | Taxis, police, buses, plates, pickups and staff minibuses | `js/cars.js`, `js/bus.js`, `js/vehicle-graphics.js` |
| People | Thobes, abayas, shirts, shalwar kameez, overalls, by neighbourhood | `js/pedestrians.js`, `js/pedestrian-system.js` |

**What it rests on.** Hardly any facade in Bahrain is mapped, so a building's look is typical for its kind and
neighbourhood, not a copy of the real one. 25 photographs from Wikimedia Commons served as reference and are not part of
the project. Shop names come from Overture's places: only shops, restaurants, banks and the like, with a confidence of 0.6
or more, and nothing that could be a private person. Google Maps was not used: its terms do not allow taking its content
into another map. No photograph or reliable source was found for the buses' livery, the traffic signals' exact type and
the shares of clothes and trees, which are judgement.

**To correct a building's look**, add a row to `tools/data/bahrain/building-looks.csv` and run `tools/build-bahrain.py`,
then `tools/build-bahrain-shops.py`.

**Left out:** garden walls round the villas (only 115 of 1,985 have the room on the map), tarpaulins across the lanes of
the souq, overhead gantries for the direction signs.

### Phase 3: Landmarks (done)

Modelled by hand, each with detail near by, a simple form far off, colliders and lights at night. `js/landmark-modules.js`
lists them by area; their code is fetched with the area.

| Landmark | Module | Rests on |
|---|---|---|
| World Trade Center, Bab Al Bahrain, Financial Harbour | `js/landmarks.js` | Photographs; the rotors turn, the arch is open |
| Four Seasons, United Tower | `js/landmarks-bay.js` | The architects' 201.5 m for the hotel (the map says 269.7), the published twist of 180°, a photograph |
| National Museum, National Theatre | `js/landmarks-lagoon.js` | A photograph of each, matched from the same viewpoint; the sides facing the city are judgement |
| Al Fateh Grand Mosque | `js/landmarks-fateh.js` | One photograph; sides, back and court partly judgement |
| Bahrain Fort | `js/landmarks-fort.js`, `js/fort-map.js` | A site plan and photographs; one can walk over the bridge, through the gate and on the walls |
| Riffa Fort, Arad Fort, Shaikh Isa bin Ali House | `js/landmarks-riffa.js`, `js/landmarks-muharraq.js` | Riffa a photograph; the others only their mapped outlines |

### Marassi (done, the first area after the centre)

Marassi Al Bahrain at Diyar Al Muharraq, 10 km northeast of Bab Al Bahrain, is a second rectangle of full detail, 1.7 × 2.2
km (`ZONES` in `tools/bahrain_common.py` and `js/city-config.js`). It was made before the areas
round it and is joined to them by road now.

- **From the map:** 307 buildings, streets, shore, beaches, breakwaters, crossings, trees.
- **Modelled by hand** (`js/marassi*.js`): Marassi Galleria, the two beach hotels, Marassi Residences, Shores, Vista, Bay and
  Boulevard, the promenade, and the beach, on which walkers get down to the water line.
- **Sources:** the fretwork panels come from a photograph, the timber and gilt screens and the pergolas from a drawing of the
  developer, 11 floors for Residences, Shores and Bay from listings. The height of the mall in metres, the hotels' eight
  floors, Vista's eleven and the furniture are judgement. Which hotel is the Address and which the Vida is not known.
- **Doubtful:** satellite images of October 2026 show the northern lagoon closed by a bank, the map has it open.

### Phones (done; how fast it runs on real ones is still to be measured)

- **Controls** (`js/touch-controls.js`, `js/phone-ui.js`): steering under the left thumb, gas, brake and horn under the right;
  sticks for walking and flying; everything else in a menu sheet. The map has pinch, inertia and "Go here".
- **Picture** (`js/quality.js`): the resolution of the scene and the amount of detail follow the measured frame time. Auto,
  Fast or Sharp in the menu, or `?quality=fast` in the address.
- **The start** (`js/thrift.js`) is the hardest moment for a phone, because its driver translates every shader then. Phones get
  shorter shaders (dark car windows, no goods in the shops) and a few at a time. A phone that gives up all the same starts
  again by itself, up to twice: first without smoothed edges and small things on the roofs, then without shadows. What it took
  is remembered for two weeks.
- **Trouble** (`js/recovery.js`): a message with a restart and the technical details to copy when the graphics stop, advice
  where WebGPU is missing (iPhones need iOS 26).
- **Numbers from a device:** add `?debug` to the address; a tap copies them.

### Phase 4: All of Manama and Muharraq (done)

**Areas on demand.** All of it at once would not fit into any phone. So only the area the player is in is held in full
detail (`js/world.js` builds, shows and drops it; `js/travel.js` decides when), everywhere else is the low-detail country.
A computer builds the next area while the player drives towards it, and the border goes by unnoticed; a phone does it behind
a curtain of 2 to 6 seconds. Shaders are kept, so nothing is compiled twice.

**The areas.** Why each border runs where it does is noted in `ZONES` in `tools/bahrain_common.py`. Buildings, trees and
kilobytes of the largest: Jidhafs 7,884 / 2,797 / 820 kB. 438 roads cross from one area into another.

**Flyovers** (`tools/bahrain_levels.py`, `js/flyovers.js`) have height: 65 places where a road passes over another one, with
decks 7.5 m high, ramps of 5.5%, piers and parapets. `js/ground.js` answers how high the ground is from the height one comes
from. Five crossings stay at grade, because the map leaves no length for a ramp.

**Land as it is today:** the shores were compared with Sentinel-2 images of October and November 2026. Four fills were added
by hand (`tools/data/bahrain/land-changes.csv`), lakes and lagoons are cut out.

### Phase 5: The whole country (done)

Riffa with its fort, the circuit, the Tree of Life and the causeway up to the border island are areas of their own, reached by
teleport or helicopter. What stands there by hand:

- **Bahrain International Circuit** (`js/landmarks-circuit.js`): the Grand Prix course of 5.4 km and 15 corners, drivable, with
  kerbs, run-offs, pits, the main grandstand and the Sakhir Tower. `js/lap-timer.js` times the laps.
- **Tree of Life** (`js/landmarks-tree.js`), **King Fahd Causeway** with the border island and its towers
  (`js/landmarks-causeway.js`), **Bahrain International Airport** (`js/landmarks-airport.js`) with terminal, tower and runway.
- **Terrain** (`tools/build-terrain.py`, `js/relief.js`, `js/terrain.js`): heights every 40 m from the Copernicus elevation
  model. They lift what is drawn, in the vertex shaders, while streets, traffic and colliders go on in flat sums. Manama,
  Muharraq and the coast stay at 0, the ridge of Riffa, Jebel Ad Dukhan and the slopes of Sakhir rise. The low-detail desert
  has its colours from Sentinel-2.
- Where such a place brings its own ground, `tools/data/bahrain/sites.geojson` keeps streets, trees and houses off it.

## 5. Checking the work

- **Tests:** `node --test tests/*.test.* tests/tools/*.test.*`. All 1,342 pass.
- **The game itself:** `tests/browser/play.cjs` starts it in a real browser with the very version of three.js that
  `index.html` names, travels and fails at the first error. Nothing else notices when a shader cannot be made.
- **Files that do not arrive:** a watch in `index.html` loads the page again by itself, twice at most, and then gives a message
  instead of waiting forever. That also answers Vercel's protection against attacks, which now and then wants to check a
  browser first and until then refuses files. `tests/browser/outage.cjs` tries it.
- **On GitHub:** `.github/workflows/tests.yml` runs both for every pull request and every change to `main`, the game as a
  computer and as an iPhone. A fork has to allow workflows once, under Actions.
- **From players:** when the game stops, `js/crash-report.js` sends a short note to `api/report.mjs`, which writes it into
  the runtime errors of the Vercel project. The same trouble is counted as one; Vercel shows the last seven days. A note holds
  the error with its places in the code, the stage, the kind of device, its graphics chip, the picture level, the area of the
  map and the browser, and nothing about the player. The game lives on GitHub Pages, which has no functions, so from there
  the notes go to the Vercel project (`slop-bahrain.vercel.app`, the same game). Copies on other GitHub Pages send none.
- **In the cloud session:** the game logic runs headless, the page loads to the end, and single pictures can be rendered
  off screen on the software GPU, at a few minutes each. That GPU gives up on the page itself, with the original New York
  as well; with a stand-in for the GPU the whole page runs, on emulated phones too. Frame rate, handling and sound have to
  be judged in a real browser with WebGPU.

## 6. Known limits

- **Heights:** about 1% are on record. Weakest in Amwaj and Hidd, whose towers are judged by the length of their shadows or
  guessed. [`docs/heights-to-check.csv`](docs/heights-to-check.csv) lists the tallest estimates.
- **Traffic and people** exist in the present area only: cars turn back at its border.
- **Narrow lanes:** 42 km of Old Muharraq's are too narrow for traffic; one can walk there.
- **Frame rate:** 119 frames a second on a Mac with an Apple chip (10 cores, 120 Hz screen, Chrome 158), after half an hour and
  a dozen areas. On real phones it has not been measured. `?debug` shows the numbers.
- **Tunnels and underpasses** are at street level.
- **Hills** are smoothed and up to 7.5 m too low: the Jebel is 116 m high here, 134 in reality. In Riffa 28 houses stand on
  slopes steep enough to see that they lean with the ground.

## 7. Credits to carry

Map data © OpenStreetMap contributors, Microsoft building footprints and TomTom (291 of 113,197 road segments), all under
the ODbL, via Overture Maps. Building heights are estimates based on GlobalBuildingAtlas, TU Munich, CC BY-NC 4.0, but for
the 1,760 on record. Shop names from Overture's places (CDLA-Permissive-2.0,
Apache-2.0 and CC0-1.0 records). The shores of the new areas and the colour of
the land: contains modified Copernicus Sentinel data 2026. Hills: Copernicus WorldDEM-30, whose full notice stands in the
README. The course of the race track is from
[bacinger/f1-circuits](https://github.com/bacinger/f1-circuits) (MIT). The MIT licence of this project stays.

# How Roam Bahrain works

A reference for anyone who wants to understand the map, correct it or build on it: where the data comes from, how it becomes
a city, what is measured and what is estimated. How to run the game is in the [README](README.md); how to do the same for
another city is in [PORTING.md](PORTING.md).

**Contents:** [Overview](#overview) · [From open data to the game](#from-open-data-to-the-game) ·
[The map in the game](#the-map-in-the-game) · [Looks](#looks) · [Landmarks](#landmarks) ·
[Phones and picture quality](#phones-and-picture-quality) · [Changing the map](#changing-the-map) ·
[Accuracy and limits](#accuracy-and-limits) · [Tests and crash reports](#tests-and-crash-reports)

## Overview

| | |
|---|---|
| Scale | 1:1, one unit is one metre |
| In full detail | 19 areas with 69,408 buildings and 45,063 trees, one of them loaded at a time |
| In low detail | the rest of the country, for 186,098 buildings in all |
| Ways to get around | on foot, by car, by bicycle, by helicopter, or to one of 51 places from the menu |

![The nineteen areas in full detail](docs/bahrain-areas.png)

The areas in the north touch, and one drives from one into the next. Riffa, the race track, the Tree of Life and the King
Fahd Causeway lie on their own and are reached by the menu or by helicopter.

**Coordinates.** Everything lies on a plane in metres: x points east, z south, y up. The origin is Bab Al Bahrain (26.2340° N,
50.5756° E), and north is true north. `tools/bahrain_common.py` holds the projection and the list of areas (`ZONES`), with the
reason for every border.

## From open data to the game

```
open data ──> tools/ (offline) ──> js/areas/, js/*-geodata.* ──> js/ builds the city when the page loads
```

| What | Source |
|---|---|
| Streets, coast, land use, building outlines | Overture Maps, release 2026-12-16.0: OpenStreetMap, Microsoft and TomTom |
| Building heights, and outlines missing above | GlobalBuildingAtlas, TU Munich |
| Shop names | Overture places: shops, restaurants, banks and the like, nothing that could be a private person |
| Hills | Copernicus elevation model GLO-30 |
| Colour of the land, recent landfill | Sentinel-2 satellite images of autumn 2026 |
| Course of the race track | [f1-circuits](https://github.com/bacinger/f1-circuits) |

Google Maps is not a source: its terms don't allow taking its content into another map. All licences and credits are in the
[README](README.md#license-and-data).

Four tools turn this into the files the game loads. Each one describes its method and its needs in its first lines.

| Tool | What it does | When to run it |
|---|---|---|
| `tools/fetch-bahrain.py` | Downloads the data, estimates the heights and keeps a snapshot in `tools/data/bahrain/` | To update the open data |
| `tools/build-bahrain.py` | Builds streets, kerbs, coast, flyovers, buildings and trees of each area, and the low-detail country | After any change to the snapshot or the corrections. `--only AREA` takes seconds, everything two to three minutes |
| `tools/build-bahrain-shops.py` | Puts the shop names on the shop fronts | After `build-bahrain.py` |
| `tools/build-terrain.py` | Builds the hills and the colour of the land | When areas or their streets move |

What the data leaves out is worked out like this:

- **Street widths** are not mapped in Bahrain. A street gets the width of its class, or less where buildings stand closer.
  The land left between the streets becomes the raised blocks with their kerbs.
- **Heights** are on record for about 1% of the buildings. The others are estimated by a model trained on the recorded ones,
  from the atlas, the outline, the kind of building and its neighbours.
- **Flyovers** (`tools/bahrain_levels.py`): the map says which road passes over which, not how high. Decks are 7.5 m up, with
  ramps of 5.5%.

## The map in the game

- **Areas on demand** (`js/world.js`, `js/travel.js`). Only the area the player is in is there in full detail, everything else
  is the low-detail country (`js/country.js`). A computer builds the next area while the player drives towards it. A phone
  never holds two, and shows a loading screen for a few seconds in between.
- **Ground** (`js/city-config.js`, `js/ground.js`): what is street, block or water at any place, and how high it is, on two
  levels where a road passes over another one.
- **Traffic** (`js/road-network.js`, `js/traffic.js`): the lanes, signals, crossings and walks follow from the street map
  when the area is built.
- **Hills** (`js/relief.js`, `js/terrain.js`) lift only what is drawn. Streets, traffic and collisions work on a flat plane,
  which keeps them simple. Manama, Muharraq and the coast are flat; Riffa, Sakhir and Jebel Ad Dukhan rise.

## Looks

Hardly any facade in Bahrain is mapped. A building looks typical for its kind, size and neighbourhood, and is not a copy of
the real one. Photographs from Wikimedia Commons served as reference and are not part of the project.

| Part | What there is | Where |
|---|---|---|
| Buildings | Ten styles from villa to glass tower, each with its colours; domes and minarets on the 74 mapped mosques | `tools/bahrain_looks.py`, `js/building-styles.js`, `js/facade-materials.js`, `js/mosque-details.js` |
| Roofs | Parapets, water tanks, dishes, air conditioners, balconies | `js/roof-*.js` |
| Shops | Real names where the map has them, invented Arabic and English trade signs elsewhere | `js/shop-signs.js`, `js/storefront-*.js` |
| Streets | Bilingual signs that point the right way, painted kerbs, signals, lamps | `js/street-signs.js`, `js/kerb-paint.js` |
| Trees | Date palm, Washingtonia, ficus, conocarpus, ghaf | `js/trees.js` |
| Light and sea | The sun as it stands at 26° N in April, dust in the air, turquoise shallows | `js/lighting.js`, `js/tsl-materials.js` |
| Vehicles and people | Taxis, buses, police, pickups; thobes, abayas, shalwar kameez and shirts, by neighbourhood | `js/cars.js`, `js/bus.js`, `js/pedestrians.js` |

The livery of the buses, the type of the signals and the shares of clothes and trees are judgement: no reliable source was
found for them.

## Landmarks

These are modelled by hand on their mapped outlines. `js/landmark-modules.js` lists them by area, and their code is loaded with
the area. On computers `js/photo-surface.js` adds the grain of real plaster and coral stone (`textures/`); phones do without.

| Landmark | Module | What the model rests on |
|---|---|---|
| World Trade Center, Bab Al Bahrain, Financial Harbour | `js/landmarks.js` | Photographs; the sides none of them shows are judgement |
| Four Seasons, United Tower | `js/landmarks-bay.js` | The published height of 201.5 m and twist of 180°; measured in two aerial photographs and one along the canal. The hotel's garden front and the foot of the United Tower are judgement |
| Arcapita with its mosque, Al Baraka Tower | `js/landmarks-arcapita.js` | Measured in one aerial photograph of 2023; the sides facing away from it, the cores and all doors are judgement |
| National Museum, National Theatre | `js/landmarks-lagoon.js` | Measured in two photographs across the water; the museum's entrance and court by eye from photographs taken there, the court's place and the theatre's city side are judgement |
| Al Fateh Grand Mosque | `js/landmarks-fateh.js`, `js/fateh-material.js` | Measured in three photographs on its mapped outline; the flanks, the sides of the gateways and the court are judgement, and the panels of lettering only a pattern |
| Bahrain Fort | `js/landmarks-fort.js`, `js/fort-map.js`, `js/fort-material.js` | A site plan; heights, broken tops and stone from photographs of the southern and eastern sides; the northern side is judgement |
| Riffa Fort | `js/landmarks-riffa.js` | One photograph; the courts are judgement |
| Arad Fort, Shaikh Isa bin Ali House | `js/landmarks-muharraq.js` | No photograph; heights, gate and fronts are judgement |
| Marassi: mall, hotels, apartment blocks, promenade, beach | `js/marassi*.js` | A photograph, a drawing by the developer and listings; some heights are judgement |
| Bahrain International Circuit, Sakhir Tower | `js/landmarks-circuit.js` | The real course of 5.4 km, a photograph each of tower and grandstand. `js/lap-timer.js` times the laps and shows them on the track only |
| Tree of Life | `js/landmarks-tree.js` | The published height of 9.75 m; its shape is judgement |
| King Fahd Causeway, border island | `js/landmarks-causeway.js` | Published lengths and heights, a photograph of the towers |
| Bahrain International Airport | `js/landmarks-airport.js` | One photograph of the terminal; the heights are judgement |

## Phones and picture quality

- **Quality** (`js/quality.js`): resolution and detail follow the measured frame time. The menu offers Auto, Fast and Sharp.
- **Loading** (`js/thrift.js`): phones and tablets get simpler shaders, one at a time, and no shadows. With shadows an iPhone 17
  gave up twice; without them it runs at 60 frames a second. They start with little detail and get more while the game runs
  well. A phone that gives up all the same starts again by itself, twice at most. `?thrift=1` in the address tries it with
  shadows.
- **Problems** (`js/recovery.js`): if the graphics stop or WebGPU is missing, the game says so and offers a way on.
- **Measuring:** add `?debug` to the address to see frame rate, memory and the chosen level. A tap copies them.

## Changing the map

| To correct | Edit | Then run |
|---|---|---|
| The height of a building | `tools/data/bahrain/height-overrides.csv` | `build-bahrain.py`, `build-bahrain-shops.py` |
| The style or colour of a building | `tools/data/bahrain/building-looks.csv` | `build-bahrain.py`, `build-bahrain-shops.py` |
| Land that has been filled in | `tools/data/bahrain/land-changes.csv` | `build-bahrain.py`, `build-bahrain-shops.py` |
| The ground a hand-made place brings along | `tools/data/bahrain/sites.geojson` | `build-bahrain.py`, `build-bahrain-shops.py` |
| Streets, names or outlines | [OpenStreetMap](https://www.openstreetmap.org) itself | `fetch-bahrain.py` with a later release, then all |
| The areas in full detail | `ZONES` in `tools/bahrain_common.py` | All but `fetch-bahrain.py`, without `--only` |

[`docs/heights-to-check.csv`](docs/heights-to-check.csv) lists the 309 tallest buildings whose height is an estimate, with a map
link for each. They are the best place to start.

## Accuracy and limits

- **Heights:** tested on recorded buildings the model had not seen, two thirds of the estimates are within 30%, and the typical
  error is 2.5 m. Tall towers without a record are the weak spot: above 60 m the estimate is typically 23 m too low. Least
  certain are the towers of Amwaj and Hidd.
- **Hills** are smoothed: Jebel Ad Dukhan is 116 m high here and 134 m in reality. In Riffa 28 houses stand on slopes steep
  enough to see that they lean with the ground.
- **Flyovers:** five crossings are at street level because there is no room for a ramp. So are all tunnels and underpasses.
- **Traffic and people** are only in the area the player is in, and cars turn back at its border. Many lanes of Old Muharraq
  are too narrow for traffic; one can walk there.
- **Marassi:** satellite images of October 2026 show the northern lagoon closed by a bank. The map has it open.
- **Speed:** 119 frames a second on a Mac with an Apple chip and a 120 Hz screen, 60 on an iPhone 17, just under 30 on an
  Android phone with an older chip (Adreno 6xx).
- **Use:** the heights of GlobalBuildingAtlas are listed as CC BY-NC 4.0, so this build of the map is for non-commercial use.
  `fetch-bahrain.py --no-atlas` does without them, less accurately.

## Tests and crash reports

- `node --test tests/*.test.* tests/tools/*.test.*` checks the logic and the data of every area.
- `node tests/browser/play.cjs` starts the real game in a browser and travels. It is the only test that notices a shader that
  cannot be made. `node tests/browser/outage.cjs` tries what happens when files don't arrive: the page loads again by itself,
  twice at most, and then says so.
- GitHub runs all of them for every pull request and every change to `main` (`.github/workflows/tests.yml`).
- When the game stops for a player, `js/crash-report.js` sends a short technical note: the error, the browser, the graphics chip
  and the area of the map, and nothing about the player. `api/report.mjs`, a Vercel function, writes it into the runtime errors
  of the Vercel project, which shows the last seven days. The game itself lives on GitHub Pages, which has no functions.
  Copies of the game on other GitHub Pages send nothing.

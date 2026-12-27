# Roam Bahrain

**[Play it in your browser](https://sediyev.github.io/roam-bahrain/)**

Bahrain at 1:1, built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore it on foot, by car, by bicycle, or by helicopter. All of Manama, Muharraq and its islands, Riffa, the race track at Sakhir, the Tree of Life and the King Fahd Causeway are there in full detail: streets, kerbs, coastline and about 70,000 buildings from open map data, with the landmarks modelled by hand. The rest of the country is around them in low detail, so from the air you can see all of it.

This is a port of [Slop New York](https://github.com/mrdoob/slop-newyork) ([play the original](https://mrdoob.github.io/slop-newyork/)). [BAHRAIN.md](BAHRAIN.md) explains how the map is made, how to correct it, and what in it is estimated.

## Run it

There is no build step. Serve the folder and open it in a browser with WebGPU (a recent Chrome, Edge or Safari; on an iPhone or iPad Safari with iOS 26 or newer):

```sh
python3 -m http.server 8000
```

Tests: `node --test tests/*.test.* tests/tools/*.test.*`, and the game in a browser: `node tests/browser/play.cjs` (see its first lines). GitHub runs both for every change.

## Make it your own

Fork it, remix it, improve it, break it. Make games, animations, films, experiments, or something completely different. Use it as a starting point and take it wherever you want. Have fun!

Bringing it to your own city? [PORTING.md](PORTING.md) maps out what's reusable and what reads replaceable data.

Explore other cities and community remixes in [Slop Cities](https://github.com/zz85/slop-cities).

## Correcting a building height

Most building heights in Bahrain are estimates. To correct one, add a row to [`tools/data/bahrain/height-overrides.csv`](tools/data/bahrain/height-overrides.csv) and run `python3 tools/build-bahrain.py`. [`docs/heights-to-check.csv`](docs/heights-to-check.csv) lists the tallest estimates, with a map link for each.

## License and data

The project code is available under the [MIT License](LICENSE). The map data has its own licenses:

- Streets, coastline, land use and buildings: © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), Microsoft ML Buildings and, for a few roads, TomTom, all under the [ODbL](https://opendatacommons.org/licenses/odbl/), via [Overture Maps](https://overturemaps.org/).
- Building heights, and the outlines of buildings the map above lacks (about one in seven in the detailed area): estimated with the help of [GlobalBuildingAtlas](https://github.com/zhu-xlab/GlobalBuildingAtlas) (Technical University of Munich), whose heights are listed as **CC BY-NC 4.0**: this build of the map is for non-commercial use. Without those heights, `tools/fetch-bahrain.py` can estimate them from the other data alone, less accurately.
- Hills: produced using Copernicus WorldDEM-30 © DLR e.V. 2010-2014 and © Airbus Defence and Space GmbH 2014-2018 provided under COPERNICUS by the European Union and ESA; all rights reserved. The organisations in charge of the Copernicus programme by law or by delegation do not incur any liability for any use of the Copernicus WorldDEM-30.
- The colour of the land, and the shores of the areas round the centre, which were checked against satellite images: contains modified Copernicus Sentinel data 2026.
- The course of the race track: [f1-circuits](https://github.com/bacinger/f1-circuits) (MIT), checked against the published length.
- Shop names: places of the [Overture Maps Foundation](https://overturemaps.org/), from Meta, Microsoft and others (CDLA-Permissive-2.0), Foursquare (Apache-2.0) and AllThePlaces (CC0-1.0), chosen and shortened. Signs on the other shops are made up.
- The grain of the landmarks' walls (`textures/`): photographs of plaster and coral stone from [Poly Haven](https://polyhaven.com/) (CC0), reworked. Other photographs served as reference only.

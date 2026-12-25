# Slop Bahrain

Central Manama and Marassi at 1:1, built with [three.js](https://threejs.org/), WebGPURenderer, and TSL. Explore it on foot, by car, by bicycle, or by helicopter. The streets, kerbs, coastline and 6,957 buildings come from open map data, and the rest of Bahrain is there in low detail, so from the air you can see the whole country.

This is a port of [Slop New York](https://github.com/mrdoob/slop-newyork) ([play the original](https://mrdoob.github.io/slop-newyork/)). [BAHRAIN.md](BAHRAIN.md) describes the port: what is done, what comes next, and how the map is made.

## Run it

There is no build step. Serve the folder and open it in a browser with WebGPU (a recent Chrome, Edge or Safari; on an iPhone or iPad Safari with iOS 26 or newer):

```sh
python3 -m http.server 8000
```

Tests: `node --test tests/*.test.cjs tests/*.test.mjs`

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
- Shop names: places of the [Overture Maps Foundation](https://overturemaps.org/), from Meta, Microsoft and others (CDLA-Permissive-2.0), Foursquare (Apache-2.0) and AllThePlaces (CC0-1.0), chosen and shortened. Signs on the other shops are made up.

# Muharraq 1912

A walk through the pearling town of Muharraq, Bahrain, on an early summer morning of 1912, the peak of the natural pearl trade.
It is a separate work beside [Roam Bahrain](../README.md): everything it needs is in this folder, nothing outside it is changed or
loaded, and it can be moved to a repository of its own as it is.

**State: step 1 of 5, the look test.** One lane from the souq by the Siyadi shops to the shore, with people, goods and the fleet.

## Run

No build step. Serve this folder and open it in a browser with WebGPU (Chrome, Edge or Safari 26):

```bash
python3 -m http.server 8000 --directory pearling
```

Then open http://localhost:8000. `?hour=noon` and `?hour=dusk` change the time of day (dawn otherwise).
Phones and tablets do without shadow maps, which an iPhone 17 did not survive in Roam Bahrain; the shade of the houses is worked out once
instead (`js/engine/shade.js`). `?light` shows a computer the same.

Every push to this branch also makes a Vercel preview of the whole repository; the walk is under `/pearling/` there.

## What is known and what is not

| | |
| --- | --- |
| Shore of the town and of Bu Mahir | Documented: Admiralty Chart 3380, surveyed 1901 and 1902 (public domain), traced to 25 to 30 m |
| Shops of the Siyadi family, storehouses on the shore | Documented to have stood there (UNESCO nomination file 1364); drawn freely |
| Course of the lane | Inferred from today's lanes, which largely follow the old ones |
| Plots of the other houses | Inferred from today's outlines; big modern blocks are cut up |
| House fronts, goods, people, boats at their places | Imagined, after Lorimer's Gazetteer (1908 and 1915), Harrison's *The Arab at Home* (1924) and photographs |
| Manama across the harbour, the north of the island | Rough background only |

No real person is shown.

## Files

- `js/main.js` starts the walk, `js/stage.js` holds renderer, sky and camera, `js/walk.js` the walking
- `js/shore-1902.js`, `js/plots.js`: the data; `js/land.js`, `js/ground.js`, `js/sea.js`: land and water
- `js/lane.js`, `js/houses.js`: the lane and the town; `js/souq.js`: where goods, people and boats are
- `js/props.js`, `js/people.js`, `js/boats.js`: how they are made
- `js/engine/`: shapes, the shared material, sky, picture and people, taken over from Roam Bahrain and changed
- `tests/look.cjs` takes pictures without a screen; `tests/studio.html?show=boats` shows one part by itself

## Licences

Code: [MIT](LICENSE). House plots (`js/plots.js`): © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and
Microsoft ML Buildings, [ODbL](https://opendatacommons.org/licenses/odbl/). Chart: Qatar Digital Library, IOR/X/3828/3380, public domain.

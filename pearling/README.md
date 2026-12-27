# Muharraq 1912

One pearling season in Muharraq, Bahrain, in 1912, at the height of the natural pearl trade, told in about ten minutes and six
chapters. One signs on with a captain, rides and wades to the boat, sails out with the fleet, dives, opens the shells, and learns
at the end what is left of the money.
It is a separate work beside [Roam Bahrain](../README.md): everything it needs is in this folder, nothing outside it is changed or
loaded, and it can be moved to a repository of its own as it is.

**State: steps 1 to 4 of 5.** The whole season can be played. Sound and history cards are still to come (step 5).

| Chapter | `?chapter=` | What one does |
| --- | --- | --- |
| The day the fleet sails | `souq` | Ride a donkey through the souq to the captain's mat, borrow for the family, ride south along the shore |
| Low water | `crossing` | Cross the wet sand to Bu Mahir while the tide is out |
| Under sail | `sail` | Hoist the sail and steer the sambuk out with the fleet |
| Eight fathoms | `bank` | Dive on one breath with a stone on the foot, gather shells, be hauled up |
| Opening the shells | `shells` | Open them with a crooked knife the next morning, under the captain's eyes |
| What the sea was worth | `sale` | Wait outside while the pearls are sold, then see the account |

## Run

No build step. Serve this folder and open it in a browser with WebGPU (Chrome, Edge or Safari 26):

```bash
python3 -m http.server 8000 --directory pearling
```

Then open http://localhost:8000. `?chapter=bank` starts at that chapter, `?hour=noon` changes the time of day (dawn, morning, noon or dusk).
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
| Dividing the money: a fifth to the boat, then the food, then shares of 3, 2 and 1 | Documented (Lorimer 1915; Harrison 1924) |
| Rice for the divers written down at half as much again; divers not present at the sale; the debt that ties a man to his captain | Documented (Harrison 1924) |
| Every sum, the price of a pearl, and how often one finds one | Made up, so that a season ends about as Harrison says seasons did (`js/reckoning.js`) |
| Bargaining by touch under a cloth | The custom of pearl dealers in the Gulf; the scene is imagined |
| House fronts, goods, people, boats at their places | Imagined, after Lorimer's Gazetteer (1908 and 1915), Harrison's *The Arab at Home* (1924) and photographs |
| Manama across the harbour, the north of the island | Rough background only |

No real person is shown.

## Files

- `js/main.js` starts it, `js/stage.js` holds renderer, sky and camera, `js/journey.js` the chapters and what they share
- `js/chapters/`: one file for each chapter, `create(tale)` returning `{ group, enter(), begin(), update(dt, elapsed), leave() }`
- `js/input.js` (keys, mouse, thumbs), `js/walk.js` (walking and riding), `js/hud.js` (the text over the picture)
- `js/shore-1902.js`, `js/plots.js`: the data; `js/land.js`, `js/ground.js`, `js/sea.js`: land and water
- `js/lane.js`, `js/houses.js`: the lane and the town; `js/souq.js`: where goods, people and boats are
- `js/props.js`, `js/people.js`, `js/mounts.js`, `js/boats.js`, `js/shells.js`, `js/hands.js`: how things, people, animals and boats are made
- `js/vessel.js` is the boat one sails and dives from, `js/flats.js` the sand at low water, `js/bank.js` the pearl bank
- `js/reckoning.js`: the money. `node tests/reckoning.mjs` checks it over many seasons
- `js/engine/`: shapes, the shared material, sky, picture and people, taken over from Roam Bahrain and changed

## Tests

- `node tests/season.cjs [first] [last]` plays the chapters by itself, without drawing, and fails if one does not come to its end
- `node tests/touch.cjs` begins as on a phone, with real touches: cover, first page, both thumbs, the menu
- `node tests/walk.cjs` walks into walls and into the sea
- `node tests/look.cjs <folder> walker --chapter bank` takes pictures without a screen; `tests/studio.html?show=boats` shows one part by itself

## Licences

Code: [MIT](LICENSE). House plots (`js/plots.js`): © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and
Microsoft ML Buildings, [ODbL](https://opendatacommons.org/licenses/odbl/). Chart: Qatar Digital Library, IOR/X/3828/3380, public domain.

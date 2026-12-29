# Muharraq 1912

One pearling season in Muharraq, Bahrain, in 1912, at the height of the natural pearl trade, told in about twenty-five minutes and ten
chapters. One signs on with a captain, rides and wades to the boat, sails out with the fleet, dives, opens the shells and fetches sweet water from a spring in the sea bed; then one keeps house as the diver's wife in July, and waits on
the beach when the boats come home; then one learns what is left of the money, and goes home with it; and at the end one is the clerk of the merchant and follows the
best pearl to Paris.
It is a separate work beside [Roam Bahrain](../README.md): everything it needs is in this folder, nothing outside it is changed or
loaded, and it can be moved to a repository of its own as it is.

**State: ten chapters.** The whole season can be played, with sound and with 34
history cards.

| Chapter | `?chapter=` | What one does |
| --- | --- | --- |
| The day the fleet sails | `souq` | Ride a donkey through the souq to the captain's mat, borrow for the family, ride south along the shore |
| Low water | `crossing` | Cross the wet sand to Bu Mahir while the tide is out |
| Under sail | `sail` | Take the wheel and steer the sambuk out with the fleet |
| Eight fathoms | `bank` | Dive on one breath with a stone on the foot, gather shells, be hauled up |
| Opening the shells | `shells` | Open them with a crooked knife the next morning, under the captain's eyes |
| Sweet water under the sea | `spring` | Give away the last water, dive to a spring in the sea bed, fill a skin over it, meet two sea cows, and drink |
| The town of the women | `women` | As the diver's wife in July: count the rice, fetch sweet water at low tide with the others, bake bread, decide what of it to sell, and hold out the arms for the first steps of the little one |
| The day the fleet comes home | `home` | As the diver's wife: go down to the beach, light a palm branch, hold it to the sea, look for him among the men who wade ashore |
| What the sea was worth | `sale` | Wait outside while the pearls are sold, see the account, walk home and sit down to eat |
| The buyer from Paris | `buyer` | As the merchant's clerk: sort the pearls in brass sieves, weigh the best one, hold it into the light, bargain under a cloth with a buyer from Paris, and see what it costs there |

## Run

No build step. Serve this folder and open it in a browser with WebGPU (Chrome, Edge or Safari 26):

```bash
python3 -m http.server 8000 --directory pearling
```

Then open http://localhost:8000. `?chapter=bank` starts at that chapter, `?hour=noon` changes the time of day (dawn, morning, noon, evening or dusk).
On phones and tablets the shade of the houses is worked out once (`js/engine/shade.js`), and one small shadow map takes people, animals and
boats close by (`js/engine/near-shadow.js`). With larger ones an iPhone 17 gave up in Roam Bahrain: where the graphics stop, or the
browser closes the page, it starts again by itself in the same chapter and does without the map from then on, and after a second time also
without smoothed edges (`js/revive.js`, `tests/revive.cjs`); `?flat` leaves the map out by hand. Phones by Apple begin without both, as an iPhone lost its
graphics with them; the menu offers the finer picture. Safari does not always say when the graphics have stopped, so the page looks for itself whether a picture reaches the screen (`Pulse` in
`js/check.js`, `tests/pulse.cjs`), and behind the cover phones get their first pictures in small portions. How much of the sky a lane sees, and how much sun is thrown
back into its shade, is worked out once for all devices (`js/engine/daylight.js`). `?light` shows a computer the same. Computers get three shadow maps (`js/engine/cascades.js`), light thrown
back into the shade, dust in the sun and a lens (`js/engine/fine.js`). Where a device cannot keep up, a computer first leaves these out one
after the other, then the picture gets less sharp by steps, and a phone that has time to spare gets it sharper (`Pace` in `js/stage.js`);
the menu shows the pictures a second and the sharpness. `?fine` keeps everything on, `?plain` leaves `fine.js` out.

On a phone everything is on a button with a picture (`js/pad.js`), and nobody has to read how it is done. The large button at the right
does what is at hand (get on, sign on, dive, take, open), and when nothing is, it goes on by itself to the next place (Walk, Ride, Stop). A smaller one above
it gets on or off the donkey or goes up from the sea bed. The stick at the left moves, and also turns the view, so that one thumb is
enough; at the wheel two arrows take its place, and the one that beats is the way to turn. The whole season can be played with these buttons alone.

Keys: W A S D or arrows to move, drag to look, Shift to hurry, E for the large button, Q for the smaller one, V for one's own eyes, H for a
history card, M for the sound.

The crossing is about 500 m and takes a good minute at a gallop, with something new at least every 20 seconds. It was 590 m, which took 150 seconds
at a trot and several minutes for somebody who pushed gently.

While something loads there is a bar with a percentage and a word on what is being made (`js/loading.js`). It goes by the files that have arrived and the
steps that are done; between two of them it moves on by what the step is expected to take. A chapter calls `await tale.step('What comes now')`
before each longer piece of work, so that the page can be drawn in between.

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
| Brass sieves one in the other, called head, belly and tail; weights of agate; the value by the square of the weight | Documented (Lorimer 1908). The four bowls of the common set are three here |
| Buyers from Paris in Bahrain | Documented (Harrison 1924), also the visit of Jacques Cartier in the spring of 1912 (News of Bahrain, The National). The buyer one meets, his broker, the merchant and the clerk are invented |
| The merchant's upper room with its coloured fanlights | Imagined after old houses of Muharraq; it is no particular house |
| What the pearl fetches from hand to hand, up to the price in the window in Paris | Made up (`reckoning()` in `js/chapters/buyer.js`). That a captain got at most half of the market price is documented (Harrison 1924). The rates between the currencies are the official parities of those years: 15 rupees to the pound, and about 25 francs to the pound |
| The way of the pearl through Bombay, Aden, Suez and Marseille in about four weeks | Inferred from the mail lines of the time; the coasts are drawn by hand |
| The shop window in Paris, the people before it, the daughter on the beach in winter | Imagined; no real shop is meant |
| Every sum, the price of a pearl, and how often one finds one | Made up, so that a season ends about as Harrison says seasons did (`js/reckoning.js`) |
| Bargaining by touch under a cloth | The custom of pearl dealers in the Gulf; the scene is imagined |
| The end of the season, al quffal, normally about the middle of September, sooner when the fast falls into the hot months | Documented (Lorimer 1915). In 1912 the fast began in the middle of August; on which day the fleet came home that year is not known |
| Women and children on the beach when the first sails were reported, and singing | Told by several sources of today (Pearling Path, News of Bahrain); not found in a book of the time |
| The song *tawb tawb ya bahar* sung by the women when the boats came home, and palm branches with it | Shown by the Bahrain Authority for Culture and Antiquities at its [Heritage Festival of 2016](https://culture.gov.bh/en/events/AnnualFestivalsandEvents/HeritageFestival/HeritageFestival2016/TheFourthInstallation/); known to us from summaries only, the page itself could not be read |
| Lighting the tips of the branches and holding them into the sea | Told from memory, most clearly in Kuwait ([Al-Jarida](https://www.aljarida.com/articles/1511428732293963000)), for Bahrain perhaps in *The Many Faces of Jamila* (Middle East Critique, 2026, [doi](https://doi.org/10.1080/19436149.2026.2664948)); known to us from summaries only. **To be checked with somebody who knows before this is shown officially.** In which order, how often and by whom is imagined. The cat that was dipped into the sea is told of Kuwait and left out |
| What the women did in the four months: bread, fish, water, the money | Told later (News of Bahrain and others), not described by Lorimer. That they went to springs on the flats in a row, the six stones, what they sold and for how much, and everybody one meets in July are imagined |
| Rice lent to the families in May, written down at half as much again; round bread as thin as blotting paper | Documented (Harrison 1924). That it was baked in the yard on an iron plate is a guess from how ragag is made today |
| What the women on the beach and the family wear | Drawn after photographs of the Gulf from the first half of the century, and simplified; colours are free |
| The people who wait longer than the others | Imagined; that men did not come back is documented |
| The diver's yard, his hut of palm fronds, the meal, the shell for his daughter | Imagined. That divers usually lived in huts of palm sticks is documented (Harrison 1924) |
| Springs of sweet water in the sea bed, called kaukab, from which pearl divers drew water in the season | Documented (Lorimer 1908; Persian Gulf Pilot 1920). Diving for it with a skin: Ibn Majid, about 1500, as quoted in Bahrain today. Three fathoms, and the water that gushes up through the sand: J. S. Buckingham, Travels in Assyria, Media, and Persia, 1829, p. 457 |
| The captain's marks (a sandbank with birds, a tall palm behind it), who drinks first and last, two men at one spring, a day away from the bank to fetch water, how the spring looks | Imagined |
| Sea cows (dugongs) on the seagrass round Bahrain, the furrows they leave | Documented (Preen 2004; Khamis and others 2023). That two of them come to the spring and look at a diver is imagined |
| House fronts, goods, people, boats at their places | Imagined, after Lorimer's Gazetteer (1908 and 1915), Harrison's *The Arab at Home* (1924) and photographs |
| Manama across the harbour, the north of the island | Rough background only |
| Sounds, the crews' song and the women's | Made up by the program, no recordings. The men's song imitates how fjiri is built (a leader, a low hum of many, claps); it quotes none. The women's is a line and its answer to a tune made up here, with vowels instead of words; so is the lullaby in July |

No real person is shown.

## History cards

`js/notes.js` holds 34 short cards. One is offered by a small button when the visitor is near what it is about; the story stands still while
it is read. The menu lists all of them. Each names its source: mostly Lorimer's *Gazetteer of the Persian Gulf* (1908 and 1915) and
Harrison's *The Arab at Home* (1924), then the Persian Gulf Pilot (1920), India Office Records in the Qatar Digital Library, UNESCO (World Heritage List
[1364](https://whc.unesco.org/en/list/1364), Intangible Heritage [01747](https://ich.unesco.org/en/RL/01747)),
[UN News](https://news.un.org/en/story/2025/03/1160491) and [News of Bahrain](https://www.newsofbahrain.com/) (2025), and for the necklace that paid for a house [Doyle](https://doyle.com/story/mrs-plants-pearls/).

## Files

- `js/main.js` starts it, `js/stage.js` holds renderer, sky and camera, `js/journey.js` the chapters and what they share
- `js/chapters/`: one file for each chapter, `create(tale)` returning `{ group, enter(), begin(), update(dt, elapsed), leave() }`
- `js/loading.js`: the bar one sees while files are fetched and chapters are built, and what is said when that fails
- `js/input.js` (keys, mouse, thumbs), `js/pad.js` (stick, arrows, pictures on the buttons), `js/walk.js` (walking and riding), `js/hud.js` (text and buttons over the picture)
- `js/shore-1902.js`, `js/plots.js`: the data; `js/land.js`, `js/ground.js`, `js/sea.js`: land and water
- `js/way.js`, `js/lane.js`, `js/houses.js`: the lane and the town; `js/covers.js`: the sun through the mats over it; `js/souq.js`: where goods, people and boats are
- `js/room.js`: the pearl merchant's room, its lamp and the cloth over the two hands
- `js/homecoming.js`: the boats that come in, the heap of palm branches, the fire on the beach; `js/fire.js`: flames, sparks, smoke and their light; `js/yard.js`: the diver's yard at night; `js/courtyard.js`: the yard in summer, the rice and the six weeks; `js/bread.js`: two hands, dough and a hot iron; `js/toddler.js`: a child of one year and his first steps; `js/sleepers.js`: children asleep under the stars; `js/farshore.js`: the edge of the town from the flats; `js/jar.js`: the water jar
- `js/upper-room.js`, `js/window-light.js`: the merchant's upper room and the sun through its coloured windows; `js/sieves.js`: pearls that roll, sieves, scales; `js/clerk.js`: the hands that sort them, the bag, the buyer's case, the cloth under which one bargains; `js/paris.js`: the way there, the window, hats, a suit of 1912; `js/coats.js`: sleeves that crease, and the overcoats of that winter; `js/listener.js`: the daughter with the shell on the beach
- `js/props.js`, `js/people.js`, `js/mounts.js`, `js/boats.js`, `js/shells.js`, `js/hands.js`: how things, people, animals and boats are made
- `js/opening.js`: the two hands and the knife that open a shell, one movement after the other
- `js/vessel.js` is the boat one sails and dives from, `js/flats.js` the sand at low water, `js/bank.js` the pearl bank
- `js/spring.js`: the spring in the sea bed, its shimmer and the meadow round it; `js/dugong.js`: the sea cows; `js/waterskin.js`: the goatskin, the ladle and water that falls; `js/hide.js`: the baked grain of their skins; `js/alongside.js`: the hull seen from below, the last jar, and the water a tail throws
- `js/sound.js`, `js/engine/synth*.js`: everything one hears; `js/notes.js`: the history cards
- `js/reckoning.js`: the money. `node tests/reckoning.mjs` checks it over many seasons
- `js/engine/`: shapes, the shared material, sky, picture and people, taken over from Roam Bahrain and changed

## Tests

- `node tests/season.cjs [first] [last] [thumbs]` plays the chapters by itself, without drawing, and fails if one does not come to its end
  or is silent; with `thumbs` it presses nothing but the buttons one sees
- `node tests/notes.cjs [first] [last]` does the same and checks that every history card is offered, then tries the speed keeper
- `node tests/speed.cjs [first] [last]` counts draw calls, triangles and late pipelines as on a phone
- `node tests/sound.cjs` renders the sounds and measures them
- `node tests/files.mjs [--write]` checks the list of files in `index.html` that are fetched ahead
- `node tests/touch.cjs` begins as on a phone, with real touches: cover, first page, both thumbs, the menu
- `node tests/buttons.cjs [chapter]` presses the buttons with real touches and checks on seven sizes of screen that nothing lies over anything else
- `node tests/revive.cjs` makes the browser fail on purpose, first its graphics, then the whole page: it has to be back in the same chapter by itself, with less to do.
- `node tests/pulse.cjs empty | mute | destroyed | throws | never | finer` lets a make-believe iPhone lose its graphics without a word: the page has to notice it, start again, and say why if that does not help.
- `node tests/bright.cjs [chapter ...]` measures how bright a chapter's first picture is on a phone (the numbers in `js/check.js`); `node tests/bright.cjs break shadows | edges` spoils the graphics on purpose, and the page has to notice it and leave out what makes it dark. `?report` in the address shows what a device's graphics do.
- `node tests/loading.cjs [cover | broken | later | nogpu | a chapter]` watches the bar with files that come slowly or not at all: it may not go back nor stand still.
  `--measure souq` shows how long each step takes; `make` and `draw` in `js/journey.js` are set by it
- `node tests/walk.cjs` walks into walls and into the sea
- `node tests/look.cjs <folder> walker --chapter bank` takes pictures without a screen; `tests/studio.html?show=boats` shows one part by itself

## Licences

Code: [MIT](LICENSE). House plots (`js/plots.js`): © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright) and
Microsoft ML Buildings, [ODbL](https://opendatacommons.org/licenses/odbl/). Chart: Qatar Digital Library, IOR/X/3828/3380, public domain.

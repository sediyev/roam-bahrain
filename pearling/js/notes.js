import { lane } from './lane.js';
import { PLACES } from './shore-1902.js';

// History cards. While one is near what a card is about, a small button offers it; whoever wants to know stops and reads, everybody else
// goes on. All of them can also be read from the menu. Each names its source.

const LORIMER = 'J. G. Lorimer, Gazetteer of the Persian Gulf, 1908 and 1915. The figures are from the years 1904 to 1907.';
const HARRISON = 'Paul W. Harrison, The Arab at Home, 1924. He was a doctor in Bahrain from 1909.';
const UNESCO = 'UNESCO World Heritage List, no. 1364: Pearling, Testimony of an Island Economy.';

// Places of the crossing, as in flats.js and flats-life.js, which the first chapter does not need to load
const TRAP = { x: 262, z: 528 }, SPRING = { x: 331, z: 652 }, FORT = { x: PLACES.buMahir[0], z: PLACES.buMahir[1] };

const near = (p, r) => ({ walker: w }) => Math.hypot(w.x - p.x, w.z - p.z) < r;
const between = (a, b) => (tale, t) => t > a && t < b;
const resting = (dives) => ({ record, camera, hud }) => record.dives.length === dives && camera.position.y > 0.05 && Boolean(hud.shown.act);
const found = (kind) => ({ record }) => record.pearls.some((p) => p.kind === kind);

// { id, chapter, title, text, source, when(tale, seconds since the chapter began) }
const NOTES = [
  {
    id: 'town', chapter: 'souq', title: 'Muharraq in 1912', when: between(3, 40),
    text: ['About 20,000 people live in the town. It has a bazaar of some 300 shops, more than 700 boats and not one date palm.',
      'Of its boats 282 go to the pearl banks. In the hot months, when the men are at sea, many families leave the town for huts on the main island, where there are gardens and water.'],
    source: LORIMER
  },
  {
    id: 'houses', chapter: 'souq', title: 'Houses from the sea', when: near(lane.at(50), 7),
    text: ['The walls are of coral stone cut from the shallows, laid in mortar and plastered with gypsum. The beams are poles of mangrove wood, brought by ship. They are seldom longer than a man can carry, and so the rooms are narrow.',
      'Some houses have a wind tower, a badgir, open at the top on four sides. It catches the breeze and leads it down into the room below.'],
    source: 'Lorimer, 1908, for the wind towers. ' + UNESCO
  },
  {
    id: 'food', chapter: 'souq', title: 'Rice from India, dates from Basra', when: near(lane.at(34), 15),
    text: ['Bahrain pays for nearly everything with pearls. Rice, cloth, coffee, sugar, timber and rope come by ship, most of it through Bombay. The money is Indian too: a rupee of sixteen annas.',
      'A weaver on the mainland earns two and a half to four rupees a day. The rice for a diver’s family costs many times that, and he gets it from his captain, on credit.'],
    source: 'Lorimer, 1908; Harrison, 1924. The price of the rice in this story is made up.'
  },
  {
    id: 'donkey', chapter: 'souq', title: 'The white donkeys', when: near(lane.at(14), 18),
    text: ['The large white donkeys of Bahrain come from stock of al-Hasa on the mainland. Lorimer thought them perhaps the finest in the world. A good mare could cost 500 rupees, about what a diver earned in a good season.',
      'The stallions belong to donkey boys, who hire them out by the ride. The whole town has 220 donkeys and 80 horses.'],
    source: LORIMER
  },
  {
    id: 'book', chapter: 'souq', title: 'The captain’s book', when: ({ hud, record }, t) => t > 5 && record.signed && hud.shown.goal?.includes('south'),
    text: ['A new man of good strength is given a few hundred rupees before his first season. From then on he may not dive for anybody else until the debt is paid, and it hardly ever is. If he dies, his sons are pressed to take it over.',
      'The diver cannot read the book. In the 1920s the government of Bahrain gave every diver a small account book of his own and limited the loans.'],
    source: 'Harrison, 1924; India Office Records, IOR/R/15/1/349, in the Qatar Digital Library.'
  },
  {
    id: 'tide', chapter: 'crossing', title: 'The sea bed as a road', when: between(4, 26),
    text: ['The sea around Bahrain is so shallow that a tide of two metres uncovers whole landscapes. At low water people, donkeys and horses cross where boats sail a few hours later.',
      'All of this has since been filled in. The spit you ride to is now a part of the town.'],
    source: 'Admiralty chart 3380, surveyed 1901 and 1902; Lorimer, 1908.'
  },
  {
    id: 'weir', chapter: 'crossing', title: 'A trap made of the tide', when: near(TRAP, 75),
    text: ['A hadhra is a fence of palm ribs and reeds. The fish come in over it with the flood, follow the fence when the water falls, and end in the chamber at its point, where they are picked up by hand.',
      'Some of these weirs surround large areas. About 600 boats in Bahrain live by fishing.'],
    source: LORIMER
  },
  {
    id: 'spring', chapter: 'crossing', title: 'Sweet water under the sea', when: near(SPRING, 60),
    text: ['Rain that fell long ago on the plateaus of Arabia runs under the sea floor and wells up here. The great spring of Bu Mahir lies two metres under the surface, east of the fort, and gives the town most of its drinking water. Boats fetch it all day.',
      'Sailors push a hollow bamboo into such a spring, and the fresh water rises through it above the waves.'],
    source: 'Lorimer, 1908; Persian Gulf Pilot, 1920.'
  },
  {
    id: 'fort', chapter: 'crossing', title: 'Bu Mahir', when: near(FORT, 85),
    text: ['The fort guarded the narrow water between Muharraq and Manama. In 1868 British gunboats fired on it, and it was taken apart. In your time the ruler of Bahrain keeps his Arab mares here.',
      'Today it is where the Pearling Path begins, a walk of three and a half kilometres to the houses of divers, captains and merchants. UNESCO made it World Heritage in 2012.'],
    source: 'Lorimer, 1908, who gives the year as 1867. ' + UNESCO
  },
  {
    id: 'people', chapter: 'crossing', title: 'Free and not free', when: ({ walker }) => walker.z > 850,
    text: ['About 500 houses and huts stand on the spit. Many who live here are of African descent. Lorimer counted 1,000 free Black people in Muharraq and 1,500 slaves who lived apart from their masters.',
      'Among the divers and haulers of the Gulf there were many enslaved men. A diver in debt was not called a slave, but the American doctor who treated them used that word for him too.'],
    source: 'Lorimer, 1908 and 1915; Harrison, 1924.'
  },
  {
    id: 'sambuk', chapter: 'sail', title: 'The sambuk', when: between(10, 38),
    text: ['The planks are fastened with iron nails, but there are no drawings. The builder sees the boat in his head and shapes the ribs to fit the planks. The wood is teak from Malabar in India.',
      'The sail is one great slanting piece of cotton. To change sides the whole yard is carried round the mast.'],
    source: 'After accounts of Gulf boat building; the types of boats are in Lorimer, 1908.'
  },
  {
    id: 'fleet', chapter: 'sail', title: 'The fleet', when: between(42, 70),
    text: ['From all of Bahrain 917 boats and more than 17,500 men go to the banks. The islands have about 100,000 people.',
      'The ruler names one captain as admiral. He decides on which day the season ends. A boat that comes home before him is punished, because no crew would stay out if one were allowed to leave.'],
    source: LORIMER
  },
  {
    id: 'song', chapter: 'sail', title: 'The singer', when: between(74, 104),
    text: ['A good boat pays a singer, the nahham. He leads the songs for raising the anchor, for rowing and for the sail, and sings for the crew at night, with clapping hands, a small drum and a clay jar struck with the palm. The others answer in a very deep hum.',
      'This music is called fjiri, and it comes from Muharraq. UNESCO added it to its list of living heritage in 2021. What you hear in this story is only an imitation, without words.'],
    source: 'UNESCO, Representative List of the Intangible Cultural Heritage, no. 01747.'
  },
  {
    id: 'stars', chapter: 'sail', title: 'Finding a bank', when: between(108, 400),
    text: ['The banks lie out of sight of land and carry no marks. A captain finds them by the sun and the stars, by the colour and depth of the water, and by what the sea bed is made of.',
      'The banks belong to nobody. Any Arab boat may dive on any of them, and boats of tribes at war lie side by side in peace.'],
    source: LORIMER
  },
  {
    id: 'kit', chapter: 'bank', title: 'What a diver takes with him', when: resting(0),
    text: ['A clip of horn for the nose, the fatam. Wax or cotton in the ears. Leather on the fingers, the khabat, against the sharp shells. A bag of coir, the diyin. A stone of about five kilograms with a loop for the foot. Two ropes.',
      'He has nothing to see with. Under water everything is a blur to him.'],
    source: LORIMER
  },
  {
    id: 'body', chapter: 'bank', title: 'What it does to the body', when: resting(1),
    text: ['The men say that one can dive only with an empty stomach. They eat a few dates in the morning and nothing more until dark.',
      'The work costs many of them their hearing, and some their lungs. Salt water day after day opens sores on the skin. For serious illness there is no doctor on board, only the hot iron.'],
    source: 'Lorimer, 1915, with a letter by Dr. S. J. Thoms of the American hospital in Bahrain; Harrison, 1924.'
  },
  {
    id: 'sharks', chapter: 'bank', title: 'Sharks and jellyfish', when: resting(2),
    text: ['Sharks hardly ever attack. The year 1900 was an exception: nearly thirty divers were bitten on the banks, and two died under water.',
      'Jellyfish are the greater trouble. When there are many of them the men dive in long white shirts.'],
    source: LORIMER
  },
  {
    id: 'crew', chapter: 'shells', title: 'Who is on board', when: between(4, 30),
    text: ['The captain is the nakhuda. The ghais dives, and the saib holds his rope and pulls him up, fifty times a day. There are extra hands for cooking and carrying, and boys who learn the work and get no share.',
      'A Bahrain boat has about nineteen men. For four months they work, eat and sleep on one deck.'],
    source: LORIMER
  },
  {
    id: 'pearl', chapter: 'shells', title: 'How a pearl begins', when: found('seed'),
    text: ['The divers say that the oyster rises to the surface at night and drinks a drop of dew or rain, and that the drop becomes a pearl.',
      'Really something small gets into its flesh, often a parasite, and the oyster shuts it in with the same stuff that lines its shell, layer upon layer, for years. Most shells hold nothing.'],
    source: 'Lorimer, 1915, after W. A. Herdman’s report on the pearl oysters of Ceylon.'
  },
  {
    id: 'nacre', chapter: 'shells', title: 'The empty shells', when: between(20, 400),
    text: ['Only three or four shells in a hundred are good enough to keep. They are sold for mother-of-pearl, one to three rupees for a load of 64 kilograms, and go by steamer to Europe, where buttons are cut from them.',
      'The others are thrown back into the sea.'],
    source: LORIMER
  },
  {
    id: 'skins', chapter: 'spring', title: 'Water for a pearling boat', when: between(3, 30),
    text: ['On the reef of Khor Fasht, about seven miles north-west of the main island, a spring comes up three feet under the sea at low tide. As much as 700 gallons were taken from it in a day, and “pearl divers make use of the spring in the pearling season”. Such a spring is called a kaukab, a star. In a rough sea it is hard to find.',
      'The navigator Ahmad ibn Majid wrote about the year 1500 that a man can dive into the salt sea with a skin and fill it with sweet water. The traveller J. S. Buckingham told in 1829 of one in three fathoms, where the water “gushes up through the sand of the bottom with great force”. The marks by which the captain finds the place, who drinks first and how the men share the work are imagined here.'],
    source: 'J. G. Lorimer, Gazetteer of the Persian Gulf, 1908. The Persian Gulf Pilot, 1920. J. S. Buckingham, Travels in Assyria, Media, and Persia, 1829, p. 457. Ibn Majid as quoted in Bahrain today.'
  },
  {
    id: 'twoseas', chapter: 'spring', title: 'Two seas', when: ({ hud }) => /again/.test(hud.shown.act || ''),
    text: ['Al Bahrain means the two seas. The name is old, and nobody knows for certain which two it meant at first. In the islands one is told: the salt sea, and the sweet one under it that breaks through its bed.',
      'Deep wells were drilled in the 20th century, and more water was taken than came in from Arabia. The natural springs have ceased to flow. Many of those in the sea have turned salty, or lie buried under new land.'],
    source: 'Bahrain Authority for Culture and Antiquities, Eternal Springs, 2017. Fanack Water, Water Resources in Bahrain.'
  },
  {
    id: 'dugong', chapter: 'spring', title: 'The cows of the sea', when: ({ hud }) => /Fill the jar|Drink/.test(hud.shown.goal || ''),
    text: ['A dugong grows to almost three metres and lives on seagrass. It pulls the plants out with their roots, and leaves a bare furrow through the meadow. Like us it has to come up for air.',
      'The Gulf has more of them than any other sea except the one round Australia. A count from the air in 1986 came to nearly 6,000, with about 600 in one single herd between Bahrain and Qatar. Herds as large are still seen near the Hawar Islands. That two of them came to this spring is imagined.'],
    source: 'A. Preen, Biological Conservation 118, 2004. A. Khamis and others, Aquatic Conservation 33, 2023.'
  },
  {
    id: 'credit', chapter: 'women', title: 'Rice on credit', when: between(3, 26),
    text: ['When the season begins, a diver’s family is lent rice, so that there is something to eat while he is away. In the captain’s book it is written down at about half as much again as it costs in the market.',
      'How much a family got, and for how long it had to last, no book says. The six stones in this yard are made up.'],
    source: 'Harrison, 1924.'
  },
  {
    id: 'women', chapter: 'women', title: 'A summer without men', when: ({ hud }) => /steady/.test(hud.shown.goal || ''),
    text: ['For four months nearly every man who can work is at sea. The women keep house and family going by themselves, and many bake bread or catch fish to earn something.',
      'The books of the time say much about the boats and hardly a word about this. It comes from what people remembered and told later. The women on the wet sand, their way and their spring are imagined after it.'],
    source: 'News of Bahrain, Bahrain’s Pearl-Diving Legacy: Stories of Life Beneath the Sea. Springs on the flats: Lorimer, 1908.'
  },
  {
    id: 'bread', chapter: 'women', title: 'Bread as thin as paper', when: ({ hud }) => /Spread|Lift it off/.test(hud.shown.act || ''),
    text: ['A doctor who lived in Bahrain describes round breads almost half a metre across and hardly thicker than blotting paper. Bread like it is still made on a hot iron plate in the Gulf. It is called ragag.',
      'Fish was the only food that Bahrain had of its own in plenty. It was caught in fences of palm ribs that fall dry with the tide. Whether a diver’s wife baked and sold just so in 1912 is a guess.'],
    source: 'Harrison, 1924; Lorimer, 1908.'
  },
  {
    id: 'rite', chapter: 'home', title: 'Repent, O sea', when: ({ hud }) => /fire|water/.test(hud.shown.goal || ''),
    text: ['When the boats were due, women and children went down to the beach and sang to the sea: tawb, tawb, ya bahar. Palm branches belonged to it. Some tell that the sea was beaten with them, others that their tips were lit and held into the water, so that it should let the men go.',
      'All this is told from memory, in Bahrain and in Kuwait, the fire most clearly in Kuwait. So the scene here is imagined, and so is the tune. In Kuwait the story is also of a cat that was dipped into the sea.'],
    source: 'After accounts of the song by the Bahrain Authority for Culture and Antiquities, Heritage Festival, 2016, and of the fire by Al-Jarida, Kuwait.'
  },
  {
    id: 'quffal', chapter: 'home', title: 'Al quffal, the closing', when: ({ hud }) => /for him|to him/.test(hud.shown.goal || ''),
    text: ['The great diving begins with al rakbah and ends with al quffal, the closing. In 1906 the boats of Bahrain were out from the 16th of May to the 18th of September. When the fast falls into the hot months it ends sooner, because nobody may dive then.',
      'As soon as the first sails were reported, the families went to the beach. Not every man came home. Some days later many put to sea again for a few weeks: al raddah, the return.'],
    source: 'Lorimer, 1915; for the beach, Pearling Path, Bahrain, History of Pearling.'
  },
  {
    id: 'buyers', chapter: 'sale', title: 'From Muharraq to Paris', when: between(3, 60),
    text: ['The captain sells to a merchant, a tawwash or a tajir. From him the pearls go to Bombay, where they are sorted, pierced and strung. Much of what is found here ends in Paris.',
      'French dealers keep an office in Bombay, and in the season one of them lives in Bahrain and buys himself, in Arabic.'],
    source: 'Harrison, 1924; Lorimer, 1915.'
  },
  {
    id: 'price', chapter: 'sale', title: 'A price for one night', when: ({ hud, walker }, t) => t > 20 && hud.shown.goal === 'Go home' && walker.x < 33,
    text: ['The value of pearls can double within a year or fall by half overnight, and nearly everybody speculates. The dearest pearl sold in Bahrain in ten years brought 120,000 rupees. The doctor saw an old slave offer a few crooked ones that he had bought for eight annas, in the hope of twelve.',
      'In a fair season a diver made between 300 and 700 rupees. Some made nearly nothing.'],
    source: HARRISON
  },
  {
    id: 'sieves', chapter: 'buyer', title: 'Head, belly and tail', when: ({ hud }, t) => t > 5 && hud.shown.goal === 'Sort the pearls',
    text: ['The pearls are shaken through brass bowls with holes in the bottom, one in the other. The common set has four: the head, the belly, the tail and a fourth. Some dealers own sets of more than forty.',
      'Then they are weighed against small stones of agate and valued by the chau, a number that grows with the square of the weight. For colour, shape, skin and lustre there is no rule. There one has to trust one’s eye.'],
    source: 'Lorimer, 1908, on the pearl fisheries.'
  },
  {
    id: 'visit', chapter: 'buyer', title: 'A visitor in 1912', when: ({ hud }) => hud.shown.goal === 'Sell the best one',
    text: ['In the spring of 1912 the jeweller Jacques Cartier travelled to the Gulf to buy pearls where they are found. A photograph shows him with merchants in Bahrain.',
      'The man in this room is not him. He is made up, and so are his broker and your master. Harrison, who saw many of the French dealers here, praises them for courteous and fair dealing.'],
    source: 'News of Bahrain; The National, 30 November 2022; Harrison, 1924.'
  },
  {
    id: 'house', chapter: 'buyer', title: 'A house for a necklace', when: ({ camera }) => camera.position.z > 1700,
    text: ['In 1917 a house on Fifth Avenue in New York was sold for 100 dollars and a necklace: two strings of natural pearls, valued at about a million dollars.',
      'Forty years later the same necklace was sold at an auction, for about 165,000 dollars. By then pearls as round as these were grown on farms.'],
    source: 'Doyle, New York, Mrs. Plant’s Pearls; other accounts give slightly different sums.'
  },
  {
    id: 'after', chapter: 'buyer', title: 'What became of it', when: ({ camera, hud }) => camera.position.y < 30 && Boolean(hud.shown.act || hud.shown.says),
    text: ['From 1916 on Japan sold cultured pearls, as round as the best from the Gulf and up to ten times cheaper. Then came the crash of 1929. In 1930 Bahrain forbade the trade in cultured pearls, and it is still forbidden, but the boats grew fewer every year.',
      'Oil was found in 1932, and the divers’ sons went to work for the oil company. Since 2017 one can get a licence in Bahrain to dive for pearls again.'],
    source: 'Qatar Digital Library, Bahrain’s Economy: Buffeted between Pearls and Oil; News of Bahrain, 2025; UN News, 2025.'
  }
];

/** Which card is offered at the moment, and which have been read */
class Notes {
  constructor(hud) {
    this.hud = hud;
    this.read = new Set();
    this.now = null;
    this.t = 0;
    this.kept = 0;
  }

  /** A chapter begins */
  enter(chapter) {
    this.list = NOTES.filter((n) => n.chapter === chapter);
    this.t = 0;
    this.now = null;
    this.hud.note('');
  }

  update(dt, tale) {
    this.t += dt;
    this.kept -= dt;
    const { now } = this;
    if (now && !this.read.has(now.id) && (this.kept > 0 || now.when(tale, this.t))) return;
    this.now = this.list?.find((n) => !this.read.has(n.id) && n.when(tale, this.t)) || null;
    this.kept = 9; // (long enough to notice and reach it)
    this.hud.note(this.now?.title || '');
  }

  page(note, back = 'Go on') {
    this.read.add(note.id);
    return this.hud.page({ over: '1912', title: note.title, text: note.text, small: `Source: ${note.source}`, choices: [[back, true]] });
  }
}

export { NOTES, Notes };

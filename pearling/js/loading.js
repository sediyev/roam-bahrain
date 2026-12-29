// What one sees while something is fetched or built. Whoever waits should see that it goes on, and about how long it still takes.
// index.html asks for this file by itself, before all the others, so that the bar moves while they are still on their way.

const FETCHED = 0.4; // share of the first bar that goes to fetching the files; the rest to building
const WEIGHT = [[/three\.(webgpu|core)/, 15], [/three\.nodes/, 11], [/three\.tsl/, 0.3], [/./, 0.35]]; // how large the files are, against each other
const SLOW = 12; // s after which one is told that it is the connection

// Two thirds of the way in the time that was expected, then ever slower, but it does not stop before ten times as long
const EASE = `linear(${[0, 0.01, 0.02, 0.04, 0.07, 0.1, 0.15, 0.22, 0.32, 0.45, 0.65, 1].map((u) => `${(u / (u + 0.05) * 1.05).toFixed(4)} ${u * 100}%`).join(', ')})`;

/** The bar with its line of words. It moves by itself, on the part of the browser that goes on while the page is busy building */
class Bar {
  constructor(box = Bar.make()) {
    this.box = box;
    [this.track, this.words, this.number] = ['.track', '.words', '.number'].map((s) => box.querySelector(s));
    this.fill = this.track.firstElementChild;
    this.share = 0;
    this.shown = -1;
    this.timer = setInterval(() => this.count(), 100);
  }

  static make() {
    const box = document.createElement('div');
    box.className = 'loading';
    box.innerHTML = '<div class="track" role="progressbar" aria-label="Loading" aria-valuemin="0" aria-valuemax="100"><i></i></div><p><span class="words" role="status">Loading</span> <b class="number" aria-hidden="true"></b></p>';
    return box;
  }

  /** Goes to `share` (0 to 1): most of the way in `seconds`, and ever slower after that. Never back. 0 seconds: at once */
  to(share, seconds = 0, words = '') {
    if (words && words !== this.words.textContent) this.words.textContent = words;
    if (share <= this.share) return;
    this.share = share;
    this.fill.style.transition = seconds ? `transform ${(seconds * 10).toFixed(2)}s ${EASE}` : 'transform 0.22s ease-out';
    this.fill.style.transform = `scaleX(${share.toFixed(4)})`;
  }

  /** The number is what the bar shows at this moment */
  count() {
    const m = getComputedStyle(this.fill).transform.match(/matrix\(([^,]+)/), n = Math.round((m ? Number(m[1]) : 0) * 100);
    if (n === this.shown) return;
    this.shown = n;
    this.number.textContent = `${n} %`;
    this.track.setAttribute('aria-valuenow', n);
  }

  /** Full, for as long as it takes to see it */
  async done() {
    this.to(1);
    await new Promise((resolve) => setTimeout(resolve, 260));
    clearInterval(this.timer);
    this.shown = -1;
    this.number.textContent = '100 %';
    this.track.setAttribute('aria-valuenow', 100);
  }
}

/** Some steps on a bar, from one share of it to another. costs: how long each takes against the others (ms on a slow phone) */
class Steps {
  constructor(bar, costs, from = 0, to = 1) {
    Object.assign(this, { bar, costs, from, to, at: -1, spent: 0, since: performance.now() });
    this.all = costs.reduce((a, b) => a + b, 0) || 1;
  }

  /** The next step begins. How fast this device is shows in the steps before */
  next(words) {
    if (this.at >= 0) this.spent += this.costs[this.at] || 0;
    this.at++;
    const cost = this.costs[this.at] || 0, pace = this.spent ? Math.min(3, Math.max(0.04, (performance.now() - this.since) / this.spent)) : 0.35;
    this.bar.to(this.from + (this.to - this.from) * (this.spent + cost * 0.93) / this.all, Math.max(0.15, cost * pace / 1000), words);
  }
}

/** Lets the browser draw the page once; in a hidden tab it does not wait for that */
const breathe = () => new Promise((resolve) => {
  const late = setTimeout(resolve, 90);
  requestAnimationFrame(() => setTimeout(() => { clearTimeout(late); resolve(); }));
});

const SAYS = {
  'no-webgpu': 'This needs a browser with WebGPU: a recent Chrome or Edge, or Safari on iOS 26. Inside another app, open it in the browser itself.',
  lost: 'The graphics of this device stopped. A screenshot of this page shows why.',
  other: 'Something went wrong while loading. The connection may have been lost.'
};
/** Says over everything why it does not go on, and lets one try again. chapter: the one to begin with then; details: what helps to find the reason */
function stop(why, chapter = '', details = '') {
  const { classList } = document.body, again = document.getElementById('again');
  classList.remove('ready', 'begun');
  classList.add('failed');
  document.querySelector('#cover .words').textContent = SAYS[why] || SAYS.other;
  document.getElementById('why').textContent = details;
  document.getElementById('why').hidden = !details;
  again.hidden = why === 'no-webgpu';
  again.onclick = () => {
    const to = new URL(location.href);
    if (chapter) to.searchParams.set('chapter', chapter);
    if (to.href === location.href) location.reload(); else location.href = to.href;
  };
}

/** The bar on the cover, and the files on their way */
function watch() {
  const bar = new Bar(document.querySelector('#cover .loading')), wanted = new Map(), began = performance.now();
  if (!navigator.gpu) { stop('no-webgpu'); return bar; } // (better now than after five megabytes)
  for (const { href } of document.querySelectorAll('link[rel=modulepreload]')) wanted.set(href, WEIGHT.find(([name]) => name.test(href))[1]);
  let all = 0, here = 0;
  for (const w of wanted.values()) all += w;
  // Between two files it goes on by itself, as far as the next would bring it
  const go = () => { if (bar.share < FETCHED) bar.to(FETCHED * Math.min(0.97, (here + (all - here) * 0.45) / all), here ? 3 : 5); };
  const seen = new PerformanceObserver((list) => {
    for (const { name } of list.getEntries()) { here += wanted.get(name) || 0; wanted.delete(name); }
    go();
    if (!wanted.size) seen.disconnect();
  });
  go();
  seen.observe({ type: 'resource', buffered: true });
  const slow = setInterval(() => {
    if (bar.share >= FETCHED || document.body.matches('.ready, .failed')) return clearInterval(slow);
    if (performance.now() - began > SLOW * 1000) bar.words.textContent = 'Still loading. The connection is slow, but it goes on';
  }, 1000);
  // A file that does not arrive keeps all of it from beginning
  document.querySelector('script[src$="main.js"]').addEventListener('error', () => stop('other'));
  return bar;
}

const cover = document.getElementById('cover') ? watch() : null;

export { Bar, FETCHED, Steps, breathe, cover, stop };

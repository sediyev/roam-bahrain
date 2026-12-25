// The curtain between two areas: where one is going and how far it is with that. It looks like the loading screen
// (css/style.css) and lies over everything but the message that the game cannot go on.

const element = (tag, className, text = '') => Object.assign(document.createElement(tag), { className, textContent: text });

class Curtain {
  constructor() {
    this.name = element('div', 'loader-title');
    this.fill = element('span', 'loader-fill');
    this.fill.style.animation = 'none'; // (that of the start)
    this.status = element('div', 'loader-status');
    const track = element('div', 'loader-track'), box = element('div', 'loader');
    track.setAttribute('aria-hidden', 'true');
    track.append(this.fill);
    box.append(this.name, track, this.status);
    this.root = element('div', 'hidden');
    this.root.id = 'area-curtain';
    this.root.setAttribute('role', 'status');
    this.root.setAttribute('aria-live', 'polite');
    this.root.append(box);
    document.body.append(this.root);
    // Behind it nobody presses keys: there is no ground to stand on and no map to open. (Letting go of one still counts)
    this.down = false;
    window.addEventListener('keydown', (event) => { if (this.down) event.stopImmediatePropagation(); }, true);
  }

  /** Falls, for the way to the area called `name` */
  show(name) {
    this.down = true;
    this.name.textContent = name;
    this.fill.style.transition = 'none';
    this.progress(0, 'Fetching the map...');
    this.root.classList.remove('hidden');
    void this.fill.offsetWidth; // (so that the bar does not run back from where it was last)
    this.fill.style.transition = '';
  }

  progress(share, says = this.status.textContent) {
    this.fill.style.transform = `scaleX(${Math.min(1, Math.max(0, share))})`;
    if (this.status.textContent !== says) this.status.textContent = says;
  }

  /** Rises */
  hide() {
    this.down = false;
    this.root.classList.add('hidden');
  }
}

export { Curtain };

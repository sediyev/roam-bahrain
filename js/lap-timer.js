import { START_LINE, circuitSurface, course, onCourse } from './south-map.js';

// Times laps on the race track at Sakhir: a clock that starts at the start line, so that one can begin on the
// grid, counts a lap only if the car has passed every stretch of the course in turn, and one element to show it in. Loaded
// on demand; js/main.js calls update() once a frame while somebody drives.

const GATES = 12; // stretches of the course that have to be passed in order
const LEAP = 60; // m along the course in one step beyond which it was a teleport

/** The sums alone: step(x, z, dt) -> { lap (seconds under way, or null), last, best, laps, done (a lap ended in this step) } */
class LapClock {
  constructor() {
    this.last = this.best = null;
    this.laps = 0;
    this.reset();
  }

  reset() {
    this.lap = null;
    this.gate = 0;
    this.before = null;
  }

  // Metres since the start line, 0 .. length
  place(x, z) {
    const at = onCourse(x, z), { length } = course();
    if (!at || Math.abs(at.d) > at.half + 30) return null;
    return (((at.s - START_LINE) % length) + length) % length;
  }

  step(x, z, dt) {
    const { length } = course(), at = this.place(x, z), before = this.before;
    this.before = at;
    let done = false;
    if (this.lap !== null) this.lap += dt;
    if (at !== null && before !== null) {
      const moved = ((at - before + length * 1.5) % length) - length / 2;
      if (Math.abs(moved) > LEAP) this.lap = null;
      else if (moved > 0 && at < before) {
        // Over the line, somewhere within this step: the rest of it belongs to the new lap
        const rest = dt * at / moved;
        if (this.lap !== null && this.gate === GATES - 1) {
          this.last = this.lap - rest;
          this.best = Math.min(this.best ?? Infinity, this.last);
          this.laps++;
          done = true;
        }
        this.lap = rest;
        this.gate = 0;
      } else if (moved < 0 && at > before) this.lap = null; // backwards over it
      else if (Math.floor(at / length * GATES) === this.gate + 1) this.gate++;
    }
    return { lap: this.lap, last: this.last, best: this.best, laps: this.laps, done };
  }
}

/** 92.347 -> 1:32.35 */
function lapTime(seconds) {
  if (seconds === null) return '-:--.--';
  const hundredths = Math.round(seconds * 100), rest = hundredths % 6000;
  return `${Math.floor(hundredths / 6000)}:${String(Math.floor(rest / 100)).padStart(2, '0')}.${String(rest % 100).padStart(2, '0')}`;
}

/** The clock with its element, which shows while the player drives on the circuit's ground. `parent`: where it goes. */
function createLapTimer(parent = document.body) {
  const clock = new LapClock(), element = document.createElement('output');
  element.id = 'lap-timer';
  element.hidden = true;
  element.setAttribute('aria-label', 'Lap time');
  parent.append(element);
  let text = '', rest = 0;
  return {
    element,
    clock,
    /** position: { x, z } of the car or bicycle, or null when walking or flying; dt: seconds of the game's own clock */
    update(position, dt) {
      const here = position && circuitSurface(position.x, position.z) !== null;
      if (element.hidden === here) element.hidden = !here;
      if (!here) { clock.reset(); return; }
      const { lap, last, best, done } = clock.step(position.x, position.z, dt);
      rest -= dt;
      if (rest > 0 && !done) return;
      rest = 0.09; // (ten times a second is enough to read)
      const now = `Lap ${lapTime(lap)}  Last ${lapTime(last)}  Best ${lapTime(best)}`;
      if (now !== text) element.textContent = text = now;
    }
  };
}

export { LapClock, createLapTimer, lapTime };

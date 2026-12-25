// Long work in slices. What takes more than a frame's time to build is written as a generator that yields wherever it can
// be left for a while; whoever wants it all at once runs it with finish(), the game a few milliseconds a frame with a
// Slicer (js/world.js). Between two slices the game goes on, so a yield must not stand where something half done lies in
// variables that the running game uses too.

/** Runs the generator `steps` to its end and returns what it returns. Anything else is returned as it is. */
function finish(steps) {
  if (typeof steps?.next !== 'function') return steps;
  for (;;) {
    const { done, value } = steps.next();
    if (done) return value;
  }
}

/** Yields after every `n` items of `list` that `each` was called with */
function* inSlices(list, n, each) {
  let i = 0;
  for (const item of list) {
    each(item, i++);
    if (i % n === 0) yield;
  }
}

/**
 * A generator that is run bit by bit: step(ms) goes on for about that long and returns true once it has ended, `value`
 * being what it returned. `around(run)` may set the scene for each bit. `said`: the last text it yielded.
 */
class Slicer {
  constructor(steps, around = (run) => run()) {
    Object.assign(this, { steps, around, done: false, value: undefined, said: '', longest: 0, spent: 0 });
  }

  step(ms) {
    const start = performance.now();
    this.around(() => {
      while (!this.done && performance.now() - start < ms) {
        const before = performance.now(), { done, value } = this.steps.next(), took = performance.now() - before;
        if (took > this.longest) Object.assign(this, { longest: took, longestIn: this.said });
        if (done) Object.assign(this, { done, value });
        else if (typeof value === 'string') this.said = value;
      }
    });
    this.spent += performance.now() - start;
    return this.done;
  }
}

export { finish, inSlices, Slicer };

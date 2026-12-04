// Starts the clock at the demo's day and lets it run, so the recorded server and the page that replays it agree on
// today and on every "2h ago". record-demo.mjs loads it into the server; boot.js into the page.
export function shiftClock(start) {
  const Real = Date;
  const offset = start - Real.now();
  globalThis.Date = class extends Real {
    constructor(...args) { if (args.length) super(...args); else super(Real.now() + offset); }
    static now() { return Real.now() + offset; }
    static [Symbol.hasInstance](value) { return value instanceof Real; }
  };
}

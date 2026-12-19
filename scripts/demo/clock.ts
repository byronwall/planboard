// Starts the clock at the demo's day and lets it run, so the recorded server and the page that replays it agree on
// today and on every "2h ago". record-demo.ts loads it into the server; boot.js into the page.
export function shiftClock(start: number) {
  const Real = Date;
  const offset = start - Real.now();
  const now = () => Real.now() + offset;
  // Date is callable as well as constructible. Keep both forms and all native constructor overloads.
  globalThis.Date = new Proxy(Real, {
    apply: () => new Real(now()).toString(),
    construct: (target, args, ctor) => Reflect.construct(target, args.length ? args : [now()], ctor),
    get: (target, key, receiver) => key === "now" ? now : Reflect.get(target, key, receiver),
  });
}

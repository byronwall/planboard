// `node --import` hook for the server record-demo.ts records.
import { shiftClock } from "./clock.ts";

shiftClock(Number(process.env.DEMO_NOW));

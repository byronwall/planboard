// `node --import` hook for the server record-demo.mjs records.
import { shiftClock } from "./clock.js";

shiftClock(Number(process.env.DEMO_NOW));

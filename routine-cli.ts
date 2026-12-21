import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { applyEdit, dueRoutines, proposeEdit, publishRun, readRoutineIndexes, recordFailure, routineCatalog, routineDefinitions } from "./routines.ts";
import { readLocal } from "./routine-files.ts";
import { routineDir } from "./public/layout.ts";
import { parseSchedule } from "./public/routine-schedule.ts";
import { walkFiles } from "./task-files.ts";

const root = resolve(process.env.PLANNING_ROOT || ".");
const [cmd, id, digest] = process.argv.slice(2);
if (cmd === "due") {
  const { values } = parseArgs({
    args: process.argv.slice(3),
    options: { at: { type: "string" }, json: { type: "boolean" } },
  });
  const now = values.at === undefined ? new Date() : new Date(values.at);
  if (!Number.isFinite(now.getTime())) throw new Error("Give --at a valid date and time.");
  const indexes = await readRoutineIndexes(root);
  const scheduled = routineDefinitions(indexes).filter(routine => parseSchedule(routine.schedule ?? ""));
  const reports = await Promise.all(scheduled.map(async routine => {
    const paths = await walkFiles(root, routineDir(routine.id));
    return Promise.all(paths.filter(path => path !== routine.path && path.endsWith(".md")).map(async path => ({
      path, contents: await readLocal(root, path) ?? "",
    })));
  }));
  const due = dueRoutines(root, await routineCatalog(root, [...indexes, ...reports.flat()]), now);
  if (values.json) console.log(JSON.stringify(due));
  else if (!due.length) console.log("Nothing is due.");
  else for (const entry of due) console.log(`${entry.id}  ${entry.run}  slot ${entry.slot.slice(11, 16)}  ${entry.readme}`);
} else if (cmd === "apply") console.log(await applyEdit(root, id, digest));
else if (cmd === "publish" || cmd === "propose" || cmd === "fail") {
  const data = JSON.parse(readFileSync(0, "utf8"));
  if (cmd === "fail") console.log(await recordFailure(root, id, digest, data?.message));
  else if (cmd === "publish") console.log(await publishRun(root, id, data));
  else console.log(await proposeEdit(root, id, data.after, data.rationale));
} else throw new Error("Use routine publish, propose, apply, due or fail.");

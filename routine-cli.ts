import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { applyEdit, proposeEdit, publishRun } from "./routines.ts";

const root = resolve(process.env.PLANNING_ROOT || ".");
const [cmd, id, digest] = process.argv.slice(2);
if (cmd === "apply") console.log(await applyEdit(root, id, digest));
else if (cmd === "publish" || cmd === "propose") {
  const data = JSON.parse(readFileSync(0,"utf8"));
  console.log(cmd === "publish" ? await publishRun(root,id,data) : await proposeEdit(root,id,data.after,data.rationale));
} else throw new Error("Use routine publish, propose or apply.");

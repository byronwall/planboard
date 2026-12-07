// `planboard follow-up "<TASK-NNNN W1.2>" --did "<what the user did>" [--source <draft>] [--result <link>] [--by viewer|chat]`:
// saves the open **Follow through on W…** note a finished step leaves (`steps.followUp`), for a workspace command that
// finishes a step outside the viewer, such as `outbound.approve` sending a draft the user approved in chat. Prints the
// note's path and title as JSON, or `null` when `steps.followUp` is off or the step isn't a task step.
import { ROOT } from "./server.ts";
import { followUpNote } from "./steps.ts";

const args = process.argv.slice(2);
const option = (name: string) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] ?? "" : "";
};
const step = args.find((arg, index) => !arg.startsWith("--") && !args[index - 1]?.startsWith("--")) || "";
const did = option("did");
const by = option("by") || "viewer";
if (!step || !did) throw new Error('usage: planboard follow-up "<TASK-NNNN W1.2>" --did "<what you did>" [--source <path>] [--result <link>] [--by viewer|chat]');
if (by !== "viewer" && by !== "chat") throw new Error(`--by is viewer or chat, not ${by}`);
console.log(JSON.stringify(await followUpNote(ROOT, { step, did, source: option("source"), result: option("result"), by })));

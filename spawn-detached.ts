import { spawn } from "node:child_process";
import { once } from "node:events";

// Starts an agent or app that outlives the request. A command that can't start says so in an "error" event, with no
// exit: with no listener that event stops the server, so this waits for "spawn" and rejects with the error instead.
export async function spawnDetached(file: string, args: string[], cwd: string) {
  const child = spawn(file, args, { cwd, detached: true, stdio: "ignore" });
  await once(child, "spawn");
  child.unref();
  return child;
}

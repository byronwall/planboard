import type { ActivityExtras } from "../activity.ts";
import type { Inventory, Thread } from "../chat-threads.ts";

// Each view owns its own reads. Keep the last good value during a refresh or an outage.
// Only the newest request can publish a value or report a failure.
class LatestRead<T> {
  value: T | null = null;
  state: "idle" | "loading" | "ready" | "failed" = "idle";
  private current = 0;

  get waiting() { return this.value === null && this.state !== "failed"; }

  async run(read: () => Promise<T>) {
    const id = ++this.current;
    this.state = "loading";
    try {
      const value = await read();
      if (id !== this.current) return false;
      this.value = value;
      this.state = "ready";
    } catch {
      if (id !== this.current) return false;
      this.state = "failed";
    }
    return true;
  }
}

export async function readInventory(): Promise<Inventory> {
  const response = await fetch("/api/chat-threads");
  if (!response.ok) throw new Error("Could not load chat threads.");
  return response.json();
}

type History = { since: number; loaded: number; data: ActivityExtras };

export class ActivityData {
  readonly history = new LatestRead<History>();
  readonly chats = new LatestRead<Thread[]>();

  get extras() { return this.history.value?.data ?? null; }
  get threads() { return this.chats.value ?? []; }

  get unavailable() {
    const sources = [];
    if (this.history.state === "failed") sources.push("Files");
    if (this.chats.state === "failed") sources.push("Chats");
    return sources.join(", ");
  }

  loadChats() {
    return this.chats.run(async () => {
      const { active, completed } = await readInventory();
      return [...active, ...completed];
    });
  }

  // A recent wider window covers a narrower selection. A refresh always asks the server.
  async loadHistory(since: number, refresh = false) {
    const cached = this.history.value;
    if (!refresh && this.history.state === "ready" && cached && cached.since <= since && cached.loaded > Date.now() - 50_000) return false;
    return this.history.run(async () => {
      const response = await fetch(`/api/activity?since=${since}`);
      if (!response.ok) throw new Error("Could not load file activity.");
      const data: ActivityExtras = await response.json();
      return { since, loaded: Date.now(), data };
    });
  }
}

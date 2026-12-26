import type { ActivityExtras } from "../activity.ts";
import type { Inventory, Thread } from "../chat-threads.ts";

// Each view owns its own reads. Keep the last good value during a refresh or an outage.
// Reads overlap when one takes longer than the poll. A read publishes its value unless a read that started later has
// published one, and it sets the state unless a read that started later has settled.
export class LatestRead<T> {
  value: T | null = null;
  state: "idle" | "loading" | "ready" | "failed" = "idle"; // a failure stands until a read succeeds
  private started = 0;
  private settled = 0;
  private published = 0;

  get waiting() { return this.value === null && this.state !== "failed"; }

  // `wanted` says, once the read is done, whether its answer still fits what the view asks for.
  async run(read: () => Promise<T>, wanted = () => true) {
    const id = ++this.started;
    if (this.state !== "failed") this.state = "loading";
    const result = await read().then((value) => ({ value }), () => null);
    if (!wanted()) return false;
    const latest = id > this.settled;
    if (latest) {
      this.settled = id;
      this.state = !result ? "failed" : id === this.started ? "ready" : "loading";
    }
    if (!result || id < this.published) return latest;
    this.published = id;
    this.value = result.value;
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
  private since = 0;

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
    this.since = since;
    return this.history.run(async () => {
      const response = await fetch(`/api/activity?since=${since}`);
      if (!response.ok) throw new Error("Could not load file activity.");
      const data: ActivityExtras = await response.json();
      return { since, loaded: Date.now(), data };
    }, () => since <= this.since); // a shorter range cannot stand in for the selected one
  }
}

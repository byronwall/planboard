/// <reference lib="webworker" />
// The live demo's server: answers the client's /api requests from data.json. Anything that would write, send or start
// something is refused; nothing leaves the browser.
import { demoKey } from "./key.ts";

declare const self: ServiceWorkerGlobalScope;
export type Recording = {
  now: number;
  links: Record<string, unknown>;
  responses: Record<string, { type: string; status: number; body: string; base64?: boolean }>;
};

const BUILD = "__BUILD__";
const READ_ONLY = "This demo is read-only: nothing is saved or sent. Run Planboard locally to use it.";
let recording: Promise<Recording> | null = null;
const load = (): Promise<Recording> => recording ||= fetch(new URL(`data.json?${BUILD}`, self.location.href)).then((response) => {
  if (!response.ok) throw new Error(`data.json: ${response.status}`);
  return response.json();
}).catch((error) => { recording = null; throw error; });

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
// A hard reload leaves the page uncontrolled; it asks to be claimed again.
self.addEventListener("message", (event) => { if (event.data === "claim") event.waitUntil(self.clients.claim()); });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

async function answer(request: Request) {
  const url = new URL(request.url);
  if (request.method === "POST" && url.pathname === "/api/nav-log") return json({ ok: true, written: 0 });
  const data = await load();
  if (url.pathname === "/api/demo") return json({ build: BUILD, now: data.now });
  if (request.method === "POST") {
    // The two POSTs every page sends only to read.
    if (url.pathname === "/api/link-metadata") {
      const { keys = [] }: { keys?: string[] } = await request.json();
      return json({ metadata: Object.fromEntries(keys.filter((key) => data.links[key]).map((key) => [key, data.links[key]])), pending: [] });
    }
    if (url.pathname === "/api/code/line-counts") return json({ before: {}, after: {} });
    return json({ error: READ_ONLY }, 403);
  }
  let key = demoKey(request.url);
  if (!data.responses[key]) { url.searchParams.delete("panels"); key = demoKey(url.href); }
  const hit = data.responses[key];
  if (!hit) return json({ error: "This view is not part of the recorded demo." }, 404);
  const body = hit.base64 ? Uint8Array.from(atob(hit.body), (char) => char.charCodeAt(0)) : hit.body;
  return new Response(body, { status: hit.status, headers: { "content-type": hit.type } });
}

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin === self.location.origin && url.pathname.startsWith("/api/")) event.respondWith(answer(event.request).catch((error) => json({ error: error.message }, 500)));
});

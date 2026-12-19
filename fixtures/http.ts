import assert from "node:assert/strict";
import { IncomingMessage, ServerResponse, type IncomingHttpHeaders } from "node:http";
import { Socket } from "node:net";
import type { handleRequest } from "../server.ts";

// Exercise the route and its actual HTTP headers without opening a listening port.
export async function requestJson(handle: typeof handleRequest, url: string, headers: IncomingHttpHeaders, payload?: object) {
  const request = new IncomingMessage(new Socket());
  request.url = url;
  request.method = payload ? "POST" : "GET";
  request.headers = headers;
  if (payload) request.push(Buffer.from(JSON.stringify(payload)));
  request.push(null);
  const response = new ServerResponse(request);
  let text: string | undefined;
  response.end = (chunk?: unknown) => {
    assert.ok(typeof chunk === "string");
    text = chunk;
    response.emit("finish");
    return response;
  };
  await handle(request, response);
  assert.ok(text);
  const body: Record<string, unknown> = JSON.parse(text);
  assert.ok(body && typeof body === "object" && !Array.isArray(body));
  return { status: response.statusCode, body };
}

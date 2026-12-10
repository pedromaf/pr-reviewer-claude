import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { localRequestsOnly } from "../src/server/localOnly.ts";

const PORT = 4319;
const HOST = `127.0.0.1:${PORT}`;
const ORIGIN = `http://${HOST}`;

function app(): { hono: Hono; calls: string[] } {
  const calls: string[] = [];
  const hono = new Hono();
  hono.use("*", localRequestsOnly(PORT));
  hono.all("*", (c) => {
    calls.push(`${c.req.method} ${c.req.path}`);
    return c.text("ok");
  });
  return { hono, calls };
}

async function send(path: string, method: string, headers: Record<string, string>) {
  const { hono, calls } = app();
  const response = await hono.request(path, { method, headers });
  return { status: response.status, reached: calls.length > 0 };
}

describe("localRequestsOnly", () => {
  it("serves the app's own page and its same-origin API calls", async () => {
    expect(await send("/", "GET", { host: HOST, "sec-fetch-site": "none", "sec-fetch-mode": "navigate" })).toEqual({ status: 200, reached: true });
    expect(await send("/api/queue", "GET", { host: HOST, "sec-fetch-site": "same-origin" })).toEqual({ status: 200, reached: true });
    expect(await send("/api/pull-requests/1/2/merge", "POST", { host: HOST, origin: ORIGIN, "sec-fetch-site": "same-origin" })).toEqual({ status: 200, reached: true });
  });

  it("accepts localhost as well as 127.0.0.1", async () => {
    const result = await send("/api/quit", "POST", { host: `localhost:${PORT}`, origin: `http://localhost:${PORT}`, "sec-fetch-site": "same-origin" });

    expect(result).toEqual({ status: 200, reached: true });
  });

  it("lets local programs without browser headers through, like the launcher and the stop script", async () => {
    expect(await send("/api/quit", "POST", { host: HOST })).toEqual({ status: 200, reached: true });
    expect(await send("/api/health", "GET", { host: HOST })).toEqual({ status: 200, reached: true });
  });

  it("refuses a request addressed to another host name, which is how DNS rebinding reaches the server", async () => {
    for (const host of ["attacker.example:4319", "127.0.0.1:80", "127.0.0.1", "localhost.attacker.example:4319"]) {
      expect(await send("/api/connections", "GET", { host, "sec-fetch-site": "same-origin" })).toEqual({ status: 403, reached: false });
    }
  });

  it("refuses a request with no host at all", async () => {
    expect(await send("/api/connections", "GET", {})).toEqual({ status: 403, reached: false });
  });

  it("refuses an action sent by another site, even as a simple request the browser sends without asking", async () => {
    const forms = [
      { origin: "https://attacker.example", "sec-fetch-site": "cross-site" },
      { origin: "http://localhost:5173", "sec-fetch-site": "same-site" },
      { origin: "null", "sec-fetch-site": "cross-site" },
    ];
    for (const headers of forms) {
      expect(await send("/api/pull-requests/1/2/merge", "POST", { host: HOST, ...headers })).toEqual({ status: 403, reached: false });
    }
  });

  it("refuses an action whose origin is foreign even when the browser sends no fetch metadata", async () => {
    for (const origin of ["https://attacker.example", "http://localhost:5173", "null"]) {
      expect(await send("/api/quit", "POST", { host: HOST, origin })).toEqual({ status: 403, reached: false });
    }
  });

  it("refuses other sites reading the API, including from another local port", async () => {
    for (const site of ["cross-site", "same-site"]) {
      expect(await send("/api/events", "GET", { host: HOST, "sec-fetch-site": site })).toEqual({ status: 403, reached: false });
      expect(await send("/api/events", "GET", { host: HOST, "sec-fetch-site": site, "sec-fetch-mode": "navigate" })).toEqual({ status: 403, reached: false });
    }
  });

  it("still opens the page when another site links to it, since a navigation cannot act or read", async () => {
    const result = await send("/", "GET", { host: HOST, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" });

    expect(result).toEqual({ status: 200, reached: true });
  });

  it("does not treat a cross-site POST as a page navigation", async () => {
    const result = await send("/", "POST", { host: HOST, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" });

    expect(result).toEqual({ status: 403, reached: false });
  });
});

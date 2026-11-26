import { Hono } from "hono";
import { describe, expect, it } from "vitest";

import { cacheHeaders, IMMUTABLE, REVALIDATE } from "../src/server/caching.ts";

function app(): Hono {
  const hono = new Hono();
  hono.use("/*", cacheHeaders());
  hono.get("/*", (c) => c.text("content"));
  return hono;
}

describe("cacheHeaders", () => {
  it("makes the page revalidate, so a new build is picked up without a hard refresh", async () => {
    const response = await app().request("/");

    expect(response.headers.get("cache-control")).toBe(REVALIDATE);
  });

  it("lets a hashed asset be cached forever, because its name changes when it does", async () => {
    const response = await app().request("/assets/index-abc123.js");

    expect(response.headers.get("cache-control")).toBe(IMMUTABLE);
  });

  it("does not hand the long cache to anything outside assets", async () => {
    for (const path of ["/index.html", "/favicon.ico", "/assetsnot/x.js", "/"]) {
      const response = await app().request(path);
      expect(response.headers.get("cache-control")).toBe(REVALIDATE);
    }
  });
});

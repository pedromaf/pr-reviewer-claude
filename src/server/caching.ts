import type { MiddlewareHandler } from "hono";

export const IMMUTABLE = "public, max-age=31536000, immutable";
export const REVALIDATE = "no-cache, must-revalidate";

export function cacheHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    c.header("Cache-Control", c.req.path.startsWith("/assets/") ? IMMUTABLE : REVALIDATE);
  };
}

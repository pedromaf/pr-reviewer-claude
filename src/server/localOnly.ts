import type { MiddlewareHandler } from "hono";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const TRUSTED_SITES = new Set(["same-origin", "none"]);

export function localRequestsOnly(port: number): MiddlewareHandler {
  const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = new Set([...hosts].map((host) => `http://${host}`));

  return async (c, next) => {
    const host = c.req.header("host")?.toLowerCase();
    if (host === undefined || !hosts.has(host)) return c.text("Forbidden", 403);

    const safe = SAFE_METHODS.has(c.req.method);
    const site = c.req.header("sec-fetch-site");
    const pageNavigation = safe && c.req.header("sec-fetch-mode") === "navigate" && !c.req.path.startsWith("/api/");
    if (site !== undefined && !TRUSTED_SITES.has(site) && !pageNavigation) return c.text("Forbidden", 403);

    const origin = c.req.header("origin");
    if (!safe && origin !== undefined && !origins.has(origin.toLowerCase())) return c.text("Forbidden", 403);

    await next();
  };
}

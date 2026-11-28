// Smaller responses for a board opened over a network: the web app's scripts and large JSON.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const TYPES = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".json": "application/json; charset=utf-8" };
// Files in assets/ carry a hash of their content in the name, so a browser may keep them for good.
export const ASSET_CACHE = "public, max-age=31536000, immutable";

const takesGzip = (req) => /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));

/**
 * Serves /assets/<name>.js, .css, .svg and .json gzipped. Each file is compressed on its first
 * request and kept in memory. Everything else falls through to the static file handler.
 */
export function gzipAssets(webDir) {
  const cache = new Map();
  return (req, res, next) => {
    const match = /^\/assets\/([\w.-]+)$/.exec(req.path);
    const type = match ? TYPES[path.extname(match[1])] : null;
    if (!type || (req.method !== "GET" && req.method !== "HEAD") || !takesGzip(req)) return next();
    let body = cache.get(match[1]);
    if (!body) {
      try {
        body = zlib.gzipSync(fs.readFileSync(path.join(webDir, "assets", match[1])), { level: 9 });
      } catch {
        return next();
      }
      cache.set(match[1], body);
    }
    res.set({ "Content-Type": type, "Content-Encoding": "gzip", "Content-Length": body.length, Vary: "Accept-Encoding", "Cache-Control": ASSET_CACHE });
    return req.method === "HEAD" ? res.end() : res.end(body);
  };
}

/** res.json for a body that can be megabytes, such as the icon libraries. */
export function sendJson(req, res, value) {
  const text = JSON.stringify(value);
  if (text.length < 4096 || !takesGzip(req)) return res.type("json").send(text);
  return zlib.gzip(text, (error, body) => {
    if (error) return res.type("json").send(text);
    res.set({ "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
    return res.type("json").send(body);
  });
}

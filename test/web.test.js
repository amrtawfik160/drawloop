import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import { ASSET_CACHE, gzipAssets, sendJson } from "../src/server/compress.js";
import { patchElementCache } from "../web/patch-excalidraw.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const webDir = fs.mkdtempSync(path.join(os.tmpdir(), "drawloop-web-"));
after(() => fs.rmSync(webDir, { recursive: true, force: true }));

test("the element cache patch fits the installed Excalidraw", () => {
  const dir = path.join(root, "node_modules", "@excalidraw", "excalidraw", "dist", "prod");
  const chunks = fs.readdirSync(dir).filter((name) => name.endsWith(".js")).map((name) => fs.readFileSync(path.join(dir, name), "utf8"));
  const chunk = chunks.find((code) => code.includes("boundTextCanvas:"));
  assert.ok(chunk, "Excalidraw's build has an element cache");
  const patched = patchElementCache(chunk);
  // One canvas is made for the element. The second is made only inside the branch for a rotated arrow.
  const from = patched.indexOf(".angle){");
  const cache = patched.slice(patched.lastIndexOf('document.createElement("canvas")', from - 400), patched.indexOf("boundTextCanvas:", from));
  assert.equal(cache.split('document.createElement("canvas")').length - 1, 2);
  assert.match(cache, /\.angle\)\{[\w$]+=document\.createElement\("canvas"\)/);
  assert.match(cache, /\}else\{[\w$]+\.setTransform\(1,0,0,1,0,0\)/);
  assert.doesNotThrow(() => new Function(`return ()=>{${cache.slice(cache.indexOf(";") + 1, cache.lastIndexOf("return{"))}}`));
});

test("the patch refuses a build it does not recognise", () => {
  assert.throws(() => patchElementCache("const boundTextCanvas = makeCanvas();"), /no longer matches/);
});

const serve = async (app) => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((resolve) => server.close(resolve)) };
};

test("scripts are served gzipped and kept by the browser, and only from assets", async () => {
  fs.mkdirSync(path.join(webDir, "assets"));
  const script = `console.log(${JSON.stringify("x".repeat(5000))});`;
  fs.writeFileSync(path.join(webDir, "assets", "index-abc123.js"), script);
  fs.writeFileSync(path.join(webDir, "secret.js"), "nope");
  const app = express();
  app.use(gzipAssets(webDir));
  app.use((_req, res) => res.status(404).end());
  const { base, close } = await serve(app);
  try {
    const packed = await fetch(`${base}/assets/index-abc123.js`);
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.equal(packed.headers.get("cache-control"), ASSET_CACHE);
    assert.ok(Number(packed.headers.get("content-length")) < script.length / 10);
    assert.equal(await packed.text(), script);
    const plain = await fetch(`${base}/assets/index-abc123.js`, { headers: { "accept-encoding": "identity" } });
    assert.equal(plain.status, 404, "a client that takes no gzip falls through to the static handler");
    assert.equal((await fetch(`${base}/assets/..%2Fsecret.js`)).status, 404);
    assert.equal((await fetch(`${base}/assets/missing.js`)).status, 404);
  } finally {
    await close();
  }
});

test("large JSON is gzipped and small JSON is sent as it is", async () => {
  const big = { libraryItems: Array.from({ length: 400 }, (_item, i) => ({ id: `item-${i}`, elements: [{ type: "rectangle", x: i, y: i }] })) };
  const app = express();
  app.get("/big", (req, res) => sendJson(req, res, big));
  app.get("/small", (req, res) => sendJson(req, res, { ok: true }));
  const { base, close } = await serve(app);
  try {
    const packed = await fetch(`${base}/big`);
    assert.equal(packed.headers.get("content-encoding"), "gzip");
    assert.deepEqual(await packed.json(), big);
    const small = await fetch(`${base}/small`);
    assert.equal(small.headers.get("content-encoding"), null);
    assert.deepEqual(await small.json(), { ok: true });
  } finally {
    await close();
  }
});

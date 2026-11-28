// Getting a board out of drawloop: a self-contained HTML page, a link that opens in Excalidraw,
// and a public page on a third-party host. The last two send the drawing to another service,
// so they run only when the user or the agent asks for exactly that.
import { randomBytes, webcrypto } from "node:crypto";
import { deflateSync, inflateSync } from "node:zlib";

const EXCALIDRAW_UPLOAD_URL = () => process.env.DRAWLOOP_EXCALIDRAW_UPLOAD_URL || "https://json.excalidraw.com/api/v2/post/";
const EXCALIDRAW_BASE_URL = () => (process.env.DRAWLOOP_EXCALIDRAW_URL || "https://excalidraw.com").replace(/\/+$/, "");
const PAGE_API_URL = () => (process.env.DRAWLOOP_PAGE_API_URL || "https://api.ht-ml.app").replace(/\/+$/, "");

const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// ---- a link that opens in Excalidraw ---------------------------------------

/** Excalidraw's own framing for share payloads: a version, then each chunk with its length. */
function concatBuffers(...chunks) {
  const out = new Uint8Array(4 + chunks.reduce((total, chunk) => total + 4 + chunk.length, 0));
  const view = new DataView(out.buffer);
  view.setUint32(0, 1);
  let offset = 4;
  for (const chunk of chunks) {
    view.setUint32(offset, chunk.length);
    out.set(chunk, offset + 4);
    offset += 4 + chunk.length;
  }
  return out;
}

function splitBuffers(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const chunks = [];
  for (let offset = 4; offset < buffer.length; ) {
    const length = view.getUint32(offset);
    chunks.push(buffer.subarray(offset + 4, offset + 4 + length));
    offset += 4 + length;
  }
  return chunks;
}

/**
 * Compress and encrypt a scene the way excalidraw.com expects. The key never leaves this machine
 * except inside the link's fragment, which browsers do not send to any server.
 * (The format follows yctimlin/mcp_excalidraw's implementation of Excalidraw's share protocol.)
 */
export async function encryptScene(scene) {
  const text = new TextEncoder();
  const inner = concatBuffers(text.encode("{}"), text.encode(JSON.stringify(scene)));
  const key = await webcrypto.subtle.generateKey({ name: "AES-GCM", length: 128 }, true, ["encrypt", "decrypt"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const cipher = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, deflateSync(Buffer.from(inner))));
  const meta = text.encode(JSON.stringify({ version: 2, compression: "pako@1", encryption: "AES-GCM" }));
  return { payload: concatBuffers(meta, iv, cipher), key: (await webcrypto.subtle.exportKey("jwk", key)).k };
}

/** The reverse of encryptScene. drawloop only needs it to prove the format in tests. */
export async function decryptScene(payload, k) {
  const [, iv, cipher] = splitBuffers(payload);
  const key = await webcrypto.subtle.importKey("jwk", { k, kty: "oct", alg: "A128GCM", ext: true, key_ops: ["decrypt"] }, { name: "AES-GCM", length: 128 }, false, ["decrypt"]);
  const plain = inflateSync(Buffer.from(await webcrypto.subtle.decrypt({ name: "AES-GCM", iv }, key, cipher)));
  return JSON.parse(new TextDecoder().decode(splitBuffers(plain)[1]));
}

/** Upload an encrypted copy of the scene and return a link that opens it in Excalidraw. */
export async function excalidrawLink(scene) {
  if (!scene.elements.length) throw new Error("the board is empty, so there is nothing to share");
  const { payload, key } = await encryptScene({ ...scene, files: {} });
  const response = await fetch(EXCALIDRAW_UPLOAD_URL(), { method: "POST", body: Buffer.from(payload), signal: AbortSignal.timeout(30000) });
  if (!response.ok) throw new Error(`${new URL(EXCALIDRAW_UPLOAD_URL()).host} refused the upload (HTTP ${response.status})`);
  const { id } = await response.json();
  if (!id) throw new Error("the upload was accepted but no id came back");
  return `${EXCALIDRAW_BASE_URL()}/#json=${id},${key}`;
}

// ---- a self-contained page -------------------------------------------------

const GEOMETRY = /\b(transform|d|points|x|y|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|viewBox|stroke-dasharray|stroke-dashoffset)="([^"]*)"/g;

/**
 * Round the drawing's coordinates to two decimals. Excalidraw writes them with 14 or more, which
 * triples the file size, and a host's content scanner reads such digit runs as card numbers and
 * refuses the page. Only geometry attributes are touched, never text or embedded fonts.
 */
export function tidySvg(svg) {
  return String(svg).replace(GEOMETRY, (_all, name, value) => `${name}="${value.replace(/-?\d+\.\d{3,}/g, (n) => String(Math.round(Number(n) * 100) / 100))}"`);
}

/**
 * One HTML file that shows the drawing with pan and zoom and needs nothing else: the drawing is
 * inline SVG with its fonts embedded, and each HTML card is a sandboxed frame placed over it.
 */
export function buildHtmlPage({ title, svg, width, height, cards = [], background = "#ffffff" }) {
  const frames = cards
    .map(
      (card) =>
        `<iframe sandbox="allow-scripts" loading="lazy" title="Embedded card" style="left:${card.x}px;top:${card.y}px;width:${card.width}px;height:${card.height}px" srcdoc="${escapeHtml(card.html ?? "")}"></iframe>`,
    )
    .join("");
  svg = tidySvg(svg);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="drawloop">
<title>${escapeHtml(title)}</title>
<style>
  html, body { height: 100%; margin: 0; }
  body { background: ${escapeHtml(background)}; color: #1b1b1f; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; overflow: hidden; }
  #view { position: fixed; inset: 0; overflow: hidden; cursor: grab; touch-action: none; }
  #view.dragging { cursor: grabbing; }
  #stage { position: absolute; left: 0; top: 0; width: ${width}px; height: ${height}px; transform-origin: 0 0; }
  #stage > svg { display: block; width: 100%; height: 100%; }
  #stage > iframe { position: absolute; border: 0; border-radius: 10px; background: #fff; }
  .bar { position: fixed; display: flex; align-items: center; gap: 2px; padding: 4px; border-radius: 10px; background: #fff; box-shadow: 0 1px 4px rgb(0 0 0 / .1), 0 6px 20px rgb(0 0 0 / .1); }
  #title { top: 12px; left: 12px; max-width: calc(100% - 24px); padding: 8px 14px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #zoom { bottom: 12px; left: 12px; }
  #zoom button { min-width: 36px; height: 34px; padding: 0 10px; border: 0; border-radius: 7px; background: none; color: inherit; font: inherit; cursor: pointer; }
  #zoom button:hover { background: #f1f0ff; }
  #zoom button:focus-visible { outline: 2px solid #6965db; outline-offset: 1px; }
  @media (prefers-color-scheme: dark) {
    body { background: #121212; color: #e6e6ec; }
    #stage > svg { filter: invert(93%) hue-rotate(180deg); }
    .bar { background: #232329; }
    #zoom button:hover { background: #35345a; }
  }
</style>
</head>
<body>
<div id="view" aria-label="Diagram. Drag to move, pinch or use the buttons to zoom.">
  <div id="stage">${svg}${frames}</div>
</div>
<div class="bar" id="title">${escapeHtml(title)}</div>
<div class="bar" id="zoom">
  <button type="button" data-zoom="0.8" aria-label="Zoom out">−</button>
  <button type="button" id="level" aria-label="Fit the drawing to the window">100%</button>
  <button type="button" data-zoom="1.25" aria-label="Zoom in">+</button>
</div>
<script>
(() => {
  const view = document.getElementById("view");
  const stage = document.getElementById("stage");
  const level = document.getElementById("level");
  const size = { w: ${width}, h: ${height} };
  let x = 0, y = 0, k = 1;
  const apply = () => { stage.style.transform = "translate(" + x + "px," + y + "px) scale(" + k + ")"; level.textContent = Math.round(k * 100) + "%"; };
  const fit = () => {
    k = Math.min((innerWidth - 32) / size.w, (innerHeight - 110) / size.h, 1.5);
    x = (innerWidth - size.w * k) / 2; y = Math.max(56, (innerHeight - size.h * k) / 2);
    apply();
  };
  const zoomAt = (factor, cx, cy) => {
    const next = Math.min(8, Math.max(0.05, k * factor));
    x = cx - (cx - x) * (next / k); y = cy - (cy - y) * (next / k); k = next;
    apply();
  };
  const pointers = new Map();
  let pinch = 0;
  view.addEventListener("pointerdown", (e) => { view.setPointerCapture(e.pointerId); pointers.set(e.pointerId, e); view.classList.add("dragging"); });
  view.addEventListener("pointermove", (e) => {
    const before = pointers.get(e.pointerId);
    if (!before) return;
    pointers.set(e.pointerId, e);
    if (pointers.size === 1) { x += e.clientX - before.clientX; y += e.clientY - before.clientY; apply(); return; }
    const [a, b] = [...pointers.values()];
    const distance = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    if (pinch) zoomAt(distance / pinch, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    pinch = distance;
  });
  const release = (e) => { pointers.delete(e.pointerId); pinch = 0; if (!pointers.size) view.classList.remove("dragging"); };
  view.addEventListener("pointerup", release);
  view.addEventListener("pointercancel", release);
  view.addEventListener("wheel", (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    else { x -= e.deltaX; y -= e.deltaY; apply(); }
  }, { passive: false });
  for (const button of document.querySelectorAll("[data-zoom]")) button.addEventListener("click", () => zoomAt(Number(button.dataset.zoom), innerWidth / 2, innerHeight / 2));
  level.addEventListener("click", fit);
  addEventListener("keydown", (e) => { if (e.key === "+" || e.key === "=") zoomAt(1.25, innerWidth / 2, innerHeight / 2); else if (e.key === "-") zoomAt(0.8, innerWidth / 2, innerHeight / 2); else if (e.key === "0") fit(); });
  addEventListener("resize", fit);
  fit();
})();
</script>
</body>
</html>
`;
}

// ---- a public page on a third-party host -----------------------------------

async function pageRequest(method, path, body, bearer) {
  const response = await fetch(`${PAGE_API_URL()}${path}`, {
    method,
    headers: { "content-type": "application/json", ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(45000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const why = typeof result.detail === "string" ? result.detail : result.error;
    throw new Error(`${new URL(PAGE_API_URL()).host} refused the page (HTTP ${response.status}${why ? `: ${why}` : ""})`);
  }
  return result;
}

/**
 * Publish the page, or replace one published before. The host returns an update key once, and
 * that key is the only way to change or lock the page later, so the caller must keep it.
 */
export async function publishPage(html, { password, previous } = {}) {
  const body = { html_content: html, ...(password ? { password } : {}) };
  if (previous?.site_id && previous?.update_key) {
    const result = await pageRequest("PUT", `/v1/sites/${encodeURIComponent(previous.site_id)}`, body, previous.update_key);
    return { url: result.url ?? previous.url, site_id: previous.site_id, update_key: previous.update_key };
  }
  const result = await pageRequest("POST", "/v1/sites", body, process.env.DRAWLOOP_PAGE_API_TOKEN);
  if (!result.url || !result.update_key) throw new Error("the host accepted the page but did not return its address and update key");
  return { url: result.url, site_id: result.site_id, update_key: result.update_key };
}

/**
 * The host has no delete. Taking a page down means replacing it with an empty notice and
 * locking it behind a password that is thrown away.
 */
export async function unpublishPage(previous) {
  const placeholder = "<!doctype html><meta charset=utf-8><title>Removed</title><p style=\"font:16px system-ui;margin:3rem\">This page was removed by its author.</p>";
  await pageRequest("PUT", `/v1/sites/${encodeURIComponent(previous.site_id)}`, { html_content: placeholder, password: randomBytes(24).toString("base64url") }, previous.update_key);
}

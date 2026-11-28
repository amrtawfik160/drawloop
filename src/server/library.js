// Icon libraries from the public Excalidraw collection at libraries.excalidraw.com.
// drawloop ships none of them. A library is downloaded when the agent or the user asks for it,
// and kept under ~/.drawloop/libraries. The only data sent out is the library's name in the URL.
import fs from "node:fs";
import path from "node:path";
import { catalogFor, topicLibraries } from "./catalog.js";
import { homeDir } from "./persist.js";
import { measureText, randomId, randomInt } from "./skeleton.js";

const INDEX_URL = "https://libraries.excalidraw.com/libraries.json";
const STATS_URL = "https://libraries.excalidraw.com/stats.json";
const FILE_URL = "https://libraries.excalidraw.com/libraries/";
const INDEX_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_LIBRARY_BYTES = 20 * 1024 * 1024;
const LIBRARY_ID = /^[\w.-]+\/[\w.-]+$/;
export const DEFAULT_ICON_SIZE = 72;

const librariesDir = () => path.join(homeDir(), "libraries");
const fileFor = (id) => path.join(librariesDir(), `${id.replace("/", "__")}.excalidrawlib`);
const squash = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const lower = (text) => squash(text).toLowerCase();

/** A library's id is its path in the collection without the extension: "author/library-name". */
const idOf = (entry) => String(entry.source ?? "").replace(/\.excalidrawlib$/i, "");

async function fetchWithLimit(url, maxBytes, timeoutMs = 30000) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), headers: { "user-agent": "drawloop" } });
  if (!response.ok) throw new Error(`HTTP ${response.status} from ${new URL(url).host}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > maxBytes) throw new Error(`the download is larger than ${Math.round(maxBytes / 1024 / 1024)} MB`);
  return bytes.toString("utf8");
}

/** The collection's index, cached for a week. A stale copy is used when the network is down. */
export async function loadIndex() {
  const cache = path.join(librariesDir(), "index.json");
  let cached = null;
  try {
    cached = JSON.parse(fs.readFileSync(cache, "utf8"));
  } catch {
    cached = null;
  }
  if (cached && Date.now() - cached.fetchedAt < INDEX_MAX_AGE_MS) return cached.libraries;
  try {
    const libraries = JSON.parse(await fetchWithLimit(INDEX_URL, 5 * 1024 * 1024, 20000));
    if (!Array.isArray(libraries)) throw new Error("unexpected index format");
    // Download counts rank search results. The index is still good without them.
    const stats = await fetchWithLimit(STATS_URL, 1024 * 1024, 10000).then(JSON.parse).catch(() => ({}));
    for (const entry of libraries) entry.downloads = stats[idOf(entry).replace("/", "-")]?.total ?? 0;
    fs.mkdirSync(librariesDir(), { recursive: true });
    fs.writeFileSync(cache, JSON.stringify({ fetchedAt: Date.now(), libraries }));
    return libraries;
  } catch (error) {
    if (cached) return cached.libraries;
    throw new Error(`could not reach libraries.excalidraw.com (${error.message})`);
  }
}

// ---- installed libraries -------------------------------------------------

const parsed = new Map();

function bounds(elements) {
  const box = (el) => {
    if (el.points?.length) {
      const xs = el.points.map((p) => p[0]);
      const ys = el.points.map((p) => p[1]);
      return [el.x + Math.min(...xs), el.y + Math.min(...ys), el.x + Math.max(...xs), el.y + Math.max(...ys)];
    }
    return [el.x, el.y, el.x + (el.width || 0), el.y + (el.height || 0)];
  };
  const boxes = elements.map(box);
  const minX = Math.min(...boxes.map((b) => b[0]));
  const minY = Math.min(...boxes.map((b) => b[1]));
  return { x: minX, y: minY, width: Math.max(1, Math.max(...boxes.map((b) => b[2])) - minX), height: Math.max(1, Math.max(...boxes.map((b) => b[3])) - minY) };
}

/**
 * The items of a library file. Version 2 files name their items. Version 1 files do not, so an
 * item is named after its largest text, or "item N" when it has none.
 */
export function parseLibrary(json) {
  const raw = Array.isArray(json?.libraryItems) ? json.libraryItems : Array.isArray(json?.library) ? json.library : null;
  if (!raw) throw new Error("this is not an Excalidraw library file");
  const seen = new Map();
  const items = [];
  raw.forEach((entry, index) => {
    const elements = (Array.isArray(entry) ? entry : entry?.elements ?? []).filter((el) => el && typeof el.type === "string" && !el.isDeleted && el.type !== "image");
    if (!elements.length) return;
    let name = squash(Array.isArray(entry) ? "" : entry?.name);
    if (!name) {
      const title = elements
        .filter((el) => el.type === "text" && /[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(el.text ?? ""))
        .sort((a, b) => (b.fontSize ?? 0) - (a.fontSize ?? 0))[0];
      name = title ? squash(title.text) : `item ${index + 1}`;
    }
    name = name.slice(0, 80);
    const count = (seen.get(lower(name)) ?? 0) + 1;
    seen.set(lower(name), count);
    items.push({ name: count > 1 ? `${name} ${count}` : name, elements, box: bounds(elements) });
  });
  return items;
}

function loadInstalled(id) {
  const file = fileFor(id);
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = parsed.get(id);
  if (hit && hit.mtime === stat.mtimeMs) return hit.items;
  const items = parseLibrary(JSON.parse(fs.readFileSync(file, "utf8")));
  parsed.set(id, { mtime: stat.mtimeMs, items });
  return items;
}

export function installedIds() {
  try {
    return fs
      .readdirSync(librariesDir())
      .filter((name) => name.endsWith(".excalidrawlib") && name.includes("__"))
      .map((name) => name.replace(/\.excalidrawlib$/, "").replace("__", "/"))
      .sort();
  } catch {
    return [];
  }
}

export function listInstalled() {
  return installedIds().map((id) => ({ id, items: loadInstalled(id)?.length ?? 0 }));
}

export function itemNames(id, query = "") {
  const items = loadInstalled(id);
  if (!items) throw new Error(`library "${id}" is not installed`);
  const words = lower(query).split(" ").filter(Boolean);
  return items.map((item) => item.name).filter((name) => words.every((word) => lower(name).includes(word)));
}

/** Download a library from the collection and keep it. Returns its id and item names. */
export async function installLibrary(wanted) {
  const index = await loadIndex();
  const key = lower(wanted).replace(/\.excalidrawlib$/, "");
  const entry =
    index.find((e) => lower(idOf(e)) === key) ??
    index.find((e) => lower(e.id) === key) ??
    index.find((e) => lower(e.name) === key) ??
    index.find((e) => lower(idOf(e)).endsWith(`/${key}`));
  if (!entry) throw new Error(`no library "${wanted}" in the collection. Search first and use the id from the result`);
  const id = idOf(entry);
  if (!LIBRARY_ID.test(id)) throw new Error(`the collection lists "${id}" under a name drawloop cannot store`);
  const text = await fetchWithLimit(FILE_URL + entry.source, MAX_LIBRARY_BYTES);
  const items = parseLibrary(JSON.parse(text));
  fs.mkdirSync(librariesDir(), { recursive: true });
  fs.writeFileSync(fileFor(id), text);
  parsed.delete(id);
  return { id, name: entry.name, by: (entry.authors ?? []).map((a) => a.name).join(", "), items: items.map((item) => item.name) };
}

/** Install every library the catalog lists for a topic. Returns one result per library. */
export async function installTopic(topic) {
  const ids = topicLibraries(topic);
  if (!ids) return null;
  const results = [];
  for (const id of ids) {
    try {
      const done = await installLibrary(id);
      results.push({ id: done.id, items: done.items.length });
    } catch (error) {
      results.push({ id, error: error.message });
    }
  }
  return results;
}

/** The curated libraries for a kind of diagram, with which ones are installed. */
export function topLibraries(query = "") {
  const installed = new Set(installedIds());
  return catalogFor(query).map((entry) => ({
    topic: entry.topic,
    use_for: entry.use_for,
    libraries: entry.libraries.map((lib) => ({ ...lib, installed: installed.has(lib.id) })),
  }));
}

/** Find libraries and installed icons by words. Icons that are ready to draw come first. */
export async function searchLibraries(query) {
  const words = lower(query).split(" ").filter(Boolean);
  if (!words.length) throw new Error("query is required");
  // A word matches at the start of a word, so "ecr" finds ECR and not "secret".
  const starts = words.map((word) => new RegExp(`(^|[^a-z0-9])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
  const matches = (text) => starts.every((pattern) => pattern.test(lower(text)));

  const ready = [];
  for (const id of installedIds()) {
    for (const item of loadInstalled(id) ?? []) if (matches(`${item.name} ${id}`)) ready.push(`${id}/${item.name}`);
  }
  // An item named exactly what was asked for comes first, then the shortest names.
  const wanted = lower(query);
  ready.sort((a, b) => {
    const [x, y] = [a, b].map((ref) => lower(ref.split("/").slice(2).join("/")));
    return Number(y === wanted) - Number(x === wanted) || Number(y.includes(wanted)) - Number(x.includes(wanted)) || x.length - y.length;
  });

  const index = await loadIndex();
  const installed = new Set(installedIds());
  const libraries = index
    .map((entry) => {
      const names = entry.itemNames ?? [];
      const hits = names.filter((name) => words.some((word) => lower(name).includes(word)));
      const inTitle = matches(`${entry.name} ${entry.description ?? ""}`);
      const score = (inTitle ? 10 : 0) + Math.min(hits.length, 9) + (words.some((word) => lower(entry.name).includes(word)) ? 3 : 0);
      return { entry, hits, score };
    })
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || (b.entry.downloads ?? 0) - (a.entry.downloads ?? 0))
    .slice(0, 8)
    .map(({ entry, hits }) => ({
      id: idOf(entry),
      name: entry.name,
      about: squash(entry.description).slice(0, 120),
      ...(entry.itemNames?.length ? { items: entry.itemNames.length } : {}),
      ...(hits.length ? { matching_items: hits.slice(0, 8) } : {}),
      installed: installed.has(idOf(entry)),
    }));
  return { ready_to_draw: ready.slice(0, 40), libraries };
}

/**
 * The library item an icon reference names. A reference is "author/library/item name", or just
 * the item name when only one installed library has an item called that.
 */
export function findIcon(ref) {
  const text = squash(ref);
  const parts = text.split("/");
  const ids = installedIds();
  if (parts.length >= 3 && ids.includes(`${parts[0]}/${parts[1]}`)) {
    const id = `${parts[0]}/${parts[1]}`;
    const wanted = lower(parts.slice(2).join("/"));
    const items = loadInstalled(id);
    const item = items.find((i) => lower(i.name) === wanted) ?? onlyOne(items.filter((i) => lower(i.name).includes(wanted)));
    if (item) return { ref: `${id}/${item.name}`, item };
    const close = items.filter((i) => wanted.split(" ").some((word) => word.length > 2 && lower(i.name).includes(word))).slice(0, 8);
    throw new Error(`library ${id} has no item "${parts.slice(2).join("/")}"${close.length ? `. Close: ${close.map((i) => i.name).join(", ")}` : ""}`);
  }
  if (parts.length >= 3) throw new Error(`library "${parts[0]}/${parts[1]}" is not installed. Run library with action install and id ${parts[0]}/${parts[1]}`);
  const found = [];
  for (const id of ids) for (const item of loadInstalled(id) ?? []) if (lower(item.name) === lower(text)) found.push({ ref: `${id}/${item.name}`, item });
  if (found.length === 1) return found[0];
  if (found.length > 1) throw new Error(`"${text}" is in several libraries. Use one of: ${found.map((f) => f.ref).join(", ")}`);
  throw new Error(`no installed library has an item "${text}". Run library with action search to find one`);
}

const onlyOne = (list) => (list.length === 1 ? list[0] : null);

/** Installed items in the shape Excalidraw's own Library panel takes, so the user can drag the same icons. */
export function panelItems(onlyId = null) {
  const out = [];
  for (const id of installedIds()) {
    if (onlyId && id !== onlyId) continue;
    (loadInstalled(id) ?? []).forEach((item, index) => {
      out.push({ id: `drawloop:${id}:${index}`, status: "published", created: 1, name: item.name, elements: item.elements });
    });
  }
  return out;
}

const userLibraryFile = () => path.join(homeDir(), "user-library.json");

/** What the user added to their Library panel by hand. Kept apart from installed libraries. */
export function readUserLibrary() {
  try {
    const items = JSON.parse(fs.readFileSync(userLibraryFile(), "utf8"));
    return Array.isArray(items) ? items : [];
  } catch {
    return [];
  }
}

export function writeUserLibrary(items) {
  const own = (Array.isArray(items) ? items : []).filter((item) => item && !String(item.id).startsWith("drawloop:"));
  fs.mkdirSync(homeDir(), { recursive: true });
  fs.writeFileSync(userLibraryFile(), JSON.stringify(own));
  return own.length;
}

/** How much room an icon takes once drawn: the scaled drawing, plus its label underneath. */
/**
 * The caption written under an icon. Many library drawings already show their own name as text,
 * and a caption whose first line repeats it reads twice, so that line is left out.
 */
export function iconCaption(item, label) {
  const plain = (value) => String(value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  const lines = (label == null ? "" : String(label)).split("\n");
  const shown = new Set(item.elements.filter((el) => el.type === "text").map((el) => plain(el.originalText ?? el.text)));
  if (shown.has(plain(lines[0]))) lines.shift();
  return lines.join("\n");
}

export function iconFootprint(item, size = DEFAULT_ICON_SIZE, label = "") {
  const scale = size / Math.max(item.box.width, item.box.height);
  const icon = { width: Math.round(item.box.width * scale), height: Math.round(item.box.height * scale) };
  const text = label ? measureText(label, 16, 5) : null;
  return {
    scale,
    icon,
    text,
    width: Math.max(icon.width, text?.width ?? 0),
    height: icon.height + (text ? text.height + 8 : 0),
  };
}

/**
 * Copies of a library item's elements, scaled and moved so the icon sits centered at the top of
 * the box at (x, y). Ids are new, and references between the elements follow them.
 */
export function instantiateIcon(item, { x, y, size = DEFAULT_ICON_SIZE, label = "" }) {
  const footprint = iconFootprint(item, size, label);
  const { scale } = footprint;
  const left = x + (footprint.width - footprint.icon.width) / 2;
  const ids = new Map(item.elements.map((el) => [el.id, randomId()]));
  const groups = new Map();
  const group = (id) => groups.get(id) ?? groups.set(id, randomId()).get(id);
  const now = Date.now();
  const rebind = (binding) => (binding && ids.has(binding.elementId) ? { ...binding, elementId: ids.get(binding.elementId) } : null);

  const elements = item.elements.map((source) => {
    const el = structuredClone(source);
    el.id = ids.get(source.id);
    el.x = left + (source.x - item.box.x) * scale;
    el.y = y + (source.y - item.box.y) * scale;
    el.width = (source.width || 0) * scale;
    el.height = (source.height || 0) * scale;
    if (Array.isArray(source.points)) el.points = source.points.map(([px, py, ...rest]) => [px * scale, py * scale, ...rest]);
    if (typeof source.fontSize === "number") el.fontSize = Math.max(4, source.fontSize * scale);
    // Thin strokes stay readable when a large drawing is scaled down to icon size.
    if (scale < 0.6 && (source.strokeWidth ?? 1) > 1) el.strokeWidth = Math.max(1, source.strokeWidth * Math.max(scale, 0.5));
    el.groupIds = (source.groupIds ?? []).map(group);
    el.boundElements = (source.boundElements ?? []).filter((b) => ids.has(b.id)).map((b) => ({ ...b, id: ids.get(b.id) }));
    if (!el.boundElements.length) el.boundElements = null;
    if (source.containerId) el.containerId = ids.get(source.containerId) ?? null;
    if ("startBinding" in source) el.startBinding = rebind(source.startBinding);
    if ("endBinding" in source) el.endBinding = rebind(source.endBinding);
    Object.assign(el, { frameId: null, index: null, isDeleted: false, link: null, locked: false, version: 1, versionNonce: randomInt(), updated: now });
    el.seed ??= randomInt();
    return el;
  });
  return { elements, footprint };
}

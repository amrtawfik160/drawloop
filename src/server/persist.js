import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function homeDir() {
  return process.env.DRAWLOOP_HOME || path.join(os.homedir(), ".drawloop");
}

export function attachmentsDir() {
  return path.join(homeDir(), "attachments");
}

export function defaultBoardFile() {
  return path.join(homeDir(), "default.excalidraw");
}

/** A board is its `.excalidraw` file. Two paths to the same file are one board. */
export function resolveBoardFile(file) {
  if (!file) return defaultBoardFile();
  let resolved = path.resolve(file);
  if (!/\.excalidraw(\.json)?$/i.test(resolved)) resolved += ".excalidraw";
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** A board's short id: the same file always gets the same key, and the key is what a board URL carries. */
export function boardKey(boardFile) {
  return createHash("sha1").update(boardFile).digest("hex").slice(0, 16);
}

function sidecarFile(boardFile) {
  return path.join(homeDir(), "state", `${boardKey(boardFile)}.json`);
}

/** The board file a key stands for, read from the sidecar written when the board was first opened. */
export function boardFileForKey(key) {
  if (!/^[a-f0-9]{16}$/.test(String(key))) return null;
  const file = path.join(homeDir(), "state", `${key}.json`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")).board ?? null;
  } catch {
    return null;
  }
}

/** Record a newly opened board, so its URL still resolves after the server restarts. */
export function rememberBoard(boardFile) {
  const file = sidecarFile(boardFile);
  if (!fs.existsSync(file)) writeJson(file, { board: boardFile, messages: [], baseline: null, checkpoints: {}, rounds: [] });
}

/** Which board an agent in this working directory opened last. */
function pointerFile(cwd) {
  return path.join(homeDir(), "current", `${createHash("sha1").update(cwd).digest("hex").slice(0, 16)}.txt`);
}

export function readCurrentBoard(cwd = process.cwd()) {
  try {
    return fs.readFileSync(pointerFile(cwd), "utf8").trim() || null;
  } catch {
    return null;
  }
}

export function writeCurrentBoard(boardFile, cwd = process.cwd()) {
  const file = pointerFile(cwd);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, boardFile);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`${file} is not valid JSON: ${error.message}`);
  }
}

function writeJson(file, value, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), mode ? { mode } : undefined);
  fs.renameSync(temp, file);
}

export function loadBoard(boardFile) {
  const scene = readJson(boardFile);
  const sidecar = readJson(sidecarFile(boardFile)) ?? {};
  return {
    elements: Array.isArray(scene?.elements) ? scene.elements : [],
    files: scene?.files ?? {},
    appState: scene?.appState ?? {},
    messages: sidecar.messages ?? [],
    baseline: sidecar.baseline ?? null,
    checkpoints: sidecar.checkpoints ?? {},
    rounds: sidecar.rounds ?? [],
    published: sidecar.published ?? null,
  };
}

/** The scene goes to the `.excalidraw` file. Chat, baseline and checkpoints stay out of the repo. */
export function saveBoard(boardFile, { elements, files, appState, messages, baseline, checkpoints, rounds = [], published = null }) {
  const used = new Set(elements.filter((el) => el.type === "image" && el.fileId).map((el) => el.fileId));
  writeJson(boardFile, {
    type: "excalidraw",
    version: 2,
    source: "drawloop",
    elements,
    appState: { gridSize: null, viewBackgroundColor: "#ffffff", ...appState },
    files: Object.fromEntries(Object.entries(files).filter(([id]) => used.has(id))),
  });
  // The sidecar can hold a published page's update key, so only the owner may read it.
  writeJson(sidecarFile(boardFile), { board: boardFile, messages, baseline, checkpoints, rounds, published }, 0o600);
}

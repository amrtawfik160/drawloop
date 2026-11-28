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

function sidecarFile(boardFile) {
  const hash = createHash("sha1").update(boardFile).digest("hex").slice(0, 16);
  return path.join(homeDir(), "state", `${hash}.json`);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new Error(`${file} is not valid JSON: ${error.message}`);
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2));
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
  };
}

/** The scene goes to the `.excalidraw` file. Chat, baseline and checkpoints stay out of the repo. */
export function saveBoard(boardFile, { elements, files, appState, messages, baseline, checkpoints, rounds = [] }) {
  const used = new Set(elements.filter((el) => el.type === "image" && el.fileId).map((el) => el.fileId));
  writeJson(boardFile, {
    type: "excalidraw",
    version: 2,
    source: "drawloop",
    elements,
    appState: { gridSize: null, viewBackgroundColor: "#ffffff", ...appState },
    files: Object.fromEntries(Object.entries(files).filter(([id]) => used.has(id))),
  });
  writeJson(sidecarFile(boardFile), { board: boardFile, messages, baseline, checkpoints, rounds });
}

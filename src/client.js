import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { homeDir } from "./server/persist.js";
import { DEFAULT_PORT } from "./server/index.js";

const BIN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../bin/drawloop.js");

export function serverPort() {
  return Number(process.env.DRAWLOOP_PORT) || DEFAULT_PORT;
}

export function baseUrl() {
  return `http://127.0.0.1:${serverPort()}`;
}

export class ToolError extends Error {
  constructor(message, nextStep) {
    super(message);
    this.nextStep = nextStep;
  }
}

export async function health() {
  try {
    const response = await fetch(`${baseUrl()}/health`, { signal: AbortSignal.timeout(1500) });
    const body = await response.json();
    return body.app === "drawloop" ? body : { foreign: true };
  } catch {
    return null;
  }
}

/** Start the board server in the background unless one already answers on the port. */
export async function ensureServer() {
  const running = await health();
  if (running?.foreign) throw new ToolError(`Port ${serverPort()} is used by another program.`, "Set DRAWLOOP_PORT to a free port.");
  if (running) return running;
  if (process.env.DRAWLOOP_NO_AUTOSTART === "1") {
    throw new ToolError("The drawloop server is not running.", "Start it with `drawloop serve`.");
  }
  fs.mkdirSync(homeDir(), { recursive: true });
  const log = fs.openSync(path.join(homeDir(), "server.log"), "a");
  const child = spawn(process.execPath, [BIN, "serve", "--port", String(serverPort())], {
    detached: true,
    stdio: ["ignore", log, log],
    env: process.env,
  });
  child.unref();
  for (let attempt = 0; attempt < 60; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    const started = await health();
    if (started && !started.foreign) return started;
  }
  throw new ToolError("The drawloop server did not start.", `Read ${path.join(homeDir(), "server.log")}.`);
}

export async function call(route, body = {}, { timeoutMs = 60000 } = {}) {
  await ensureServer();
  let response;
  try {
    response = await fetch(`${baseUrl()}${route}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new ToolError(`Could not reach the drawloop server: ${error.message}`);
  }
  const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
  if (!response.ok) throw new ToolError(result.error ?? `HTTP ${response.status}`, result.next_step);
  return result;
}

/** Open the board in the user's browser. Quietly does nothing on a machine with no display. */
export function openBrowser(url) {
  if (process.env.DRAWLOOP_NO_OPEN === "1") return false;
  const { platform } = process;
  if (platform === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return false;
  const [command, args] =
    platform === "darwin" ? ["open", [url]] : platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    const child = spawn(command, args, { detached: true, stdio: "ignore" });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

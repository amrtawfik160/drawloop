import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { Board } from "./board.js";
import { Conversation } from "./conversation.js";
import { describeBoard, lintBoard, lintIssues } from "./describe.js";
import { diffScenes, kindOf, labelOf, nameOf } from "./diff.js";
import { attachmentsDir, loadBoard, resolveBoardFile, saveBoard } from "./persist.js";
import { randomId } from "./skeleton.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_DIR = path.join(ROOT, "dist", "web");
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
export const DEFAULT_PORT = 4747;

const POLL_NEXT_STEP =
  "Apply this feedback with draw and erase. Then call poll again with reply set to one or two sentences for the user. The reply shows in the board's chat and poll keeps waiting for the next message.";

const ENDED_NEXT_STEP =
  "The user ended this board session. Stop polling. Tell them about any remaining work in your own conversation. Call poll again only when they ask you to return to the board.";
const ATTACHMENT_ID = /^[a-f0-9]{16}\.(png|jpg|webp)$/;
const KEEP_ROUNDS = 10;

/** The image type by its first bytes. The Content-Type header is not trusted. */
function imageType(bytes) {
  if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) return "png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

class HttpError extends Error {
  constructor(status, message, nextStep) {
    super(message);
    this.status = status;
    this.nextStep = nextStep;
  }
}

function allowedHosts() {
  const extra = (process.env.DRAWLOOP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return { any: extra.includes("*"), names: new Set(["localhost", "127.0.0.1", "[::1]", ...extra]) };
}

const hostname = (authority) => String(authority ?? "").toLowerCase().replace(/:\d+$/, "");

export async function startServer({ port = DEFAULT_PORT, host = "127.0.0.1", file } = {}) {
  const hosts = allowedHosts();
  const tabs = new Set();
  const requests = new Map();
  const state = { file: null, board: null, conversation: null, checkpoints: {}, appState: {}, selection: [], rounds: [], roundOpen: false };
  let saveTimer = null;
  let pendingTimer = null;
  let roundTimer = null;

  const publicUrl = () => process.env.DRAWLOOP_URL || `http://${host}:${server.address().port}/`;

  // ---- board lifecycle ----------------------------------------------------

  function save() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!state.board) return;
    saveBoard(state.file, {
      elements: state.board.list(),
      files: state.board.files,
      appState: state.appState,
      messages: state.conversation.messages,
      baseline: [...state.board.baseline.values()],
      checkpoints: state.checkpoints,
      rounds: state.rounds,
    });
  }

  function saveSoon() {
    saveTimer ??= setTimeout(() => {
      try {
        save();
      } catch (error) {
        console.error(`drawloop: could not save ${state.file}: ${error.message}`);
      }
    }, 400);
  }

  function pending() {
    const diff = diffScenes(state.board.baseline, state.board.elements);
    return { count: diff.count, summary: diff.summary.slice(0, 8) };
  }

  function pendingSoon() {
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(() => {
      broadcast({ type: "pending", ...pending() });
      broadcast({ type: "issues", issues: lintIssues(state.board.list()) });
    }, 250);
  }

  const roundsMeta = () => state.rounds.map((round) => ({ id: round.id, at: round.at, elements: round.elements.length, counts: round.counts ?? {} }));

  /**
   * Keep a copy of the board from before a burst of agent work, so the user can go back to it.
   * One burst is everything the agent does until it takes feedback again or goes quiet for a minute.
   */
  function beginRound() {
    clearTimeout(roundTimer);
    roundTimer = setTimeout(() => (state.roundOpen = false), 60000);
    roundTimer.unref?.();
    if (state.roundOpen) return;
    state.roundOpen = true;
    state.rounds.push({ id: randomId(), at: new Date().toISOString(), elements: structuredClone(state.board.list()), counts: {} });
    if (state.rounds.length > KEEP_ROUNDS) state.rounds.splice(0, state.rounds.length - KEEP_ROUNDS);
  }

  function openBoard(nextFile) {
    const resolved = resolveBoardFile(nextFile);
    if (state.file === resolved) return;
    if (state.board) {
      save();
      state.conversation.cancelWaiters();
    }
    const loaded = loadBoard(resolved);
    state.file = resolved;
    state.board = new Board(loaded);
    state.checkpoints = loaded.checkpoints;
    state.appState = loaded.appState;
    state.selection = [];
    state.rounds = loaded.rounds;
    state.roundOpen = false;
    state.conversation = new Conversation({
      messages: loaded.messages,
      onChange: (event) => {
        if (event.message) broadcast({ type: "message", message: event.message });
        if (event.presence) broadcast({ type: "presence", presence: state.conversation.presence });
        saveSoon();
      },
    });
    for (const tab of tabs) send(tab, initMessage());
  }

  function boardInfo() {
    return {
      file: state.file,
      url: publicUrl(),
      elements: state.board.list().length,
      tabs: tabs.size,
      presence: state.conversation.presence,
    };
  }

  function initMessage() {
    return {
      type: "init",
      board: { file: state.file, name: path.basename(state.file) },
      elements: state.board.all(),
      files: state.board.files,
      messages: state.conversation.messages,
      presence: state.conversation.presence,
      pending: pending(),
      issues: lintIssues(state.board.list()),
      rounds: roundsMeta(),
      ended: state.conversation.ended,
    };
  }

  // ---- browser tabs -------------------------------------------------------

  function send(tab, message) {
    if (tab.readyState === 1) tab.send(JSON.stringify(message));
  }

  function broadcast(message, except) {
    for (const tab of tabs) if (tab !== except) send(tab, message);
  }

  /** Ask an open tab to do work only Excalidraw can do: render a PNG, convert Mermaid, move the viewport. */
  function askTab(type, payload, timeoutMs = 20000) {
    const tab = [...tabs].reverse().find((t) => t.readyState === 1);
    if (!tab) {
      throw new HttpError(409, "No browser tab has the board open.", `Ask the user to open ${publicUrl()} and retry. look without image works with no tab.`);
    }
    const requestId = randomId();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        requests.delete(requestId);
        reject(new HttpError(504, `The browser tab did not answer the ${type} request in time.`));
      }, timeoutMs);
      requests.set(requestId, { resolve, reject, timer });
      send(tab, { type, requestId, ...payload });
    });
  }

  /** Publish an agent write: live to every tab, one line in the chat, and to disk. */
  function agentWrote(changed, counts) {
    if (!changed.length) return;
    broadcast({ type: "patch", actor: "agent", elements: changed });
    const ids = changed.filter((el) => !el.isDeleted && !el.containerId).map((el) => el.id);
    if (Object.values(counts).some(Boolean)) state.conversation.activity(counts, ids);
    const round = state.roundOpen ? state.rounds[state.rounds.length - 1] : null;
    if (round) {
      for (const [key, value] of Object.entries(counts)) if (value) round.counts[key] = (round.counts[key] ?? 0) + value;
      broadcast({ type: "rounds", rounds: roundsMeta() });
    }
    saveSoon();
    pendingSoon();
  }

  function onTabMessage(tab, message) {
    if (message.type === "patch") {
      const { accepted, rejected } = state.board.applyUserPatch(message.elements);
      if (accepted.length) {
        broadcast({ type: "patch", actor: "user", elements: accepted }, tab);
        saveSoon();
        pendingSoon();
      }
      if (rejected.length) send(tab, { type: "patch", actor: "server", elements: rejected });
    } else if (message.type === "files") {
      Object.assign(state.board.files, message.files ?? {});
      broadcast({ type: "files", files: message.files ?? {} }, tab);
      saveSoon();
    } else if (message.type === "selection") {
      state.selection = Array.isArray(message.ids) ? message.ids.slice(0, 200) : [];
    } else if (message.type === "send") {
      userSend(message.notes);
    } else if (message.type === "end") {
      state.conversation.end();
      broadcast({ type: "ended", ended: true });
    } else if (message.type === "restore") {
      const round = state.rounds.find((r) => r.id === message.id);
      if (!round) return;
      // Keep the board as it is now too, so a restore can itself be taken back.
      const current = structuredClone(state.board.list());
      const { changed } = state.board.revertTo(round.elements);
      if (!changed.length) return;
      state.rounds.push({ id: randomId(), at: new Date().toISOString(), elements: current, counts: { restored: 1 } });
      if (state.rounds.length > KEEP_ROUNDS) state.rounds.splice(0, state.rounds.length - KEEP_ROUNDS);
      broadcast({ type: "rounds", rounds: roundsMeta() });
      // Sent to every tab, the asking one included: the server made these copies.
      broadcast({ type: "patch", actor: "server", elements: changed });
      saveSoon();
      pendingSoon();
    } else if (message.type === "result") {
      const request = requests.get(message.requestId);
      if (!request) return;
      requests.delete(message.requestId);
      clearTimeout(request.timer);
      if (message.error) request.reject(new HttpError(502, message.error));
      else request.resolve(message);
    }
  }

  /** Quick answers the agent offers under a question. */
  const optionsOf = (options) =>
    (Array.isArray(options) ? options : []).map((o) => String(o).trim().slice(0, 80)).filter(Boolean).slice(0, 6);

  /** The elements a chat message points at, as the chat shows them. */
  function targetsOf(ids) {
    const map = state.board.elements;
    return (Array.isArray(ids) ? ids : [])
      .map((id) => state.board.get(String(id)))
      .filter(Boolean)
      .slice(0, 50)
      .map((el) => ({ id: el.id, kind: kindOf(el), type: el.type, label: labelOf(el, map).replace(/\s+/g, " ").slice(0, 60) }));
  }

  function userSend(rawNotes) {
    const notes = (Array.isArray(rawNotes) ? rawNotes : [])
      .map((note) => ({
        text: String(note?.text ?? "").trim().slice(0, 8000),
        targets: targetsOf(note?.targets),
        images: (Array.isArray(note?.images) ? note.images : []).filter(attachmentPath).slice(0, 6),
        answers: typeof note?.answers === "string" ? note.answers : undefined,
      }))
      .filter((note) => note.text || note.targets.length || note.images.length);
    const edits = pending();
    if (!notes.length && !edits.count) return;
    if (!notes.length) notes.push({ text: "", targets: [] });
    notes[notes.length - 1].edits = edits.count;
    state.conversation.userSend(notes);
    broadcast({ type: "ended", ended: false });
  }

  function attachmentPath(id) {
    if (typeof id !== "string" || !ATTACHMENT_ID.test(id)) return null;
    const file = path.join(attachmentsDir(), id);
    return fs.existsSync(file) ? file : null;
  }

  function takeFeedback() {
    const board = state.board;
    const map = board.elements;
    const messages = state.conversation.take().map((message) => {
      const about = (message.targets ?? []).map((target) => {
        const element = board.get(target.id);
        return element
          ? `${nameOf(element, map)} at (${Math.round(element.x)}, ${Math.round(element.y)})`
          : `${target.kind}${target.label ? ` "${target.label}"` : ""} (${target.id}), deleted since`;
      });
      const question = message.answers ? state.conversation.messages.find((m) => m.id === message.answers) : null;
      const images = (message.images ?? []).map(attachmentPath).filter(Boolean);
      return {
        text: message.text,
        ...(question ? { answer_to: question.text } : {}),
        ...(about.length ? { about } : {}),
        ...(images.length ? { images } : {}),
      };
    });
    const diff = diffScenes(board.baseline, board.elements);
    board.markSeen();
    state.roundOpen = false;
    pendingSoon();
    saveSoon();
    const selected = state.selection.map((id) => board.get(id)).filter(Boolean).map((el) => nameOf(el, map));
    return {
      status: "feedback",
      messages,
      canvas_edits: diff.summary,
      ...(selected.length ? { selected } : {}),
      ...(messages.some((m) => m.images) ? { images_note: "images are files on this machine. Read them to see what the user attached." } : {}),
      next_step: POLL_NEXT_STEP,
    };
  }

  // ---- http ---------------------------------------------------------------

  const app = express();
  app.disable("x-powered-by");

  const originAllowed = (req) => {
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const url = new URL(origin);
      return url.host === req.headers.host || hosts.any || hosts.names.has(url.hostname.toLowerCase());
    } catch {
      return false;
    }
  };
  const hostAllowed = (req) => hosts.any || hosts.names.has(hostname(req.headers.host));

  app.use((req, res, next) => {
    if (!hostAllowed(req)) return res.status(403).json({ error: "forbidden host", next_step: "Add this hostname to DRAWLOOP_ALLOWED_HOSTS and restart drawloop." });
    if (!originAllowed(req)) return res.status(403).json({ error: "cross-origin request rejected" });
    next();
  });
  app.use(express.json({ limit: "25mb" }));

  const route = (handler) => async (req, res) => {
    try {
      res.json(await handler(req.body ?? {}, req, res));
    } catch (error) {
      if (res.headersSent) return;
      res.status(error.status ?? 400).json({ error: error.message, ...(error.nextStep ? { next_step: error.nextStep } : {}) });
    }
  };

  app.get("/health", (_req, res) => res.json({ app: "drawloop", version: VERSION, pid: process.pid, ...boardInfo() }));

  app.post("/api/open", route((body) => {
    if (body.file) openBoard(body.file);
    return boardInfo();
  }));

  app.post("/api/draw", route(async (body) => {
    if (!Array.isArray(body.elements) || !body.elements.length) throw new HttpError(400, "elements must be a non-empty array");
    beginRound();
    const cleared = body.clear ? state.board.erase("all") : { erased: [], changed: [] };
    const origin = Number.isFinite(body.x) && Number.isFinite(body.y) ? { x: body.x, y: body.y } : null;
    const { created, updated, errors, changed, grown } = body.layout
      ? await state.board.drawLaidOut(body.elements, body.layout, origin)
      : state.board.draw(body.elements);
    agentWrote([...cleared.changed, ...changed], { drew: created.length, changed: updated.length, erased: cleared.erased.length });
    const warnings = lintBoard(state.board.list());
    return {
      created,
      updated,
      ...(errors.length ? { errors } : {}),
      ...(grown.length ? { grown_to_fit_label: grown.map((el) => `${el.id} is now ${Math.round(el.width)}x${Math.round(el.height)} at (${Math.round(el.x)}, ${Math.round(el.y)})`) } : {}),
      ...(warnings.length ? { layout_warnings: warnings } : {}),
    };
  }));

  app.post("/api/erase", route((body) => {
    const ids = body.all ? "all" : body.ids;
    if (ids !== "all" && !Array.isArray(ids)) throw new HttpError(400, "pass ids (array) or all: true");
    beginRound();
    const { erased, changed } = state.board.erase(ids);
    agentWrote(changed, { erased: erased.length });
    return { erased };
  }));

  app.post("/api/look", route(async (body) => {
    const result = {
      text: describeBoard({
        elements: state.board.list(),
        file: state.file,
        selection: state.selection,
        pending: pending(),
        ids: Array.isArray(body.ids) && body.ids.length ? body.ids : null,
      }),
    };
    if (body.json) result.elements = state.board.list().filter((el) => !body.ids?.length || body.ids.includes(el.id));
    if (body.image) {
      const shot = await askTab("export", { ids: body.ids ?? null, dark: body.dark === true, scale: body.scale ?? 1 });
      result.png = shot.data;
    }
    return result;
  }));

  app.post("/api/mermaid", route(async (body) => {
    if (typeof body.source !== "string" || !body.source.trim()) throw new HttpError(400, "source must be Mermaid text");
    const converted = await askTab("mermaid", { source: body.source, x: body.x ?? null, y: body.y ?? null }, 40000);
    Object.assign(state.board.files, converted.files ?? {});
    beginRound();
    const { changed } = state.board.ingest(converted.elements ?? []);
    if (converted.files && Object.keys(converted.files).length) broadcast({ type: "files", files: converted.files });
    const top = changed.filter((el) => !el.containerId);
    agentWrote(changed, { drew: top.length });
    return { created: top.map((el) => el.id), next_step: "Run look to read the ids and labels of the new elements." };
  }));

  app.post("/api/focus", route((body) => {
    if (!tabs.size) throw new HttpError(409, "No browser tab has the board open.", `Ask the user to open ${publicUrl()}.`);
    broadcast({ type: "focus", ids: Array.isArray(body.ids) ? body.ids : [] });
    return { focused: body.ids?.length ? body.ids : "all" };
  }));

  app.post("/api/reply", route((body) => {
    if (!String(body.text ?? "").trim()) throw new HttpError(400, "text is required");
    state.conversation.agentReply(body.text, targetsOf(body.ids), optionsOf(body.options));
    return { status: "sent", tabs: tabs.size };
  }));

  app.post("/api/poll", (req, res) => {
    const body = req.body ?? {};
    const conversation = state.conversation;
    if (String(body.reply ?? "").trim()) conversation.agentReply(body.reply, targetsOf(body.reply_ids), optionsOf(body.reply_options));
    const timeoutMs = Math.min(Math.max(Number(body.timeout_ms) || 0, 0), 600000);
    let closed = false;
    let cancel = () => {};
    res.on("close", () => {
      closed = true;
      cancel();
    });
    conversation
      .wait(timeoutMs, (fn) => {
        cancel = fn;
      })
      .then((ready) => {
        if (closed || res.writableEnded) return;
        // Taking is destructive, so it happens only when this response can still be written.
        const current = conversation === state.conversation;
        if (ready && current && conversation.hasFeedback()) {
          const feedback = takeFeedback();
          res.json(conversation.ended ? { ...feedback, session_ended: true, next_step: `Apply this last feedback. ${ENDED_NEXT_STEP}` } : feedback);
        } else if (current && conversation.ended) res.json({ status: "ended", next_step: ENDED_NEXT_STEP });
        else res.json({ status: "waiting", tabs: tabs.size, url: publicUrl() });
      })
      .catch((error) => res.status(500).json({ error: error.message }));
  });

  app.post("/api/checkpoint", route((body) => {
    const action = body.action ?? "save";
    const names = () => Object.keys(state.checkpoints);
    if (action === "list") return { checkpoints: names() };
    const name = String(body.name ?? "").trim();
    if (!name) throw new HttpError(400, "name is required");
    if (action === "save") {
      state.checkpoints[name] = structuredClone(state.board.list());
      saveSoon();
      return { saved: name, elements: state.checkpoints[name].length };
    }
    if (action === "restore") {
      const saved = state.checkpoints[name];
      if (!saved) throw new HttpError(404, `no checkpoint named "${name}"`, `Saved checkpoints: ${names().join(", ") || "none"}`);
      beginRound();
      const { changed } = state.board.replaceWith(saved);
      agentWrote(changed, { restored: 1 });
      return { restored: name, elements: saved.length };
    }
    throw new HttpError(400, "action must be save, restore or list");
  }));

  app.post("/api/save", route((body) => {
    save();
    if (!body.file) return { saved: state.file };
    const target = resolveBoardFile(body.file);
    saveBoard(target, {
      elements: state.board.list(),
      files: state.board.files,
      appState: state.appState,
      messages: [],
      baseline: null,
      checkpoints: {},
    });
    return { saved: target };
  }));

  // Images the user pastes into a note. The agent receives each one as a file path.
  app.post("/api/attachments", express.raw({ type: () => true, limit: "10mb" }), (req, res) => {
    if (!req.headers.origin) return res.status(403).json({ error: "only the board page may attach images" });
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const type = imageType(bytes);
    if (!type) return res.status(415).json({ error: "attach a PNG, JPEG or WebP image" });
    const id = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${type}`;
    fs.mkdirSync(attachmentsDir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(attachmentsDir(), id), bytes, { mode: 0o600 });
    res.json({ id });
  });

  app.get("/attachments/:id", (req, res) => {
    const file = attachmentPath(req.params.id);
    if (!file) return res.status(404).end();
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.sendFile(file, { dotfiles: "allow" });
  });

  app.post("/shutdown", (_req, res) => {
    res.json({ status: "stopping" });
    close().then(() => process.exit(0));
  });

  if (fs.existsSync(path.join(WEB_DIR, "index.html"))) {
    app.use(express.static(WEB_DIR, { maxAge: "1h", setHeaders: (res, file) => file.endsWith(".html") && res.setHeader("Cache-Control", "no-cache") }));
  } else {
    app.get("/", (_req, res) => res.status(503).type("text").send("drawloop: the web app is not built. Run `npm run build` in the drawloop folder."));
  }

  // ---- sockets ------------------------------------------------------------

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    // Only this server's own page may speak as the user, so the Origin header is required.
    if (!req.headers.origin || !hostAllowed(req) || !originAllowed(req)) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (tab) => {
      tabs.add(tab);
      tab.alive = true;
      tab.on("pong", () => (tab.alive = true));
      tab.on("message", (raw) => {
        try {
          onTabMessage(tab, JSON.parse(raw.toString()));
        } catch (error) {
          console.error(`drawloop: bad message from a tab: ${error.message}`);
        }
      });
      tab.on("close", () => tabs.delete(tab));
      tab.on("error", () => tabs.delete(tab));
      send(tab, initMessage());
    });
  });

  const heartbeat = setInterval(() => {
    for (const tab of tabs) {
      if (!tab.alive) {
        tab.terminate();
        tabs.delete(tab);
        continue;
      }
      tab.alive = false;
      tab.ping();
    }
  }, 30000);
  heartbeat.unref();

  async function close() {
    clearInterval(heartbeat);
    clearTimeout(pendingTimer);
    try {
      save();
    } catch (error) {
      console.error(`drawloop: could not save ${state.file}: ${error.message}`);
    }
    for (const tab of tabs) tab.terminate();
    await new Promise((resolve) => server.close(resolve));
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  openBoard(file);

  return { url: publicUrl(), port: server.address().port, close, state };
}

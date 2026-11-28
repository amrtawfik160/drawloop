import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { WebSocketServer } from "ws";
import { ASSET_CACHE, gzipAssets, sendJson } from "./compress.js";
import { describeBoard, lintBoard } from "./describe.js";
import { installLibrary, installTopic, itemNames, listInstalled, panelItems, readUserLibrary, searchLibraries, topLibraries, writeUserLibrary } from "./library.js";
import { attachmentsDir, boardFileForKey, boardKey, resolveBoardFile, saveBoard } from "./persist.js";
import { HttpError, Session, attachmentPath } from "./session.js";
import { buildHtmlPage, excalidrawLink, publishPage, tidySvg, unpublishPage } from "./share.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WEB_DIR = path.join(ROOT, "dist", "web");
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version;
export const DEFAULT_PORT = 4747;

const ENDED_NEXT_STEP =
  "The user ended this board session. Stop polling. Tell them about any remaining work in your own conversation. Call poll again only when they ask you to return to the board.";

/** The image type by its first bytes. The Content-Type header is not trusted. */
function imageType(bytes) {
  if (bytes.length > 8 && bytes.readUInt32BE(0) === 0x89504e47) return "png";
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "jpg";
  if (bytes.length > 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

function allowedHosts() {
  const extra = (process.env.DRAWLOOP_ALLOWED_HOSTS ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return { any: extra.includes("*"), names: new Set(["localhost", "127.0.0.1", "[::1]", ...extra]) };
}

const hostname = (authority) => String(authority ?? "").toLowerCase().replace(/:\d+$/, "");

export async function startServer({ port = DEFAULT_PORT, host = "127.0.0.1", file } = {}) {
  const hosts = allowedHosts();
  const requests = new Map();
  /** Open boards by key. Each has its own scene, chat, tabs and waiting agent. */
  const sessions = new Map();
  const defaultFile = resolveBoardFile(file);

  const baseUrl = () => (process.env.DRAWLOOP_URL || `http://${host}:${server.address().port}/`).replace(/\/?$/, "/");

  /** The session for a board file, opened on first use. With no file it is the server's default board. */
  function sessionFor(boardFile) {
    const resolved = boardFile ? resolveBoardFile(boardFile) : defaultFile;
    const key = boardKey(resolved);
    let session = sessions.get(key);
    if (!session) {
      session = new Session(resolved, { baseUrl, requests });
      sessions.set(key, session);
    }
    return session;
  }

  /** The session a board URL points at. A key from before a restart is found through its sidecar. */
  function sessionForKey(key) {
    if (!key) return sessionFor(null);
    if (sessions.has(key)) return sessions.get(key);
    const known = boardFileForKey(key);
    return known ? sessionFor(known) : null;
  }

  const recentSession = () => [...sessions.values()].sort((a, b) => b.touched - a.touched)[0] ?? sessionFor(null);
  const boardList = () =>
    [...sessions.values()].sort((a, b) => b.touched - a.touched).map((s) => ({ key: s.key, name: s.name, ...s.info() }));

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

  /** An agent route. `body.board` names the board file. Every other field is the tool's own. */
  const route = (handler) => async (req, res) => {
    try {
      const body = req.body ?? {};
      res.json(await handler(body, sessionFor(body.board)));
    } catch (error) {
      if (res.headersSent) return;
      res.status(error.status ?? 400).json({ error: error.message, ...(error.nextStep ? { next_step: error.nextStep } : {}) });
    }
  };

  app.get("/health", (_req, res) => res.json({ app: "drawloop", version: VERSION, pid: process.pid, url: baseUrl(), boards: boardList() }));

  app.get("/api/boards", (_req, res) => res.json({ boards: boardList() }));

  app.post("/api/open", route((_body, session) => ({ ...session.info(), open_boards: sessions.size })));

  app.post("/api/draw", route(async (body, session) => {
    if (!Array.isArray(body.elements) || !body.elements.length) throw new HttpError(400, "elements must be a non-empty array");
    session.beginRound();
    const cleared = body.clear ? session.board.erase("all") : { erased: [], changed: [] };
    const origin = Number.isFinite(body.x) && Number.isFinite(body.y) ? { x: body.x, y: body.y } : null;
    const { created, updated, errors, changed, grown } = body.layout
      ? await session.board.drawLaidOut(body.elements, body.layout, origin)
      : session.board.draw(body.elements);
    session.agentWrote([...cleared.changed, ...changed], { drew: created.length, changed: updated.length, erased: cleared.erased.length });
    const warnings = lintBoard(session.board.list());
    return {
      created,
      updated,
      ...(errors.length ? { errors } : {}),
      ...(grown.length ? { grown_to_fit_label: grown.map((el) => `${el.id} is now ${Math.round(el.width)}x${Math.round(el.height)} at (${Math.round(el.x)}, ${Math.round(el.y)})`) } : {}),
      ...(warnings.length ? { layout_warnings: warnings } : {}),
    };
  }));

  app.post("/api/erase", route((body, session) => {
    const ids = body.all ? "all" : body.ids;
    if (ids !== "all" && !Array.isArray(ids)) throw new HttpError(400, "pass ids (array) or all: true");
    session.beginRound();
    const { erased, changed } = session.board.erase(ids);
    session.agentWrote(changed, { erased: erased.length });
    return { erased };
  }));

  app.post("/api/look", route(async (body, session) => {
    const result = {
      text: describeBoard({
        elements: session.board.list(),
        file: session.file,
        selection: session.selection,
        pending: session.pending(),
        ids: Array.isArray(body.ids) && body.ids.length ? body.ids : null,
      }),
    };
    if (body.json) result.elements = session.board.list().filter((el) => !body.ids?.length || body.ids.includes(el.id));
    if (body.image) {
      const shot = await session.askTab("export", { ids: body.ids ?? null, dark: body.dark === true, scale: body.scale ?? 1 });
      result.png = shot.data;
    }
    return result;
  }));

  app.post("/api/mermaid", route(async (body, session) => {
    if (typeof body.source !== "string" || !body.source.trim()) throw new HttpError(400, "source must be Mermaid text");
    const converted = await session.askTab("mermaid", { source: body.source, x: body.x ?? null, y: body.y ?? null }, 40000);
    Object.assign(session.board.files, converted.files ?? {});
    session.beginRound();
    const { changed } = session.board.ingest(converted.elements ?? []);
    if (converted.files && Object.keys(converted.files).length) session.broadcast({ type: "files", files: converted.files });
    const top = changed.filter((el) => !el.containerId);
    session.agentWrote(changed, { drew: top.length });
    return { created: top.map((el) => el.id), next_step: "Run look to read the ids and labels of the new elements." };
  }));

  app.post("/api/focus", route((body, session) => {
    if (!session.tabs.size) throw new HttpError(409, "No browser tab has the board open.", `Ask the user to open ${session.url}.`);
    session.broadcast({ type: "focus", ids: Array.isArray(body.ids) ? body.ids : [] });
    return { focused: body.ids?.length ? body.ids : "all" };
  }));

  app.post("/api/reply", route((body, session) => {
    if (!String(body.text ?? "").trim()) throw new HttpError(400, "text is required");
    session.reply(body.text, body.ids, body.options);
    return { status: "sent", tabs: session.tabs.size };
  }));

  app.post("/api/poll", (req, res) => {
    const body = req.body ?? {};
    let session;
    try {
      session = sessionFor(body.board);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    const { conversation } = session;
    if (String(body.reply ?? "").trim()) session.reply(body.reply, body.reply_ids, body.reply_options);
    const timeoutMs = Math.min(Math.max(Number(body.timeout_ms) || 0, 0), 600000);
    let closed = false;
    let cancel = () => {};
    res.on("close", () => {
      closed = true;
      cancel();
    });
    return conversation
      .wait(timeoutMs, (fn) => {
        cancel = fn;
      })
      .then((ready) => {
        if (closed || res.writableEnded) return;
        // Taking is destructive, so it happens only when this response can still be written.
        if (ready && conversation.hasFeedback()) {
          const feedback = session.takeFeedback();
          res.json(conversation.ended ? { ...feedback, session_ended: true, next_step: `Apply this last feedback. ${ENDED_NEXT_STEP}` } : feedback);
        } else if (conversation.ended) res.json({ status: "ended", next_step: ENDED_NEXT_STEP });
        else res.json({ status: "waiting", tabs: session.tabs.size, url: session.url });
      })
      .catch((error) => res.status(500).json({ error: error.message }));
  });

  app.post("/api/checkpoint", route((body, session) => {
    const action = body.action ?? "save";
    const names = () => Object.keys(session.checkpoints);
    if (action === "list") return { checkpoints: names() };
    const name = String(body.name ?? "").trim();
    if (!name) throw new HttpError(400, "name is required");
    if (action === "save") {
      session.checkpoints[name] = structuredClone(session.board.list());
      session.saveSoon();
      return { saved: name, elements: session.checkpoints[name].length };
    }
    if (action === "restore") {
      const saved = session.checkpoints[name];
      if (!saved) throw new HttpError(404, `no checkpoint named "${name}"`, `Saved checkpoints: ${names().join(", ") || "none"}`);
      session.beginRound();
      const { changed } = session.board.replaceWith(saved);
      session.agentWrote(changed, { restored: 1 });
      return { restored: name, elements: saved.length };
    }
    throw new HttpError(400, "action must be save, restore or list");
  }));

  app.post("/api/save", route((body, session) => {
    session.save();
    if (!body.file) return { saved: session.file };
    const target = resolveBoardFile(body.file);
    saveBoard(target, {
      elements: session.board.list(),
      files: session.board.files,
      appState: session.appState,
      messages: [],
      baseline: null,
      checkpoints: {},
    });
    return { saved: target };
  }));

  /** The board in a file format. HTML, SVG and PNG are drawn by Excalidraw in an open tab. */
  async function exportBoard(session, format) {
    if (format === "excalidraw") return { text: JSON.stringify(session.scene(), null, 2), ext: "excalidraw", type: "application/json" };
    if (!session.board.list().length) throw new HttpError(400, "the board is empty, so there is nothing to export");
    if (format === "png") {
      const shot = await session.askTab("export", { ids: null, dark: false, scale: 2 });
      return { bytes: Buffer.from(shot.data, "base64"), ext: "png", type: "image/png" };
    }
    if (format !== "html" && format !== "svg") throw new HttpError(400, "format must be html, svg, png or excalidraw");
    const drawing = await session.askTab("svg", {}, 30000);
    if (format === "svg") return { text: tidySvg(drawing.svg), ext: "svg", type: "image/svg+xml" };
    return { text: buildHtmlPage({ title: session.title, ...drawing }), ext: "html", type: "text/html" };
  }

  app.post("/api/export", route(async (body, session) => {
    const made = await exportBoard(session, body.format ?? "html");
    const file = body.out ? path.resolve(String(body.out)) : `${session.file.replace(/\.excalidraw(\.json)?$/i, "")}.${made.ext === "excalidraw" ? "copy.excalidraw" : made.ext}`;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, made.bytes ?? made.text);
    return {
      file,
      bytes: fs.statSync(file).size,
      ...(made.ext === "html" ? { next_step: "The file opens in any browser with no server. To give the user a link instead, run share, and only when they ask for one." } : {}),
    };
  }));

  // The same files, as downloads for the board page.
  app.get("/api/export/:key/:format", async (req, res) => {
    try {
      const session = sessionForKey(req.params.key);
      if (!session) return res.status(404).json({ error: "no such board" });
      const made = await exportBoard(session, req.params.format);
      res.setHeader("Content-Disposition", `attachment; filename="${session.title.replace(/[^\w .-]+/g, "_")}.${made.ext}"`);
      return res.type(made.type).send(made.bytes ?? made.text);
    } catch (error) {
      return res.status(error.status ?? 400).json({ error: error.message, ...(error.nextStep ? { next_step: error.nextStep } : {}) });
    }
  });

  const publishedInfo = (session) =>
    session.published ? { url: session.published.url, live: session.published.live, protected: session.published.protected, at: session.published.at } : null;

  // Links on other services. Each kind sends the drawing off this machine.
  app.post("/api/share", route(async (body, session) => {
    const kind = body.kind ?? "status";
    if (kind === "status") return { published: publishedInfo(session) };
    if (kind === "excalidraw") {
      const url = await excalidrawLink(session.scene());
      return {
        url,
        note: "An encrypted copy is now stored by excalidraw.com. Anyone with this link can open it and edit their own copy. It cannot be deleted or updated: a new link is a new copy.",
        ...(session.board.list().some((el) => el.type === "image") ? { images: "Images on the board are not part of the link." } : {}),
      };
    }
    if (kind === "page") {
      const drawing = await session.askTab("svg", {}, 30000);
      // A page that was taken down is locked for good, so publishing after that makes a new one.
      const previous = session.published?.live ? session.published : null;
      const password = String(body.password ?? "").trim() || undefined;
      const page = await publishPage(buildHtmlPage({ title: session.title, ...drawing }), { password, previous });
      // A page that has a password keeps it: the host has no way to remove one.
      session.published = { ...page, live: true, protected: Boolean(password) || Boolean(previous?.protected), at: new Date().toISOString() };
      session.save();
      return {
        url: page.url,
        updated: Boolean(previous),
        protected: session.published.protected,
        note: session.published.protected
          ? "The page is on ht-ml.app, a third-party host, behind the password. Give the password to whoever should read it."
          : "The page is public on ht-ml.app, a third-party host. Anyone with the link can see it. Run share with kind unpublish to take it down.",
      };
    }
    if (kind === "unpublish") {
      if (!session.published?.live || !session.published.site_id) throw new HttpError(400, "this board has no published page");
      await unpublishPage(session.published);
      session.published = { url: session.published.url, live: false, at: new Date().toISOString() };
      session.save();
      return { unpublished: session.published.url, note: "The page now shows a removal notice behind a password nobody has. The host keeps the address. It can take a few minutes for a cached copy to go." };
    }
    throw new HttpError(400, "kind must be page, excalidraw, unpublish or status");
  }));

  // Icon libraries belong to the server, not to one board.
  app.post("/api/library", async (req, res) => {
    const body = req.body ?? {};
    try {
      if (body.action === "list") return res.json({ installed: listInstalled(), next_step: "Draw one with {\"type\":\"icon\",\"icon\":\"<library id>/<item name>\"}. Use action items to read a library's item names." });
      if (body.action === "items") return res.json({ id: body.id, items: itemNames(String(body.id ?? ""), body.query ?? "").slice(0, 300) });
      if (body.action === "top") {
        return res.json({
          topics: topLibraries(body.query ?? ""),
          next_step: "Install a whole topic with action install and topic, or one library with action install and id. Then draw its items with elements of type icon.",
        });
      }
      if (body.action === "install" && body.topic) {
        const results = await installTopic(String(body.topic));
        if (!results) return res.status(400).json({ error: `no topic "${body.topic}"`, next_step: "Run library with action top to see the topics." });
        for (const session of sessions.values()) for (const done of results) if (!done.error) session.broadcast({ type: "library", id: done.id });
        return res.json({ topic: body.topic, installed: results, next_step: "Find an item with action search, or read a library's names with action items and its id." });
      }
      if (body.action === "install") {
        const installed = await installLibrary(String(body.id ?? ""));
        for (const session of sessions.values()) session.broadcast({ type: "library", id: installed.id });
        return res.json({
          installed: installed.id,
          name: installed.name,
          by: installed.by,
          items: installed.items.length,
          item_names: installed.items.slice(0, 120),
          next_step: `Draw one with {"type":"icon","icon":"${installed.id}/${installed.items[0]}","label":"..."}. The user now has these icons in their Library panel too.`,
        });
      }
      if (body.action === "search") {
        const found = await searchLibraries(String(body.query ?? ""));
        return res.json({
          ...found,
          next_step: found.ready_to_draw.length
            ? "Use a ready_to_draw value as the icon of an element of type icon. Install another library with action install and its id."
            : "Nothing installed matches. Install a library with action install and its id, then search again or read its items.",
        });
      }
      return res.status(400).json({ error: "action must be top, search, install, list or items" });
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
  });

  // The user's Library panel: what they added by hand (own=1), one installed library (id), or
  // both kinds together. The page asks for the installed ones only when the panel is opened,
  // because they run to megabytes.
  app.get("/api/library/panel", (req, res) => {
    const id = typeof req.query.id === "string" ? req.query.id : null;
    if (req.query.own === "1") return sendJson(req, res, { libraryItems: readUserLibrary() });
    return sendJson(req, res, { libraryItems: id ? panelItems(id) : [...readUserLibrary(), ...panelItems()] });
  });

  app.put("/api/library/panel", (req, res) => {
    if (!req.headers.origin) return res.status(403).json({ error: "only the board page may save the library" });
    return res.json({ saved: writeUserLibrary(req.body?.libraryItems) });
  });

  // Images the user pastes into a note. The agent receives each one as a file path.
  app.post("/api/attachments", express.raw({ type: () => true, limit: "10mb" }), (req, res) => {
    if (!req.headers.origin) return res.status(403).json({ error: "only the board page may attach images" });
    const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const type = imageType(bytes);
    if (!type) return res.status(415).json({ error: "attach a PNG, JPEG or WebP image" });
    const id = `${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}.${type}`;
    fs.mkdirSync(attachmentsDir(), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(attachmentsDir(), id), bytes, { mode: 0o600 });
    return res.json({ id });
  });

  app.get("/attachments/:id", (req, res) => {
    const stored = attachmentPath(req.params.id);
    if (!stored) return res.status(404).end();
    res.setHeader("Cache-Control", "private, max-age=86400");
    return res.sendFile(stored, { dotfiles: "allow" });
  });

  app.post("/shutdown", (_req, res) => {
    // Stop once the answer has left: closing drops every open connection, this one included.
    res.on("finish", () => close().then(() => process.exit(0)));
    res.json({ status: "stopping" });
  });

  // Each board has its own page at /b/<key>. The bare address goes to the board used most recently.
  const built = fs.existsSync(path.join(WEB_DIR, "index.html"));
  const notBuilt = (res) => res.status(503).type("text").send("drawloop: the web app is not built. Run `npm run build` in the drawloop folder.");
  app.get("/", (_req, res) => (built ? res.redirect(302, `/b/${recentSession().key}`) : notBuilt(res)));
  app.get("/b/:key", (req, res) => {
    if (!built) return notBuilt(res);
    if (!sessionForKey(req.params.key)) return res.status(404).type("text").send("drawloop: no board has this address. Ask the agent to run open again.");
    res.setHeader("Cache-Control", "no-cache");
    // dotfiles: the install path itself may contain a dot folder, which send refuses by default.
    return res.sendFile(path.join(WEB_DIR, "index.html"), { dotfiles: "allow" });
  });
  if (built) {
    const assets = `${path.sep}assets${path.sep}`;
    app.use(gzipAssets(WEB_DIR));
    app.use(express.static(WEB_DIR, { index: false, maxAge: "1h", setHeaders: (res, file) => file.includes(assets) && res.setHeader("Cache-Control", ASSET_CACHE) }));
  }

  // ---- sockets ------------------------------------------------------------

  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 * 1024 });

  server.on("upgrade", (req, socket, head) => {
    const refuse = (status) => {
      socket.write(`HTTP/1.1 ${status}\r\n\r\n`);
      socket.destroy();
    };
    // Only this server's own page may speak as the user, so the Origin header is required.
    if (!req.headers.origin || !hostAllowed(req) || !originAllowed(req)) return refuse("403 Forbidden");
    const session = sessionForKey(new URL(req.url, "http://board").searchParams.get("board"));
    if (!session) return refuse("404 Not Found");
    return wss.handleUpgrade(req, socket, head, (tab) => {
      tab.alive = true;
      tab.on("pong", () => (tab.alive = true));
      tab.on("message", (raw) => {
        try {
          session.onTabMessage(tab, JSON.parse(raw.toString()));
        } catch (error) {
          console.error(`drawloop: bad message from a tab: ${error.message}`);
        }
      });
      tab.on("close", () => session.tabs.delete(tab));
      tab.on("error", () => session.tabs.delete(tab));
      session.addTab(tab);
    });
  });

  const heartbeat = setInterval(() => {
    for (const session of sessions.values()) {
      for (const tab of session.tabs) {
        if (!tab.alive) {
          tab.terminate();
          session.tabs.delete(tab);
          continue;
        }
        tab.alive = false;
        tab.ping();
      }
    }
  }, 30000);
  heartbeat.unref();

  async function close() {
    clearInterval(heartbeat);
    for (const session of sessions.values()) session.close();
    // An agent in poll holds its request open for minutes, and a finished request keeps its
    // connection for the next one. Stopping waits for neither, so a restart takes no time.
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeAllConnections();
    await closed;
  }

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });

  return { url: baseUrl(), port: server.address().port, close, sessions };
}

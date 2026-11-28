import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import WebSocket from "ws";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "drawloop-test-"));
process.env.DRAWLOOP_HOME = home;
const { startServer } = await import("../src/server/index.js");

let server;
let base;
const boardFile = path.join(home, "repo", "arch.excalidraw");

const post = async (route, body = {}, headers = {}) => {
  const response = await fetch(`${base}${route}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

/** A browser tab: a socket that sends the page's own Origin. */
const openTab = (key = "") =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/ws?board=${key}`, { origin: base });
    const seen = [];
    socket.on("message", (raw) => {
      const message = JSON.parse(raw.toString());
      seen.push(message);
      if (message.type === "init") resolve({ socket, seen, init: message });
    });
    socket.on("error", reject);
  });

const until = async (check, label) => {
  for (let i = 0; i < 100; i += 1) {
    const value = check();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
};

before(async () => {
  server = await startServer({ port: 0, file: boardFile });
  base = `http://127.0.0.1:${server.port}`;
});

after(async () => {
  await server.close();
  fs.rmSync(home, { recursive: true, force: true });
});

test("draw reaches an open tab and the .excalidraw file", async () => {
  const tab = await openTab();
  const { body } = await post("/api/draw", {
    elements: [
      { id: "api", type: "rectangle", x: 0, y: 0, width: 160, height: 80, label: "API" },
      { id: "db", type: "rectangle", x: 400, y: 0, width: 160, height: 80, label: "DB" },
      { id: "wire", type: "arrow", from: "api", to: "db" },
    ],
  });
  assert.deepEqual(body.created, ["api", "db", "wire"]);
  const patch = await until(() => tab.seen.find((m) => m.type === "patch" && m.actor === "agent"), "the agent patch");
  assert.ok(patch.elements.some((el) => el.id === "wire"));
  await until(() => tab.seen.find((m) => m.type === "message" && m.message.role === "activity"), "the activity line");

  await post("/api/save");
  const saved = JSON.parse(fs.readFileSync(boardFile, "utf8"));
  assert.equal(saved.type, "excalidraw");
  assert.ok(saved.elements.some((el) => el.id === "api"));
  tab.socket.close();
});

test("poll returns the user's message, its targets and their canvas edits", async () => {
  const tab = await openTab();
  const polling = post("/api/poll", { timeout_ms: 5000 });
  await until(() => tab.seen.find((m) => m.type === "presence" && m.presence === "listening"), "listening presence");

  const api = tab.init.elements.find((el) => el.id === "api");
  tab.socket.send(JSON.stringify({ type: "patch", elements: [{ ...api, x: 100, version: api.version + 1, versionNonce: 7 }] }));
  await until(() => tab.seen.find((m) => m.type === "pending" && m.count === 1), "the pending edit count");
  tab.socket.send(JSON.stringify({ type: "selection", ids: ["db"] }));
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "Make this a cylinder", targets: ["db"] }] }));

  const { body } = await polling;
  assert.equal(body.status, "feedback");
  assert.deepEqual(body.messages, [{ text: "Make this a cylinder", about: ['rectangle "DB" (db) at (400, 0)'] }]);
  assert.deepEqual(body.canvas_edits, ['Moved rectangle "API" (api) by (+100, +0) to (100, 0)']);
  assert.deepEqual(body.selected, ['rectangle "DB" (db)']);
  await until(() => tab.seen.find((m) => m.type === "presence" && m.presence === "working"), "working presence");

  const again = await post("/api/poll", { timeout_ms: 0 });
  assert.equal(again.body.status, "waiting", "feedback is delivered once");

  await post("/api/reply", { text: "Done." });
  await until(() => tab.seen.find((m) => m.type === "message" && m.message.role === "agent" && m.message.text === "Done."), "the reply");
  await until(() => tab.seen.find((m) => m.type === "message" && m.message.status === "done"), "the Answered receipt");
  tab.socket.close();
});

test("a message sent while no agent waits is kept for the next poll", async () => {
  const tab = await openTab();
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "Add a cache" }] }));
  await until(() => tab.seen.find((m) => m.type === "message" && m.message.text === "Add a cache"), "the queued message");
  const { body } = await post("/api/poll", { timeout_ms: 1000 });
  assert.equal(body.messages[0].text, "Add a cache");
  tab.socket.close();
});

test("only the board's own page may speak as the user", async () => {
  const refused = await new Promise((resolve) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { origin: "https://evil.example" });
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
    socket.on("open", () => resolve("open"));
    socket.on("error", () => {});
  });
  assert.equal(refused, 403);
  const crossSite = await post("/api/draw", { elements: [{ type: "rectangle", x: 0, y: 0 }] }, { origin: "https://evil.example" });
  assert.equal(crossSite.status, 403);
});

test("look describes the board and needs a tab only for the image", async () => {
  const text = await post("/api/look");
  assert.match(text.body.text, /- rectangle api "API" at \(100, 0\) 160x80/);
  const image = await post("/api/look", { image: true });
  assert.equal(image.status, 409);
  assert.match(image.body.next_step, /Ask the user to open/);
});

test("two boards on one server stay apart", async () => {
  const other = path.join(home, "repo", "other.excalidraw");
  const opened = await post("/api/open", { board: other });
  assert.equal(opened.body.elements, 0);
  assert.equal(opened.body.board, other);
  assert.notEqual(opened.body.url, (await post("/api/open", { board: boardFile })).body.url);

  const tabA = await openTab();
  const tabB = await openTab(opened.body.url.split("/b/")[1]);
  assert.equal(tabB.init.board.file, other);
  assert.equal(tabB.init.elements.length, 0);
  const before = tabA.seen.length;

  // An agent draws on the second board. Only that board's tab hears it.
  await post("/api/draw", { board: other, elements: [{ id: "solo", type: "rectangle", x: 0, y: 0, label: "Solo" }] });
  await until(() => tabB.seen.find((m) => m.type === "patch" && m.elements.some((el) => el.id === "solo")), "the patch on the second board");
  await new Promise((resolve) => setTimeout(resolve, 350));
  assert.equal(tabA.seen.slice(before).some((m) => m.type === "patch"), false);
  assert.doesNotMatch((await post("/api/look", {})).body.text, /solo/);

  // Each board has its own waiting agent and its own feedback.
  const pollA = post("/api/poll", { timeout_ms: 600 });
  const pollB = post("/api/poll", { board: other, timeout_ms: 4000 });
  await until(() => tabB.seen.find((m) => m.type === "presence" && m.presence === "listening"), "an agent listening on the second board");
  tabB.socket.send(JSON.stringify({ type: "send", notes: [{ text: "For the second board only", targets: ["solo"] }] }));
  assert.equal((await pollB).body.messages[0].text, "For the second board only");
  assert.equal((await pollA).body.status, "waiting");

  const health = await (await fetch(`${base}/health`)).json();
  assert.equal(health.boards.length, 2);
  await post("/api/save", { board: other });
  assert.ok(JSON.parse(fs.readFileSync(other, "utf8")).elements.some((el) => el.id === "solo"));
  tabA.socket.close();
  tabB.socket.close();
});

test("a board URL resolves, and an unknown one does not", async () => {
  const { url } = (await post("/api/open", {})).body;
  assert.match(url, /\/b\/[a-f0-9]{16}$/);
  const refused = await new Promise((resolve) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/ws?board=0123456789abcdef`, { origin: base });
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode));
    socket.on("open", () => resolve("open"));
    socket.on("error", () => {});
  });
  assert.equal(refused, 404);
  // The page itself is served only when the web app is built. Unbuilt checkouts answer 503.
  const root = await fetch(`${base}/`, { redirect: "manual" });
  assert.ok([302, 503].includes(root.status));
  const page = await fetch(url);
  assert.ok([200, 503].includes(page.status), `board page answered ${page.status}`);
  assert.equal((await fetch(`${base}/b/0123456789abcdef`)).status === 200, false);
});

test("an agent question with options comes back with the chosen answer", async () => {
  const tab = await openTab();
  await post("/api/reply", { text: "Which database?", options: ["Postgres", "MySQL"], ids: ["db"] });
  const question = await until(() => tab.seen.find((m) => m.type === "message" && m.message.options)?.message, "the question");
  assert.deepEqual(question.options, ["Postgres", "MySQL"]);
  assert.equal(question.targets[0].id, "db");
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "Postgres", answers: question.id }] }));
  const { body } = await post("/api/poll", { timeout_ms: 2000 });
  assert.deepEqual(body.messages, [{ text: "Postgres", answer_to: "Which database?" }]);
  await until(() => tab.seen.find((m) => m.type === "message" && m.message.id === question.id && m.message.answered === "Postgres"), "the answered question");
  tab.socket.send(JSON.stringify({ type: "selection", ids: [] }));
  tab.socket.close();
});

test("an attached image reaches the agent as a file path", async () => {
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const upload = await fetch(`${base}/api/attachments`, { method: "POST", headers: { origin: base, "content-type": "image/png" }, body: png });
  const { id } = await upload.json();
  assert.match(id, /^[a-f0-9]{16}\.png$/);
  const refused = await fetch(`${base}/api/attachments`, { method: "POST", headers: { origin: base }, body: Buffer.from("not an image") });
  assert.equal(refused.status, 415);
  assert.equal((await fetch(`${base}/attachments/${id}`)).status, 200);

  const tab = await openTab();
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "Like this", images: [id, "../../etc/passwd"] }] }));
  const { body } = await post("/api/poll", { timeout_ms: 2000 });
  assert.equal(body.messages[0].images.length, 1);
  assert.ok(fs.existsSync(body.messages[0].images[0]));
  tab.socket.close();
});

test("the user can go back to the board from before the agent's last work", async () => {
  const tab = await openTab();
  await post("/api/draw", { elements: [{ id: "extra", type: "rectangle", x: 0, y: 500, label: "Extra" }] });
  const rounds = await until(() => tab.seen.findLast((m) => m.type === "rounds")?.rounds, "the history");
  const last = rounds[rounds.length - 1];
  assert.equal(last.counts.drew, 1);
  tab.socket.send(JSON.stringify({ type: "restore", id: last.id }));
  await until(() => tab.seen.find((m) => m.type === "patch" && m.actor === "server" && m.elements.some((el) => el.id === "extra" && el.isDeleted)), "the revert");
  const pending = await until(() => tab.seen.findLast((m) => m.type === "pending" && m.count > 0), "the revert as an unsent edit");
  assert.match(pending.summary.join("\n"), /Deleted rectangle "Extra" \(extra\)/);
  tab.socket.close();
});

test("the board reports layout issues with the elements involved", async () => {
  const tab = await openTab();
  await post("/api/draw", { elements: [{ id: "p", type: "rectangle", x: 2000, y: 0, width: 100, height: 60 }, { id: "q", type: "rectangle", x: 2050, y: 20, width: 100, height: 60 }] });
  const issues = await until(() => tab.seen.findLast((m) => m.type === "issues" && m.issues.length)?.issues, "the issues");
  const overlap = issues.find((issue) => issue.text.includes("overlap"));
  assert.deepEqual(overlap.ids, ["p", "q"]);
  tab.socket.close();
});

test("ending the session returns the poll and tells the agent to stop", async () => {
  const tab = await openTab();
  await post("/api/poll", { timeout_ms: 0 });
  const polling = post("/api/poll", { timeout_ms: 5000 });
  await until(() => tab.seen.find((m) => m.type === "presence" && m.presence === "listening"), "listening presence");
  tab.socket.send(JSON.stringify({ type: "end" }));
  const { body } = await polling;
  assert.equal(body.status, "ended");
  assert.match(body.next_step, /Stop polling/);
  assert.equal((await post("/api/poll", { timeout_ms: 5000 })).body.status, "ended");
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "One more thing" }] }));
  const again = await post("/api/poll", { timeout_ms: 2000 });
  assert.equal(again.body.status, "feedback");
  assert.equal(again.body.session_ended, undefined);
  tab.socket.close();
});

test("a scene is encrypted in Excalidraw's share format and reads back", async () => {
  const { decryptScene, encryptScene } = await import("../src/server/share.js");
  const scene = { type: "excalidraw", version: 2, elements: [{ id: "a", type: "rectangle", x: 1, y: 2 }], appState: {}, files: {} };
  const { payload, key } = await encryptScene(scene);
  assert.match(key, /^[\w-]{22}$/, "a 128-bit key, base64url");
  assert.equal(new DataView(payload.buffer).getUint32(0), 1);
  assert.equal(Buffer.from(payload).includes(Buffer.from("rectangle")), false, "the scene is not readable in the payload");
  assert.deepEqual(await decryptScene(payload, key), scene);
});

test("the standalone page holds the drawing, places HTML cards and escapes what it is given", async () => {
  const { buildHtmlPage } = await import("../src/server/share.js");
  const html = buildHtmlPage({
    title: 'Flow <script>alert(1)</script>',
    svg: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect/></svg>',
    width: 400,
    height: 300,
    cards: [{ x: 40, y: 50, width: 200, height: 100, html: '<b>"hi"</b><script>parent.x=1</script>' }],
  });
  assert.match(html, /^<!doctype html>/);
  assert.ok(html.includes("<title>Flow &lt;script&gt;alert(1)&lt;/script&gt;</title>"));
  assert.ok(html.includes('<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300">'));
  assert.ok(html.includes('sandbox="allow-scripts"') && html.includes("left:40px;top:50px;width:200px;height:100px"));
  assert.ok(html.includes("srcdoc=\"&lt;b&gt;&quot;hi&quot;&lt;/b&gt;&lt;script&gt;parent.x=1&lt;/script&gt;\""), "a card's page is an attribute value, never markup of the outer page");
  assert.equal(/https?:\/\/(?!www\.w3\.org)/.test(html), false, "nothing is loaded from the network");

  const { tidySvg } = await import("../src/server/share.js");
  const tidy = tidySvg('<g transform="translate(234.62072082141503 430.79129544116574)"><path d="M15.64 0.04 C-0.6193781238680174 5"/><text x="1.23456789">pi is 3.14159265358979</text></g>');
  assert.equal(tidy, '<g transform="translate(234.62 430.79)"><path d="M15.64 0.04 C-0.62 5"/><text x="1.23">pi is 3.14159265358979</text></g>', "geometry is rounded and text is left alone");
});

test("export needs a tab for a picture, and share reports what is published", async () => {
  const picture = await post("/api/export", { format: "html" });
  assert.equal(picture.status, 409);
  const copy = await post("/api/export", { format: "excalidraw", out: path.join(home, "copy.excalidraw") });
  assert.equal(JSON.parse(fs.readFileSync(copy.body.file, "utf8")).type, "excalidraw");
  assert.deepEqual((await post("/api/share", { kind: "status" })).body, { published: null });
  assert.equal((await post("/api/share", { kind: "unpublish" })).status, 400);
});

test("a tab's measured text size is kept and saved, and is not a user edit", async () => {
  const file = path.join(home, "repo", "measured.excalidraw");
  const opened = await post("/api/open", { board: file });
  const tab = await openTab(opened.body.url.split("/b/")[1]);
  await post("/api/draw", { board: file, elements: [{ id: "note", type: "text", x: 10, y: 20, text: "nightly and every 6 h" }] });
  const patch = await until(() => tab.seen.find((m) => m.type === "patch" && m.actor === "agent"), "the agent patch");
  const note = patch.elements.find((el) => el.id === "note");
  const before = tab.seen.length;

  // The server estimated the width. The tab has the font and reports what the text really takes.
  const real = { id: "note", version: note.version, x: 4, y: 20, width: note.width + 31, height: note.height, text: note.text };
  tab.socket.send(JSON.stringify({ type: "measured", elements: [real, { ...real, id: "note", version: note.version + 5, width: 1 }, { ...real, id: "missing" }, { ...real, width: "wide" }] }));
  tab.socket.send(JSON.stringify({ type: "send", notes: [{ text: "Looks right" }] }));
  const { body } = await post("/api/poll", { board: file, timeout_ms: 2000 });
  assert.equal(body.messages[0].text, "Looks right");
  assert.deepEqual(body.canvas_edits, [], "a measurement is not something the user did");
  assert.equal(tab.seen.slice(before).some((m) => m.type === "patch" || m.type === "pending"), false);

  await post("/api/save", { board: file });
  const saved = JSON.parse(fs.readFileSync(file, "utf8")).elements.find((el) => el.id === "note");
  assert.equal(saved.width, note.width + 31);
  assert.equal(saved.x, 4);
  assert.equal(saved.version, note.version);
  tab.socket.close();
});

test("the server stops at once while an agent waits in poll", async () => {
  const other = await startServer({ port: 0, file: path.join(home, "repo", "stop.excalidraw") });
  const waiting = fetch(`http://127.0.0.1:${other.port}/api/poll`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ timeout_ms: 20000 }) }).then(
    () => "answered",
    () => "dropped",
  );
  await new Promise((resolve) => setTimeout(resolve, 150));
  const started = Date.now();
  await Promise.race([other.close(), new Promise((_resolve, reject) => setTimeout(() => reject(new Error("the server was still open after 2 s")), 2000))]);
  assert.ok(Date.now() - started < 2000);
  assert.equal(await waiting, "dropped");
});

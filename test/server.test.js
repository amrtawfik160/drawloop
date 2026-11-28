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
const openTab = () =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base.replace("http", "ws")}/ws`, { origin: base });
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

test("opening another file switches boards and keeps each one's elements", async () => {
  const other = path.join(home, "repo", "other.excalidraw");
  const opened = await post("/api/open", { file: other });
  assert.equal(opened.body.elements, 0);
  const back = await post("/api/open", { file: boardFile });
  assert.equal(back.body.elements, 5);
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

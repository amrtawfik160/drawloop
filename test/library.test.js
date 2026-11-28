import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

const home = fs.mkdtempSync(path.join(os.tmpdir(), "drawloop-lib-"));
process.env.DRAWLOOP_HOME = home;
const { Board } = await import("../src/server/board.js");
const { diffScenes } = await import("../src/server/diff.js");
const { describeBoard, lintBoard } = await import("../src/server/describe.js");
const { findIcon, itemNames, listInstalled, panelItems, parseLibrary } = await import("../src/server/library.js");

// A library as the collection serves it: one named item of three elements, one unnamed item.
const part = (id, type, x, y, width, height, extra = {}) => ({ id, type, x, y, width, height, groupIds: ["g"], strokeColor: "#000", ...extra });
const library = {
  type: "excalidrawlib",
  version: 2,
  libraryItems: [
    { id: "i1", status: "published", name: "Queue", elements: [part("r", "rectangle", 1000, 500, 200, 100), part("l", "line", 1020, 550, 160, 0, { points: [[0, 0], [160, 0]] }), part("t", "text", 1060, 520, 80, 20, { text: "SQS", fontSize: 20 })] },
    { id: "i2", status: "published", elements: [part("e", "ellipse", 0, 0, 50, 50), part("n", "text", 5, 60, 40, 20, { text: "Bucket store", fontSize: 16 })] },
  ],
};
fs.mkdirSync(path.join(home, "libraries"), { recursive: true });
fs.writeFileSync(path.join(home, "libraries", "acme__cloud.excalidrawlib"), JSON.stringify(library));

after(() => fs.rmSync(home, { recursive: true, force: true }));

test("a library file is read into named items", () => {
  assert.deepEqual(parseLibrary(library).map((item) => item.name), ["Queue", "Bucket store"]);
  assert.deepEqual(listInstalled(), [{ id: "acme/cloud", items: 2 }]);
  assert.deepEqual(itemNames("acme/cloud", "buck"), ["Bucket store"]);
  assert.equal(findIcon("acme/cloud/queue").ref, "acme/cloud/Queue");
  assert.equal(findIcon("Bucket store").ref, "acme/cloud/Bucket store");
  assert.throws(() => findIcon("acme/cloud/Lambda"), /has no item "Lambda"/);
  assert.throws(() => findIcon("other/lib/Thing"), /is not installed/);
  assert.equal(panelItems()[0].id, "drawloop:acme/cloud:0");
});

test("an icon is drawn scaled, under one id, with a caption", () => {
  const board = new Board();
  const { created, errors } = board.draw([{ id: "q", type: "icon", icon: "acme/cloud/Queue", x: 100, y: 100, size: 100, label: "Jobs" }]);
  assert.deepEqual([created, errors], [["q"], []]);
  const anchor = board.get("q");
  const parts = board.iconParts("q");
  assert.equal(anchor.customData.icon, "acme/cloud/Queue");
  assert.equal(parts.length, 4, "three drawing elements and the caption");
  const box = parts.find((el) => el.type === "rectangle");
  assert.deepEqual([Math.round(box.width), Math.round(box.height)], [100, 50], "scaled so the longest side is 100");
  assert.equal(parts.find((el) => el.type === "line").points[1][0], 80);
  assert.ok(parts.every((el) => el.groupIds.at(-1) === anchor.groupIds[0]), "one group, so the user moves it as one");
  assert.ok(parts.every((el) => el.id !== "r" && el.id !== "l" && el.id !== "t"), "ids are new");
  assert.ok(box.x >= anchor.x && box.x + box.width <= anchor.x + anchor.width + 0.5);

  const text = describeBoard({ elements: board.list(), file: "x" });
  assert.match(text, /1 elements/);
  assert.match(text, /- icon q "Jobs" at \(100, 100\).*acme\/cloud\/Queue/);
  assert.deepEqual(lintBoard(board.list()), []);
});

test("arrows attach to an icon, and moving or erasing it takes its parts along", () => {
  const board = new Board();
  board.draw([
    { id: "q", type: "icon", icon: "Queue", x: 0, y: 0 },
    { id: "s", type: "rectangle", x: 400, y: 0, label: "Store" },
    { id: "w", type: "arrow", from: "q", to: "s" },
  ]);
  assert.equal(board.get("w").startBinding.elementId, "q");
  const before = board.iconParts("q").map((el) => el.x);
  board.draw([{ id: "q", x: 50, y: 20 }]);
  assert.deepEqual(board.iconParts("q").map((el) => el.x), before.map((x) => x + 50));
  board.draw([{ id: "q", label: "Jobs queue" }]);
  assert.ok(board.iconParts("q").some((el) => el.type === "text" && el.text === "Jobs queue"));
  board.erase(["q"]);
  assert.equal(board.iconParts("q").length, 0);
  assert.equal(board.get("w").startBinding, null);
});

test("the user moving an icon is one edit, and a dropped drawing is one line", () => {
  const board = new Board();
  board.draw([{ id: "q", type: "icon", icon: "Queue", x: 0, y: 0, label: "Jobs" }]);
  const shift = (el) => ({ ...el, x: el.x + 40, version: el.version + 1, versionNonce: 1 });
  board.applyUserPatch([board.get("q"), ...board.iconParts("q")].map(shift));
  assert.deepEqual(diffScenes(board.baseline, board.elements).summary, ['Moved icon "Jobs" (q) by (+40, +0) to (40, 0)']);
  board.markSeen();

  const dropped = ["a", "b", "c", "d"].map((id, i) => ({ id, type: i === 3 ? "text" : "line", text: i === 3 ? "Router" : undefined, x: 500 + i * 10, y: 300, width: 10, height: 10, groupIds: ["drop"], version: 1, versionNonce: 2, isDeleted: false, index: `c${i}` }));
  board.applyUserPatch(dropped);
  const { summary } = diffScenes(board.baseline, board.elements);
  assert.equal(summary.length, 1);
  assert.match(summary[0], /^Added a drawing of 4 grouped elements at \(500, 300\), with the text "Router"/);
});

test("layout gives an icon room for its drawing and caption", async () => {
  const board = new Board();
  await board.drawLaidOut(
    [
      { id: "q", type: "icon", icon: "Queue", label: "Jobs queue" },
      { id: "s", type: "icon", icon: "Bucket store", label: "Uploads" },
      { type: "arrow", from: "q", to: "s", label: "event" },
    ],
    "right",
  );
  const [q, s] = [board.get("q"), board.get("s")];
  assert.ok(q.x + q.width < s.x, "the icons do not touch");
  assert.deepEqual(lintBoard(board.list()), []);
});

test("the catalog lists each library once, under a known id shape, with items an agent can name", async () => {
  const { CATALOG, catalogFor, topicLibraries } = await import("../src/server/catalog.js");
  const ids = CATALOG.flatMap((entry) => entry.libraries.map((lib) => lib.id));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(CATALOG.map((entry) => entry.topic)).size, CATALOG.length);
  for (const entry of CATALOG) {
    assert.ok(entry.use_for.length > 10, entry.topic);
    for (const lib of entry.libraries) {
      assert.match(lib.id, /^[\w.-]+\/[\w.-]+$/);
      assert.ok(lib.items > 0 && lib.examples.length > 0, `${lib.id} has examples`);
    }
  }
  assert.deepEqual(catalogFor("kubernetes").map((entry) => entry.topic), ["kubernetes"]);
  assert.ok(catalogFor("lambda").some((entry) => entry.topic === "aws"));
  assert.ok(topicLibraries("AWS").includes("childishgirl/aws-architecture-icons"));
  assert.equal(topicLibraries("nonsense"), null);
});

test("a caption does not repeat the name the icon already shows", () => {
  const board = new Board();
  board.draw([
    { id: "a", type: "icon", icon: "Queue", x: 0, y: 0, label: "SQS\nretry queue" },
    { id: "b", type: "icon", icon: "Queue", x: 300, y: 0, label: "sqs" },
    { id: "c", type: "icon", icon: "Queue", x: 600, y: 0, label: "Jobs\nSQS" },
  ]);
  const captions = (id) => board.iconParts(id).filter((el) => el.type === "text" && el.text !== "SQS").map((el) => el.text);
  assert.deepEqual(captions("a"), ["retry queue"]);
  assert.deepEqual(captions("b"), []);
  assert.deepEqual(captions("c"), ["Jobs\nSQS"]);
  board.draw([{ id: "c", label: "SQS\ndead letters" }]);
  assert.deepEqual(captions("c"), ["dead letters"]);
});

test("layout names a missing library instead of blaming the layout", async () => {
  const board = new Board();
  await assert.rejects(
    board.drawLaidOut([{ id: "x", type: "icon", icon: "nobody/nothing/Thing", label: "Thing" }], "right"),
    (error) => /is not installed/.test(error.message) && !/layout failed/.test(error.message),
  );
});

test("the Library panel starts with the hand-added items and gets the installed ones on request", async () => {
  const { startServer } = await import("../src/server/index.js");
  const server = await startServer({ port: 0, file: path.join(home, "repo", "panel.excalidraw") });
  const base = `http://127.0.0.1:${server.port}`;
  try {
    const mine = [{ id: "hand-1", status: "unpublished", created: 1, elements: [part("m", "rectangle", 0, 0, 10, 10)] }];
    const saved = await fetch(`${base}/api/library/panel`, { method: "PUT", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ libraryItems: mine }) });
    assert.equal(saved.status, 200);
    const ids = async (query) => (await (await fetch(`${base}/api/library/panel${query}`)).json()).libraryItems.map((item) => item.id);
    assert.deepEqual(await ids("?own=1"), ["hand-1"]);
    assert.deepEqual(await ids(""), ["hand-1", "drawloop:acme/cloud:0", "drawloop:acme/cloud:1"]);
    assert.deepEqual(await ids("?id=acme/cloud"), ["drawloop:acme/cloud:0", "drawloop:acme/cloud:1"]);
  } finally {
    await server.close();
  }
});

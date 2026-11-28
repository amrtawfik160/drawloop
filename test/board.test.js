import assert from "node:assert/strict";
import { test } from "node:test";
import { Board } from "../src/server/board.js";
import { diffScenes } from "../src/server/diff.js";
import { describeBoard, lintBoard } from "../src/server/describe.js";

const diagram = () => {
  const board = new Board();
  board.draw([
    { id: "api", type: "rectangle", x: 0, y: 0, width: 160, height: 80, label: "API" },
    { id: "db", type: "ellipse", x: 400, y: 0, width: 160, height: 80, label: "DB" },
    { id: "wire", type: "arrow", from: "api", to: "db", label: "SQL" },
  ]);
  return board;
};

const userEdit = (board, id, change) => {
  const element = board.get(id);
  return board.applyUserPatch([{ ...element, ...change, version: element.version + 1, versionNonce: 1 }]);
};

test("draw creates shapes with bound labels and attached arrows", () => {
  const board = diagram();
  const api = board.get("api");
  const wire = board.get("wire");
  assert.equal(board.labelText(api).text, "API");
  assert.equal(board.labelText(api).containerId, "api");
  assert.equal(wire.startBinding.elementId, "api");
  assert.equal(wire.endBinding.elementId, "db");
  assert.ok(api.boundElements.some((b) => b.id === "wire" && b.type === "arrow"));
  assert.ok(wire.x > 160 && wire.x + wire.points[1][0] < 400, "the arrow runs between the two shapes");
  assert.ok(board.list().every((el) => typeof el.index === "string"), "every element has a z-order index");
});

test("an agent update moves the label and reroutes the arrow", () => {
  const board = diagram();
  const before = board.get("wire").version;
  const { updated, changed } = board.draw([{ id: "api", y: 300 }]);
  assert.deepEqual(updated, ["api"]);
  assert.ok(changed.some((el) => el.id === "wire"));
  assert.ok(board.get("wire").version > before);
  assert.ok(board.get("wire").y > 250, "the arrow starts at the moved shape");
  const label = board.labelText(board.get("api"));
  assert.ok(label.y > 300 && label.y < 380, "the label stays inside the shape");
});

test("draw reports a bad element and still draws the rest", () => {
  const board = new Board();
  const result = board.draw([
    { id: "a", type: "rectangle", x: 0, y: 0 },
    { type: "arrow", from: "a", to: "missing" },
    { type: "hexagon", x: 0, y: 0 },
  ]);
  assert.deepEqual(result.created, ["a"]);
  assert.equal(result.errors.length, 2);
  const errors = result.errors.map((e) => e.error).join("\n");
  assert.match(errors, /to "missing" is not an element on the board/);
  assert.match(errors, /unknown type "hexagon"/);
});

test("the diff reports user edits and leaves out agent writes", () => {
  const board = diagram();
  assert.equal(diffScenes(board.baseline, board.elements).count, 0);

  userEdit(board, "api", { x: 120 });
  board.draw([{ id: "db", backgroundColor: "#ffec99" }]);
  const diff = diffScenes(board.baseline, board.elements);
  assert.deepEqual(diff.summary, ['Moved rectangle "API" (api) by (+120, +0) to (120, 0)']);

  board.markSeen();
  assert.equal(diffScenes(board.baseline, board.elements).count, 0);
});

test("an agent write to an element keeps the user's unsent edit to it", () => {
  const board = diagram();
  userEdit(board, "api", { x: 120 });
  board.draw([{ id: "api", backgroundColor: "#a5d8ff" }]);
  const { summary } = diffScenes(board.baseline, board.elements);
  assert.equal(summary.length, 1);
  assert.match(summary[0], /^Moved rectangle "API"/);
});

test("the diff names relabels, deletions and hand-drawn marks", () => {
  const board = diagram();
  const label = board.labelText(board.get("db"));
  userEdit(board, label.id, { text: "Postgres", originalText: "Postgres" });
  userEdit(board, "wire", { isDeleted: true });
  board.applyUserPatch([
    { id: "circle", type: "ellipse", x: -20, y: -20, width: 200, height: 120, version: 1, versionNonce: 5, isDeleted: false, index: "b0", boundElements: null },
  ]);
  const { summary } = diffScenes(board.baseline, board.elements);
  assert.ok(summary.includes('Relabeled ellipse (db): "DB" → "Postgres"'));
  assert.ok(summary.some((line) => line.startsWith('Deleted arrow "SQL" (wire)')));
  assert.ok(summary.some((line) => line.startsWith("Added ellipse (circle)") && line.includes('around rectangle "API" (api)')));
});

test("user patches follow Excalidraw's rule: the higher version wins", () => {
  const board = diagram();
  const api = board.get("api");
  const stale = board.applyUserPatch([{ ...api, x: 999, version: api.version - 1 }]);
  assert.equal(stale.accepted.length, 0);
  assert.equal(stale.rejected[0].id, "api");
  assert.equal(board.get("api").x, 0);
  assert.equal(userEdit(board, "api", { x: 50 }).accepted.length, 1);
  assert.equal(board.get("api").x, 50);
});

test("erase removes labels and detaches arrows", () => {
  const board = diagram();
  const labelId = board.labelText(board.get("api")).id;
  board.erase(["api"]);
  assert.equal(board.get("api"), null);
  assert.equal(board.get(labelId), null);
  assert.equal(board.get("wire").startBinding, null);
  assert.equal(board.get("wire").endBinding.elementId, "db");
});

test("an erased id can be drawn again and wins over the deleted copy", () => {
  const board = diagram();
  const version = board.get("api").version;
  board.erase(["api"]);
  board.draw([{ id: "api", type: "rectangle", x: 0, y: 0, label: "API v2" }]);
  assert.ok(board.get("api").version > version);
});

test("html cards hold their page and take new html", () => {
  const board = new Board();
  board.draw([{ id: "card", type: "html", x: 0, y: 0, html: "<b>hi</b>" }]);
  const card = board.get("card");
  assert.equal(card.type, "iframe");
  assert.match(card.customData.generationData.html, /<body><b>hi<\/b><\/body>/);
  board.draw([{ id: "card", html: "<!doctype html><html><body>full</body></html>" }]);
  assert.equal(board.get("card").customData.generationData.html, "<!doctype html><html><body>full</body></html>");
});

test("lint finds overlaps, arrows through shapes and labels that do not fit", () => {
  const board = new Board();
  board.draw([
    { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 60 },
    { id: "b", type: "rectangle", x: 60, y: 20, width: 100, height: 60 },
    { id: "c", type: "rectangle", x: 400, y: 0, width: 100, height: 60 },
    { id: "mid", type: "rectangle", x: 230, y: 0, width: 80, height: 60 },
    { id: "tiny", type: "rectangle", x: 0, y: 300, width: 60, height: 30, label: "A long label that cannot fit in here" },
    { id: "line", type: "arrow", from: "b", to: "c" },
  ]);
  const warnings = lintBoard(board.list()).join("\n");
  assert.match(warnings, /rectangle \(a\) and rectangle \(b\) overlap/);
  assert.match(warnings, /arrow \(line\) passes through rectangle \(mid\)/);
  assert.match(warnings, /Label of rectangle "A long label[^"]*" \(tiny\) does not fit/);
});

test("describe lists elements, selection and unsent edits", () => {
  const board = diagram();
  userEdit(board, "api", { x: 40 });
  const text = describeBoard({
    elements: board.list(),
    file: "demo.excalidraw",
    selection: ["db"],
    pending: diffScenes(board.baseline, board.elements),
  });
  assert.match(text, /- rectangle api "API" at \(40, 0\) 160x80/);
  assert.match(text, /- arrow wire "SQL" api → db/);
  assert.match(text, /The user has selected: ellipse "DB" \(db\)/);
  assert.match(text, /User edits not sent to you yet/);
});

test("checkpoint restore brings back deleted elements and removes new ones", () => {
  const board = diagram();
  const saved = structuredClone(board.list());
  board.erase(["db"]);
  board.draw([{ id: "extra", type: "rectangle", x: 0, y: 400 }]);
  board.replaceWith(saved);
  assert.ok(board.get("db"));
  assert.equal(board.get("extra"), null);
  assert.equal(board.list().length, saved.length);
});

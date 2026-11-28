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
  const tiny = board.get("tiny");
  board.applyUserPatch([{ ...tiny, height: 30, version: tiny.version + 1, versionNonce: 1 }]);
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

test("layout places unplaced elements, sizes frames and routes right-angle arrows", async () => {
  const board = new Board();
  const result = await board.drawLaidOut(
    [
      { id: "region", type: "frame", name: "us-east-1" },
      { id: "client", type: "rectangle", label: "Clients" },
      { id: "api", type: "rectangle", label: "API\nport 8080", frameId: "region" },
      { id: "db", type: "ellipse", label: "PostgreSQL", frameId: "region" },
      { id: "in", type: "arrow", from: "client", to: "api", label: "HTTPS" },
      { id: "sql", type: "arrow", from: "api", to: "db" },
    ],
    "right",
  );
  assert.deepEqual(result.errors, []);
  const [region, client, api, db] = ["region", "client", "api", "db"].map((id) => board.get(id));
  assert.ok(client.x + client.width < api.x && api.x + api.width < db.x, "the flow runs left to right");
  for (const el of [api, db]) {
    assert.ok(el.x > region.x && el.y > region.y && el.x + el.width < region.x + region.width && el.y + el.height < region.y + region.height, `${el.id} sits inside its frame`);
  }
  const arrow = board.get("in");
  assert.equal(arrow.elbowed, true);
  assert.equal(arrow.startBinding.elementId, "client");
  assert.equal(arrow.endBinding.fixedPoint.length, 2);
  const tip = arrow.x + arrow.points[arrow.points.length - 1][0];
  assert.ok(tip < api.x && api.x - tip < 10, "the arrow stops just outside the shape it points at");
  assert.ok(arrow.x > client.x + client.width, "and starts just outside the shape it leaves");
  assert.deepEqual(lintBoard(board.list()), []);
});

test("a re-laid block that grows pushes what is below it", async () => {
  const board = new Board();
  await board.drawLaidOut([{ id: "top", type: "frame", name: "top" }, { id: "a", type: "rectangle", label: "A", frameId: "top" }], "right");
  const top = structuredClone(board.get("top"));
  board.draw([{ id: "below", type: "rectangle", x: top.x, y: top.y + top.height + 40, label: "Below" }]);
  const before = board.get("below").y;
  await board.drawLaidOut(
    [{ id: "top" }, { id: "a" }, { id: "b", type: "rectangle", label: "B", frameId: "top" }, { id: "c", type: "rectangle", label: "C", frameId: "top" }, { type: "arrow", from: "a", to: "b" }],
    "down",
  );
  const grown = board.get("top");
  assert.ok(grown.height > top.height);
  assert.ok(board.get("below").y > before, "the element below moved down");
  assert.ok(board.get("below").y >= grown.y + grown.height, "and it no longer sits under the frame");
});

test("an agent move of two connected shapes slides their arrow", () => {
  const board = new Board();
  board.draw([
    { id: "a", type: "rectangle", x: 0, y: 0, width: 100, height: 60 },
    { id: "b", type: "rectangle", x: 300, y: 200, width: 100, height: 60 },
    { id: "ab", type: "arrow", from: "a", to: "b", elbow: true },
  ]);
  const route = structuredClone(board.get("ab").points);
  const x = board.get("ab").x;
  board.draw([{ id: "a", x: 50 }, { id: "b", x: 350 }]);
  assert.deepEqual(board.get("ab").points, route);
  assert.equal(board.get("ab").x, x + 50);
});

test("a small agent move keeps a planned arrow route and only slides its ends", async () => {
  const board = new Board();
  await board.drawLaidOut(
    [
      { id: "a", type: "rectangle", label: "A" },
      { id: "b", type: "rectangle", label: "B" },
      { id: "c", type: "rectangle", label: "C" },
      { id: "ab", type: "arrow", from: "a", to: "b" },
      { id: "ac", type: "arrow", from: "a", to: "c" },
    ],
    "right",
  );
  const bent = ["ab", "ac"].map((id) => board.get(id)).find((arrow) => arrow.points.length >= 4);
  assert.ok(bent, "one of the two arrows has a jog");
  const count = bent.points.length;
  const target = board.get(bent.endBinding.elementId);
  board.draw([{ id: target.id, y: target.y + 12 }]);
  const moved = board.get(bent.id);
  assert.equal(moved.points.length, count, "the route kept its bends");
  const [lastX, lastY] = moved.points[moved.points.length - 1];
  const centerY = target.y + target.height / 2;
  assert.ok(Math.abs(moved.y + lastY - centerY) < 1.5, "the end follows the shape");
  assert.ok(Math.abs(moved.x + lastX - (target.x - 6)) < 1.5);
  for (let i = 1; i < moved.points.length; i += 1) {
    const [dx, dy] = [moved.points[i][0] - moved.points[i - 1][0], moved.points[i][1] - moved.points[i - 1][1]];
    assert.ok(Math.abs(dx) < 0.01 || Math.abs(dy) < 0.01, "every segment is still horizontal or vertical");
  }
});

test("a chart is drawn from data under one id and redrawn when the data changes", async () => {
  const { describeBoard: describe } = await import("../src/server/describe.js");
  const board = new Board();
  const made = board.draw([
    { id: "rev", type: "chart", chart: "column", title: "Revenue", unit: "k", x: 100, y: 100, data: [{ label: "Q1", value: 120 }, { label: "Q2", value: 180 }, { label: "Q3", value: 90 }] },
    { id: "note", type: "rectangle", x: 700, y: 150, label: "Why Q3 dipped" },
    { id: "link", type: "arrow", from: "note", to: "rev" },
  ]);
  assert.deepEqual(made.errors, []);
  const anchor = board.get("rev");
  const parts = board.iconParts("rev");
  assert.deepEqual([anchor.width, anchor.height], [420, 280]);
  assert.equal(parts.filter((el) => el.type === "rectangle").length, 3, "one bar per value");
  assert.ok(parts.some((el) => el.type === "text" && el.text === "Revenue"));
  assert.ok(parts.some((el) => el.type === "text" && el.text === "180k"));
  assert.ok(parts.every((el) => el.x >= anchor.x - 1 && el.x + el.width <= anchor.x + anchor.width + 1), "everything stays inside the chart's box");
  const bars = parts.filter((el) => el.type === "rectangle").sort((a, b) => a.x - b.x);
  assert.ok(bars[1].height > bars[0].height && bars[0].height > bars[2].height, "bar heights follow the values");
  assert.equal(board.get("link").endBinding.elementId, "rev");
  assert.match(describe({ elements: board.list(), file: "x" }), /- chart rev "Revenue" at \(100, 100\) 420x280 · column chart of 3 values/);

  board.draw([{ id: "rev", data: [{ label: "Q1", value: 1 }, { label: "Q2", value: 2 }] }]);
  assert.equal(board.iconParts("rev").filter((el) => el.type === "rectangle").length, 2);
  board.draw([{ id: "rev", x: 150 }]);
  assert.equal(board.get("rev").x, 150);
  board.erase(["rev"]);
  assert.equal(board.iconParts("rev").length, 0);
});

test("line, bar and pie charts draw, and bad chart data is refused with a reason", () => {
  const board = new Board();
  const result = board.draw([
    { id: "l", type: "chart", chart: "line", x: 0, y: 0, labels: ["Jan", "Feb", "Mar"], series: [{ name: "2025", values: [4, 6, 5] }, { name: "2026", values: [5, 9, 12] }] },
    { id: "b", type: "chart", chart: "bar", x: 500, y: 0, data: [{ label: "Postgres", value: 38 }, { label: "API", value: 212 }] },
    { id: "p", type: "chart", chart: "pie", x: 1000, y: 0, data: [{ label: "Web", value: 60 }, { label: "Mobile", value: 30 }, { label: "API", value: 10 }] },
    { id: "bad1", type: "chart", chart: "radar", x: 0, y: 400, data: [{ label: "a", value: 1 }] },
    { id: "bad2", type: "chart", x: 0, y: 400, data: [{ label: "a", value: "many" }] },
    { id: "bad3", type: "chart", x: 0, y: 400 },
  ]);
  assert.deepEqual(result.created, ["l", "b", "p"]);
  assert.equal(result.errors.length, 3);
  assert.match(result.errors.map((e) => e.error).join("\n"), /chart must be one of column, bar, line, pie[\s\S]*every chart value must be a number[\s\S]*a chart needs data/);
  assert.equal(board.iconParts("l").filter((el) => el.type === "line" && el.strokeWidth === 2).length, 2, "one line per series");
  assert.equal(board.iconParts("p").filter((el) => el.type === "line" && el.backgroundColor !== "transparent").length, 3, "one slice per value");
  assert.ok(board.iconParts("p").some((el) => el.type === "text" && el.text === "60%"));
  assert.equal(board.get("bad1"), null);
});

test("a laid-out arrow's label sits on the middle point of its route", async () => {
  const { centerRouteOn } = await import("../src/server/skeleton.js");
  const route = [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 200 }, { x: 300, y: 200 }];
  const padded = centerRouteOn(route, { x: 30, y: 4 });
  assert.equal(padded.length % 2, 1);
  assert.deepEqual(padded[(padded.length - 1) / 2], { x: 30, y: 0 }, "the middle point is the label's place, on the route");
  assert.ok(padded.every((p) => (p.y === 0 && p.x <= 100) || (p.x === 100 && p.y <= 200) || p.y === 200), "every added point lies on the route");

  const board = new Board();
  await board.drawLaidOut(
    [
      { id: "a", type: "rectangle", label: "A" },
      { id: "b", type: "rectangle", label: "B" },
      { id: "c", type: "rectangle", label: "C" },
      { id: "ab", type: "arrow", from: "a", to: "b", label: "first" },
      { id: "ac", type: "arrow", from: "a", to: "c", label: "second" },
    ],
    "right",
  );
  for (const id of ["ab", "ac"]) {
    const arrow = board.get(id);
    const label = board.labelText(arrow);
    const middle = arrow.points[(arrow.points.length - 1) / 2];
    assert.equal(arrow.points.length % 2, 1, `${id} has a middle point`);
    assert.ok(Math.abs(label.x + label.width / 2 - (arrow.x + middle[0])) < 1 && Math.abs(label.y + label.height / 2 - (arrow.y + middle[1])) < 1, `${id}'s label is centered on it`);
  }
  // A small move still keeps every segment horizontal or vertical.
  const b = board.get("b");
  board.draw([{ id: "b", y: b.y + 15 }]);
  for (const id of ["ab", "ac"]) {
    const { points } = board.get(id);
    for (let i = 1; i < points.length; i += 1) assert.ok(Math.abs(points[i][0] - points[i - 1][0]) < 0.01 || Math.abs(points[i][1] - points[i - 1][1]) < 0.01, `${id} segment ${i} stays straight`);
  }
});

test("layout keeps the listed direction when an arrow loops back, and starts below a pinned title", async () => {
  const board = new Board();
  const result = await board.drawLaidOut(
    [
      { id: "title", type: "text", x: 100, y: 20, text: "Request path", fontSize: 28 },
      { id: "sub", type: "text", x: 100, y: 62, text: "A note under the title", fontSize: 16 },
      { id: "f", type: "frame", name: "A chat question" },
      { id: "user", type: "rectangle", label: "Customer", frameId: "f" },
      { id: "app", type: "rectangle", label: "App", frameId: "f" },
      { id: "api", type: "rectangle", label: "API", frameId: "f" },
      { id: "model", type: "rectangle", label: "Model", frameId: "f" },
      { id: "stream", type: "rectangle", label: "Answer stream", frameId: "f" },
      { type: "arrow", from: "user", to: "app" },
      { type: "arrow", from: "app", to: "api" },
      { type: "arrow", from: "api", to: "model" },
      { type: "arrow", from: "model", to: "stream" },
      { id: "back", type: "arrow", from: "stream", to: "app", label: "answer" },
    ],
    "right",
  );
  assert.deepEqual(result.errors, []);
  const xs = ["user", "app", "api", "model", "stream"].map((id) => board.get(id).x);
  assert.deepEqual([...xs].sort((a, b) => a - b), xs, "the steps run left to right in the order they were listed");
  const back = board.get("back");
  assert.equal(back.startBinding.elementId, "stream");
  assert.equal(back.endBinding.elementId, "app");
  const tip = back.points[back.points.length - 1];
  const app = board.get("app");
  assert.ok(Math.abs(back.x + tip[0] - (app.x + app.width / 2)) < app.width, "the loop arrow ends at the step it returns to");
  const sub = board.get("sub");
  assert.ok(board.get("f").y - 30 > sub.y + sub.height, "the frame and its name sit below the title lines");
});

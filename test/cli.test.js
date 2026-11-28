import assert from "node:assert/strict";
import { test } from "node:test";
import { parseArgs } from "../src/cli.js";
import { findTool } from "../src/tools.js";

test("a yes-or-no flag takes a written true or false and leaves the other arguments alone", () => {
  const draw = findTool("draw");
  assert.deepEqual(parseArgs(draw, ["--clear", "true", "--elements", "[]"]), { clear: true, elements: [] });
  assert.deepEqual(parseArgs(draw, ["--clear", "false", "--layout", "right", "--elements", "[]"]), { clear: false, layout: "right", elements: [] });
  assert.deepEqual(parseArgs(draw, ["--clear", '[{"id":"a"}]']), { clear: true, elements: [{ id: "a" }] });
});

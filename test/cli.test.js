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

test("the plugin and the package carry the same version, and the plugin starts the published package", async () => {
  const fs = await import("node:fs");
  const read = (file) => JSON.parse(fs.readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
  const pkg = read("package.json");
  const plugin = read(".claude-plugin/plugin.json");
  assert.equal(plugin.version, pkg.version);
  assert.deepEqual(plugin.mcpServers.drawloop, { command: "npx", args: ["-y", `${pkg.name}@latest`, "mcp"] });
  assert.equal(read(".claude-plugin/marketplace.json").plugins[0].name, plugin.name);
});

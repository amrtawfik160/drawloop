import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ToolError, baseUrl, health, serverPort } from "./client.js";
import { VERSION, startServer } from "./server/index.js";
import { TOOLS, findTool } from "./tools.js";

function helpText() {
  const width = Math.max("install-skill".length, ...TOOLS.map((tool) => tool.name.length)) + 2;
  return [
    `drawloop ${VERSION}`,
    "A live Excalidraw board you draw on, with a chat where the user answers.",
    "",
    "Start here: `drawloop guide` prints the loop to follow. Read it before the first draw.",
    "",
    "Commands (the MCP server exposes the same names as tools):",
    ...TOOLS.map((tool) => `  ${tool.name.padEnd(width)}${tool.summary}`),
    "",
    "Server:",
    `  ${"serve".padEnd(width)}Run the board server in the foreground. Flags: --port, --file`,
    `  ${"mcp".padEnd(width)}Run the MCP stdio server`,
    `  ${"status".padEnd(width)}Show whether the board server is running`,
    `  ${"stop".padEnd(width)}Stop the board server`,
    `  ${"install-skill".padEnd(width)}Copy the drawloop skill into a skills folder. Default: .claude/skills`,
    "",
    "Arguments: pass JSON, `@file` to read a file, `-` to read stdin, or --flags.",
    `  drawloop draw '[{"id":"api","type":"rectangle","x":100,"y":100,"label":"API"}]'`,
    "  drawloop draw @diagram.json --clear",
    "  drawloop look --out board.png",
    '  drawloop poll --reply "Moved the cache next to the API."',
    "",
    "`drawloop <command> --help` shows that command's arguments.",
  ].join("\n");
}

function toolHelp(tool) {
  const properties = tool.inputSchema.properties ?? {};
  const lines = [`drawloop ${tool.name} ${tool.positional.map((p) => `[${p}]`).join(" ")}`.trimEnd(), "", tool.description];
  if (Object.keys(properties).length) {
    lines.push("", "Arguments:");
    for (const [name, schema] of Object.entries(properties)) {
      const kind = schema.enum ? schema.enum.join(" | ") : schema.type;
      lines.push(`  --${name} <${kind}>${schema.description ? `  ${schema.description}` : ""}`);
    }
  }
  return lines.join("\n");
}

function readSource(value) {
  if (value === "-") return fs.readFileSync(0, "utf8");
  if (value.startsWith("@")) return fs.readFileSync(value.slice(1), "utf8");
  return value;
}

function parseValue(raw, schema) {
  const text = readSource(raw);
  if (schema?.type === "string") return text;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

export function parseArgs(tool, argv) {
  const properties = tool.inputSchema.properties ?? {};
  const args = {};
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--") && token.length > 2) {
      const [flag, inline] = token.slice(2).split(/=(.*)/s);
      const name = flag.replace(/-/g, "_") in properties ? flag.replace(/-/g, "_") : flag;
      const schema = properties[name];
      if (inline !== undefined) args[name] = parseValue(inline, schema);
      // "--clear true" means the flag, never a value for the next argument. Read as a stray
      // word, "true" once replaced the elements of a draw, which then cleared the board.
      else if (schema?.type === "boolean" && /^(true|false)$/.test(argv[i + 1] ?? "")) args[name] = argv[(i += 1)] === "true";
      else if (schema?.type === "boolean" || i + 1 >= argv.length || argv[i + 1].startsWith("--")) args[name] = true;
      else args[name] = parseValue(argv[(i += 1)], schema);
    } else positionals.push(token);
  }
  tool.positional.forEach((spec, index) => {
    if (spec.endsWith("...")) {
      const name = spec.slice(0, -3);
      const rest = positionals.slice(index).flatMap((value) => {
        const parsed = parseValue(value, {});
        return Array.isArray(parsed) ? parsed.map(String) : [String(value)];
      });
      if (rest.length) args[name] = rest;
    } else if (positionals[index] !== undefined) {
      args[spec] = parseValue(positionals[index], properties[spec]);
    }
  });
  if (tool.name === "draw" && !args.elements && !process.stdin.isTTY) args.elements = parseValue("-", {});
  return args;
}

function fail(error) {
  const body = { error: error.message, ...(error instanceof ToolError && error.nextStep ? { next_step: error.nextStep } : {}) };
  process.stderr.write(`${JSON.stringify(body, null, 2)}\n`);
  process.exitCode = 1;
}

async function runTool(tool, argv) {
  if (argv.includes("--help") || argv.includes("-h")) return console.log(toolHelp(tool));
  const args = parseArgs(tool, argv);
  const result = await tool.run(args, {
    onWaiting: () => process.stderr.isTTY && process.stderr.write("."),
  });
  if (result.png) {
    const out = path.resolve(typeof args.out === "string" ? args.out : path.join(os.tmpdir(), "drawloop-board.png"));
    fs.writeFileSync(out, Buffer.from(result.png, "base64"));
    console.log(`${result.text}\n\nPNG written to ${out}`);
  } else if (result.text !== undefined) console.log(result.text);
  else console.log(JSON.stringify(result.data, null, 2));
}

async function serve(argv) {
  const flags = parseArgs({ inputSchema: { properties: { port: { type: "number" }, file: { type: "string" } } }, positional: ["file"] }, argv);
  const server = await startServer({ port: flags.port ?? serverPort(), file: flags.file });
  console.log(`drawloop ${VERSION} at ${server.url}`);
  const stop = () => server.close().then(() => process.exit(0));
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

function installSkill(argv) {
  const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../skills/drawloop");
  const target = path.join(path.resolve(argv[0] ?? ".claude/skills"), "drawloop");
  fs.rmSync(target, { recursive: true, force: true });
  fs.cpSync(source, target, { recursive: true });
  console.log(JSON.stringify({ installed: target }, null, 2));
}

export async function run(argv) {
  const [command, ...rest] = argv;
  try {
    if (!command || command === "help" || command === "--help" || command === "-h") return console.log(helpText());
    if (command === "--version" || command === "-v") return console.log(VERSION);
    if (command === "serve") return await serve(rest);
    if (command === "mcp") return await (await import("./mcp.js")).runMcp();
    if (command === "install-skill") return installSkill(rest);
    if (command === "status") {
      const running = await health();
      return console.log(JSON.stringify(running && !running.foreign ? { running: true, ...running } : { running: false, port: serverPort() }, null, 2));
    }
    if (command === "stop") {
      const running = await health();
      if (!running || running.foreign) return console.log(JSON.stringify({ stopped: false, reason: "not running" }));
      await fetch(`${baseUrl()}/shutdown`, { method: "POST" });
      return console.log(JSON.stringify({ stopped: true }));
    }
    const tool = findTool(command);
    if (!tool) throw new ToolError(`unknown command "${command}"`, "Run `drawloop --help` for the command list.");
    await runTool(tool, rest);
  } catch (error) {
    fail(error);
  }
}

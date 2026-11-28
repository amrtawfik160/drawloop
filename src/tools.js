import path from "node:path";
import { call, openBrowser } from "./client.js";
import { GUIDE_TOPICS, guide } from "./guide.js";
import { readCurrentBoard, writeCurrentBoard } from "./server/persist.js";

const POLL_CHUNK_MS = 100000;

const idList = { type: "array", items: { type: "string" } };

// The board this process opened last. An MCP server keeps it for its whole session. A CLI command
// is a new process each time, so it reads the pointer that open leaves for the working directory.
let openedBoard = null;

/**
 * Which board a call is for: the one named in the call, else the one this agent opened last.
 * The path is made absolute here, because the server runs in another directory.
 */
function boardFor(tool, args) {
  const named = args.board ?? (tool.name === "open" ? args.file : undefined);
  if (named) return path.resolve(String(named));
  return openedBoard ?? process.env.DRAWLOOP_BOARD ?? readCurrentBoard();
}

const api = (context, route, body = {}, options) => call(route, { ...body, board: context.board }, options);

/**
 * Every agent-facing operation, defined once. The MCP server exposes these as tools and the CLI
 * exposes them as commands with the same names and arguments.
 * `run` returns { data } for JSON output, plus { text } or { png } when the result is not JSON.
 */
export const TOOLS = [
  {
    name: "guide",
    summary: "How to use drawloop. Read it before the first draw.",
    description: "Returns the guide. Topic 'loop' is the workflow, 'elements' is the element format for draw, 'diagrams' is how to draw one that reads well, 'icons' is icon libraries and when to use them, 'html' is HTML cards.",
    positional: ["topic"],
    inputSchema: { type: "object", properties: { topic: { type: "string", enum: GUIDE_TOPICS } } },
    run: async (args, context) => ({ text: guide(args.topic) }),
  },
  {
    name: "open",
    summary: "Start or attach to the board and get its URL.",
    description:
      "Starts the board server if needed and returns the board's URL to give the user. Pass board to use a .excalidraw file as the board and save every change back to it. Your later calls go to this board. With no board the default one in ~/.drawloop is used.",
    positional: ["board"],
    inputSchema: {
      type: "object",
      properties: {
        board: { type: "string", description: "Path to a .excalidraw file. Created on the first change if missing. Each file is its own board with its own URL and chat." },
        browser: { type: "boolean", description: "Open the URL in the local browser when no tab has the board open. Default true." },
      },
    },
    run: async (args, context) => {
      const board = await api(context, "/api/open");
      // Later calls from this agent go to this board unless they name another.
      openedBoard = board.board;
      writeCurrentBoard(board.board);
      const opened = board.tabs === 0 && args.browser !== false && openBrowser(board.url);
      return {
        data: {
          ...board,
          next_step: opened
            ? "The board opened in the user's browser. Draw with draw, then wait for the user with poll."
            : board.tabs
              ? "The user has the board open. Draw with draw, then wait for the user with poll."
              : `Give the user this link to open the board: ${board.url}. Then draw, and wait for the user with poll.`,
        },
      };
    },
  },
  {
    name: "draw",
    summary: "Add elements, or change existing ones by id.",
    description:
      "Creates elements from a short form, and patches any element whose id already exists with only the fields given. The change shows on the user's board at once. Returns created and updated ids, and layout_warnings to fix. Read guide topic 'elements' for the format.",
    positional: ["elements"],
    inputSchema: {
      type: "object",
      properties: {
        elements: {
          type: "array",
          description: 'Elements in short form, such as {"id":"api","type":"rectangle","x":100,"y":100,"label":"API"} or {"type":"arrow","from":"api","to":"db"}.',
          items: { type: "object", additionalProperties: true },
        },
        layout: {
          type: "string",
          enum: ["right", "down", "left", "up"],
          description: "Lay the diagram out for you in this flow direction. Every element in the call without x and y gets a position, frames wrap their members, and arrows get right-angle routes.",
        },
        x: { type: "number", description: "With layout: left edge of the laid-out block. Default: beside the existing content." },
        y: { type: "number", description: "With layout: top edge of the laid-out block." },
        clear: { type: "boolean", description: "Erase the whole board first." },
      },
      required: ["elements"],
    },
    run: async (args, context) => {
      let elements = args.elements;
      if (elements && !Array.isArray(elements)) elements = Array.isArray(elements.elements) ? elements.elements : [elements];
      return { data: await api(context, "/api/draw", { elements, clear: args.clear === true, layout: args.layout, x: args.x, y: args.y }) };
    },
  },
  {
    name: "library",
    summary: "Find and install icon libraries: AWS, Azure, Kubernetes, UML and 200 more.",
    description:
      "Icons from the public Excalidraw library collection. action 'top' lists the recommended libraries by topic and what each is for. 'search' finds installed icons and libraries by words. 'install' downloads one library by id, or every recommended library of a topic. 'list' shows installed libraries. 'items' lists the item names of an installed library. Draw an icon with an element of type 'icon'. Read guide topic 'icons' first.",
    positional: ["action", "query"],
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["top", "search", "install", "list", "items"] },
        query: { type: "string", description: "Words to search for, such as 'lambda' or 'kubernetes pod'." },
        topic: { type: "string", description: "With install: a topic from action top, such as 'aws' or 'kubernetes'. Installs every recommended library of that topic." },
        id: { type: "string", description: "Library id from a search result, such as 'childishgirl/aws-architecture-icons'." },
      },
      required: ["action"],
    },
    run: async (args) => {
      const byId = args.action === "install" || args.action === "items";
      const id = args.id ?? (byId ? args.query : undefined);
      return { data: await call("/api/library", { action: args.action, query: byId && !args.id ? undefined : args.query, id: args.topic ? undefined : id, topic: args.topic }, { timeoutMs: 180000 }) };
    },
  },
  {
    name: "erase",
    summary: "Delete elements by id, or the whole board.",
    description: "Deletes the elements with these ids, with their labels. Arrows attached to a deleted shape stay and become unattached. Pass all: true to clear the board.",
    positional: ["ids..."],
    inputSchema: { type: "object", properties: { ids: idList, all: { type: "boolean" } } },
    run: async (args, context) => ({ data: await api(context, "/api/erase", { ids: args.ids, all: args.all === true }) }),
  },
  {
    name: "look",
    summary: "Read the board as text, and as a PNG with image.",
    description:
      "Returns every element with its id, label, position and size, the user's current selection, layout warnings, and user edits not sent yet. image: true adds a PNG and needs an open browser tab. json: true adds the raw Excalidraw elements.",
    positional: ["ids..."],
    inputSchema: {
      type: "object",
      properties: {
        ids: { ...idList, description: "Limit the output to these elements." },
        image: { type: "boolean", description: "Also return a PNG of the board." },
        json: { type: "boolean", description: "Also return raw Excalidraw elements." },
        dark: { type: "boolean", description: "Render the PNG in dark mode." },
        scale: { type: "number", description: "PNG scale, 1 to 3. Default 1." },
        out: { type: "string", description: "CLI only: write the PNG to this path." },
      },
    },
    run: async (args, context) => {
      const result = await api(context, "/api/look", {
        ids: args.ids,
        image: args.image === true || Boolean(args.out),
        json: args.json === true,
        dark: args.dark === true,
        scale: args.scale,
      });
      const text = args.json ? `${result.text}\n\n${JSON.stringify(result.elements)}` : result.text;
      return { text, png: result.png };
    },
  },
  {
    name: "mermaid",
    summary: "Convert Mermaid text into editable shapes on the board.",
    description:
      "Converts a Mermaid diagram into Excalidraw shapes and adds them to the board, where you and the user can edit each one. Needs an open browser tab. Flowcharts, sequence and class diagrams convert to shapes; other types arrive as one image.",
    positional: ["source"],
    inputSchema: {
      type: "object",
      properties: {
        source: { type: "string", description: "Mermaid source, such as 'flowchart LR\\n A[Client] --> B[API]'." },
        x: { type: "number", description: "Left edge for the new shapes. Default: right of the existing content." },
        y: { type: "number" },
      },
      required: ["source"],
    },
    run: async (args, context) => ({ data: await api(context, "/api/mermaid", { source: args.source, x: args.x, y: args.y }, { timeoutMs: 60000 }) }),
  },
  {
    name: "focus",
    summary: "Scroll the user's view to elements.",
    description: "Scrolls and zooms the user's board to these elements, or to the whole drawing when ids is empty. Use it to show the user what you changed.",
    positional: ["ids..."],
    inputSchema: { type: "object", properties: { ids: idList } },
    run: async (args, context) => ({ data: await api(context, "/api/focus", { ids: args.ids ?? [] }) }),
  },
  {
    name: "poll",
    summary: "Wait for the user's next message and canvas edits.",
    description:
      "Waits until the user presses Send. Returns their messages, the elements each one points at, and canvas_edits: what they changed on the board by hand. Pass reply to show a message in the chat first. Status 'waiting' means nothing arrived before the timeout: call poll again. Status 'ended' means the user closed the session: stop polling.",
    positional: [],
    inputSchema: {
      type: "object",
      properties: {
        reply: { type: "string", description: "A short message for the user, shown in the board's chat before waiting." },
        reply_ids: { ...idList, description: "Elements the reply is about. The user can click each one to jump to it." },
        reply_options: { type: "array", items: { type: "string" }, description: "Up to 6 short answers shown as buttons under the reply, when the reply is a question. The chosen one comes back as the user's next message." },
        timeout_seconds: { type: "number", description: "How long to wait. MCP default 300. The CLI waits with no limit." },
      },
    },
    run: async (args, context) => {
      const seconds = args.timeout_seconds ?? context.defaultPollSeconds ?? Infinity;
      const deadline = Date.now() + seconds * 1000;
      let reply = args.reply;
      for (;;) {
        const chunk = Math.max(0, Math.min(POLL_CHUNK_MS, deadline - Date.now()));
        const result = await api(context, "/api/poll", { reply, reply_ids: reply ? args.reply_ids : undefined, reply_options: reply ? args.reply_options : undefined, timeout_ms: chunk }, { timeoutMs: chunk + 20000 });
        reply = undefined;
        if (result.status !== "waiting") return { data: result };
        if (Date.now() >= deadline) {
          const where = result.tabs ? "The user has the board open." : `No browser tab has the board open. The user opens it at ${result.url}.`;
          return { data: { status: "waiting", next_step: `No message yet. ${where} Call poll again to keep waiting.` } };
        }
        context.onWaiting?.();
      }
    },
  },
  {
    name: "reply",
    summary: "Show a message in the board's chat without waiting.",
    description: "Posts a message from you into the chat beside the board and returns at once. Use poll with reply when you will wait for the user afterwards.",
    positional: ["text"],
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        ids: { ...idList, description: "Elements the message is about. The user can click each one to jump to it." },
        options: { type: "array", items: { type: "string" }, description: "Up to 6 short answers shown as buttons, when the message is a question." },
      },
      required: ["text"],
    },
    run: async (args, context) => ({ data: await api(context, "/api/reply", { text: args.text, ids: args.ids, options: args.options }) }),
  },
  {
    name: "export",
    summary: "Write the board to a file: a standalone HTML page, SVG or PNG.",
    description:
      "Writes the board to a file on this machine. format 'html' is one self-contained page with pan and zoom that opens in any browser and can be hosted anywhere. 'svg' and 'png' are images. 'excalidraw' is a copy of the board file. html, svg and png need an open browser tab. Returns the file path.",
    positional: ["format"],
    inputSchema: {
      type: "object",
      properties: {
        format: { type: "string", enum: ["html", "svg", "png", "excalidraw"], description: "Default html." },
        out: { type: "string", description: "Where to write the file. Default: next to the board file, with the format's extension." },
      },
    },
    run: async (args, context) => ({ data: await api(context, "/api/export", { format: args.format ?? "html", out: args.out ? path.resolve(String(args.out)) : undefined }, { timeoutMs: 60000 }) }),
  },
  {
    name: "share",
    summary: "Create a link to the board on another service. Only when the user asks.",
    description:
      "Sends the drawing to another service and returns a link. kind 'page' publishes a view-only page on ht-ml.app, public unless password is set, and publishing again updates the same address. 'excalidraw' uploads an encrypted copy to excalidraw.com that anyone with the link can open and edit as their own copy. 'unpublish' takes the page down. 'status' shows what is published. Run page or excalidraw only when the user asked for a link: the drawing leaves this machine. page needs an open browser tab.",
    positional: ["kind"],
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", enum: ["page", "excalidraw", "unpublish", "status"] },
        password: { type: "string", description: "With page: readers need this password. A page keeps its password once set." },
      },
      required: ["kind"],
    },
    run: async (args, context) => ({ data: await api(context, "/api/share", { kind: args.kind, password: args.password }, { timeoutMs: 90000 }) }),
  },
  {
    name: "checkpoint",
    summary: "Save, restore or list named copies of the board.",
    description: "action 'save' stores the current board under name. 'restore' puts that copy back on the board. 'list' returns the saved names.",
    positional: ["action", "name"],
    inputSchema: {
      type: "object",
      properties: { action: { type: "string", enum: ["save", "restore", "list"] }, name: { type: "string" } },
      required: ["action"],
    },
    run: async (args, context) => ({ data: await api(context, "/api/checkpoint", { action: args.action, name: args.name }) }),
  },
  {
    name: "save",
    summary: "Write the board to a .excalidraw file.",
    description: "Writes the board to disk now. Pass file to write a copy to another .excalidraw path. The open board saves itself after every change, so this is for copies.",
    positional: ["file"],
    inputSchema: { type: "object", properties: { file: { type: "string" } } },
    run: async (args, context) => ({ data: await api(context, "/api/save", { file: args.file ? path.resolve(String(args.file)) : undefined }) }),
  },
];

const BOARD_ARGUMENT = { type: "string", description: "Path of the board's .excalidraw file. Default: the board you opened last." };

for (const tool of TOOLS) {
  if (tool.name === "guide" || tool.name === "library") continue;
  tool.inputSchema.properties.board ??= BOARD_ARGUMENT;
  const run = tool.run;
  tool.run = (args = {}, context = {}) => run(args, { ...context, board: boardFor(tool, args) });
}

export function findTool(name) {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

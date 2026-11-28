import { call, openBrowser } from "./client.js";
import { GUIDE_TOPICS, guide } from "./guide.js";

const POLL_CHUNK_MS = 100000;

const idList = { type: "array", items: { type: "string" } };

/**
 * Every agent-facing operation, defined once. The MCP server exposes these as tools and the CLI
 * exposes them as commands with the same names and arguments.
 * `run` returns { data } for JSON output, plus { text } or { png } when the result is not JSON.
 */
export const TOOLS = [
  {
    name: "guide",
    summary: "How to use drawloop. Read it before the first draw.",
    description: "Returns the guide. Topic 'loop' is the workflow, 'elements' is the element format for draw, 'diagrams' is how to draw one that reads well, 'html' is HTML cards.",
    positional: ["topic"],
    inputSchema: { type: "object", properties: { topic: { type: "string", enum: GUIDE_TOPICS } } },
    run: async (args) => ({ text: guide(args.topic) }),
  },
  {
    name: "open",
    summary: "Start or attach to the board and get its URL.",
    description:
      "Starts the board server if needed and returns the board URL to give the user. Pass file to load a .excalidraw file and save every change back to it. With no file the board lives in ~/.drawloop.",
    positional: ["file"],
    inputSchema: {
      type: "object",
      properties: {
        file: { type: "string", description: "Path to a .excalidraw file. Created on the first change if missing." },
        browser: { type: "boolean", description: "Open the URL in the local browser when no tab has the board open. Default true." },
      },
    },
    run: async (args) => {
      const board = await call("/api/open", { file: args.file });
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
    run: async (args) => {
      let elements = args.elements;
      if (elements && !Array.isArray(elements)) elements = Array.isArray(elements.elements) ? elements.elements : [elements];
      return { data: await call("/api/draw", { elements, clear: args.clear === true, layout: args.layout, x: args.x, y: args.y }) };
    },
  },
  {
    name: "erase",
    summary: "Delete elements by id, or the whole board.",
    description: "Deletes the elements with these ids, with their labels. Arrows attached to a deleted shape stay and become unattached. Pass all: true to clear the board.",
    positional: ["ids..."],
    inputSchema: { type: "object", properties: { ids: idList, all: { type: "boolean" } } },
    run: async (args) => ({ data: await call("/api/erase", { ids: args.ids, all: args.all === true }) }),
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
    run: async (args) => {
      const result = await call("/api/look", {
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
    run: async (args) => ({ data: await call("/api/mermaid", { source: args.source, x: args.x, y: args.y }, { timeoutMs: 60000 }) }),
  },
  {
    name: "focus",
    summary: "Scroll the user's view to elements.",
    description: "Scrolls and zooms the user's board to these elements, or to the whole drawing when ids is empty. Use it to show the user what you changed.",
    positional: ["ids..."],
    inputSchema: { type: "object", properties: { ids: idList } },
    run: async (args) => ({ data: await call("/api/focus", { ids: args.ids ?? [] }) }),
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
    run: async (args, context = {}) => {
      const seconds = args.timeout_seconds ?? context.defaultPollSeconds ?? Infinity;
      const deadline = Date.now() + seconds * 1000;
      let reply = args.reply;
      for (;;) {
        const chunk = Math.max(0, Math.min(POLL_CHUNK_MS, deadline - Date.now()));
        const result = await call("/api/poll", { reply, reply_ids: reply ? args.reply_ids : undefined, reply_options: reply ? args.reply_options : undefined, timeout_ms: chunk }, { timeoutMs: chunk + 20000 });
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
    run: async (args) => ({ data: await call("/api/reply", { text: args.text, ids: args.ids, options: args.options }) }),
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
    run: async (args) => ({ data: await call("/api/checkpoint", { action: args.action, name: args.name }) }),
  },
  {
    name: "save",
    summary: "Write the board to a .excalidraw file.",
    description: "Writes the board to disk now. Pass file to write a copy to another .excalidraw path. The open board saves itself after every change, so this is for copies.",
    positional: ["file"],
    inputSchema: { type: "object", properties: { file: { type: "string" } } },
    run: async (args) => ({ data: await call("/api/save", { file: args.file }) }),
  },
];

export function findTool(name) {
  return TOOLS.find((tool) => tool.name === name) ?? null;
}

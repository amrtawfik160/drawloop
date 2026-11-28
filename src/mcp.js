import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { ensureServer } from "./client.js";
import { INSTRUCTIONS } from "./guide.js";
import { VERSION } from "./server/index.js";
import { TOOLS, findTool } from "./tools.js";

const MCP_POLL_SECONDS = 300;

/** The MCP stdio server. It holds no state: every tool call goes to the board server over HTTP. */
export async function runMcp() {
  const server = new Server({ name: "drawloop", version: VERSION }, { capabilities: { tools: {} }, instructions: INSTRUCTIONS });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: TOOLS.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const tool = findTool(request.params.name);
    if (!tool) return { isError: true, content: [{ type: "text", text: `Unknown tool ${request.params.name}` }] };
    const progressToken = request.params._meta?.progressToken;
    let ticks = 0;
    const context = {
      defaultPollSeconds: MCP_POLL_SECONDS,
      // A progress notification on each wait keeps clients from timing out a long poll.
      onWaiting: () => {
        if (progressToken === undefined) return;
        ticks += 1;
        extra.sendNotification({ method: "notifications/progress", params: { progressToken, progress: ticks, message: "Waiting for the user" } }).catch(() => {});
      },
    };
    try {
      const result = await tool.run(request.params.arguments ?? {}, context);
      const content = [{ type: "text", text: result.text ?? JSON.stringify(result.data, null, 2) }];
      if (result.png) content.push({ type: "image", data: result.png, mimeType: "image/png" });
      return { content };
    } catch (error) {
      const text = error.nextStep ? `${error.message}\nNext step: ${error.nextStep}` : error.message;
      return { isError: true, content: [{ type: "text", text }] };
    }
  });

  // Start the board server early so the first tool call does not pay for it.
  ensureServer().catch(() => {});
  await server.connect(new StdioServerTransport());
}

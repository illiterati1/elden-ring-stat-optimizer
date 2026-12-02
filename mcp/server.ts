/**
 * The calculator as a local MCP server (stdio), for agents without a browser: the page's WebMCP
 * tools, besides the view's, and a damage calculator. Build it with `npm run build:mcp`, then run
 * `node mcp/dist/server.js` (e.g. `claude mcp add elden-ring -- node <repo>/mcp/dist/server.js`).
 * The settings are held in memory, starting from the page's defaults each time.
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { createServerTools, loadGameData, McpHost } from "./host.ts";
import { createNodeWorker } from "./nodeWorker.ts";

const host = new McpHost(loadGameData(new URL("../../public/", import.meta.url)), createNodeWorker);
const tools = createServerTools(host);

const server = new Server(
  { name: "elden-ring-stat-calculator", version: "1.0.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, () => ({
  tools: tools.map(({ name, title, description, inputSchema, annotations }) => ({
    name,
    title,
    description,
    inputSchema: inputSchema ?? { type: "object" },
    annotations,
  })),
}));
server.setRequestHandler(CallToolRequestSchema, async ({ params }, { signal }) => {
  const tool = tools.find(({ name }) => name === params.name);
  try {
    if (!tool) throw new Error(`Unknown tool: ${params.name}`);
    const result = await tool.execute(params.arguments ?? {}, { signal });
    return { content: [{ type: "text", text: JSON.stringify(result) }] };
  } catch (error) {
    return {
      content: [{ type: "text", text: error instanceof Error ? error.message : String(error) }],
      isError: true,
    };
  }
});

await server.connect(new StdioServerTransport());
// The client closing its end is the end (the transport doesn't watch for it), and the workers'
process.stdin.on("end", () => {
  host.terminate();
  process.exit(0);
});

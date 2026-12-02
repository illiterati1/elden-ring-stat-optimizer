// Builds the MCP server (server.ts) and its optimizer worker for Node, with their dependencies
import { defineConfig } from "vite";

export default defineConfig({
  publicDir: false,
  ssr: { noExternal: true },
  build: {
    ssr: true,
    outDir: "mcp/dist",
    emptyOutDir: true,
    target: "node22",
    rollupOptions: {
      input: { server: "mcp/server.ts", optimizerWorker: "mcp/optimizerWorker.ts" },
      output: { format: "es", entryFileNames: "[name].js" },
    },
  },
});

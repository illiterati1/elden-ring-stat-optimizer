/** Runs optimizer.test.ts recording its optimizeBuild calls (test/record-optimizer-tests.ts) */
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "../vite.config.ts";

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      include: ["src/optimizer/optimizer.test.ts"],
      setupFiles: ["test/record-optimizer-tests.ts"],
    },
  }),
);

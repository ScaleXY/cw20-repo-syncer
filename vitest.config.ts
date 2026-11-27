import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-pool-workers";
import { defineConfig } from "vitest/config";
import { unstable_readConfig } from "wrangler";
import { MAX_QUEUE_RETRIES } from "./src/worker/env.ts";

const configPath = "./wrangler.jsonc";
const { queues } = unstable_readConfig({ config: configPath });
if (queues.consumers?.[0]?.max_retries !== MAX_QUEUE_RETRIES) {
  throw new Error("MAX_QUEUE_RETRIES must match the JOBS consumer's max_retries in wrangler.jsonc");
}

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    wrangler: { configPath },
    miniflare: {
      // The requested pool's bundled workerd is older than the deployment runtime.
      compatibilityDate: "2026-08-22",
      bindings: { TEST_MIGRATIONS: await readD1Migrations("./migrations") },
    },
  }))],
  test: {
    setupFiles: ["./test/setup.ts"],
    fileParallelism: false,
  },
});

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["specs/**/*.spec.ts"],
    fileParallelism: false,
    // The SDK's realtime client, which authWithOAuth2 uses, needs a global EventSource.
    execArgv: ["--experimental-eventsource"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});

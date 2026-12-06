import { defineConfig } from "vitest/config";

/**
 * Extended release suite (npm run test:release). Only run when preparing a
 * release — it boots real server processes, walks the whole API auth matrix
 * and performs backup round-trips. Not part of `npm run verify` or CI.
 */
export default defineConfig({
  test: {
    include: ["tests/release/**/*.test.ts"],
    testTimeout: 180_000,
    hookTimeout: 120_000,
    // Boot tests bind ports and wipe their own temp data dirs — no parallel
    // files to avoid races.
    fileParallelism: false,
  },
});

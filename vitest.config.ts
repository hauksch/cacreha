import { defineConfig } from "vitest/config";

/**
 * Default vitest config for repo-root runs. The extended release suite in
 * `tests/release/**` is intentionally excluded — it only runs via
 * `npm run test:release` (see vitest.release.config.ts). Workspace test runs
 * (`npm run test`) use their own workspace configs and are unaffected.
 */
export default defineConfig({
  test: {
    exclude: [
      "**/node_modules/**",
      "**/dist/**",
      "tests/release/**",
    ],
  },
});

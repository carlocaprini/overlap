import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";
process.env.OVERLAP_TEST_PASSWORD ||= randomBytes(24).toString("base64url");
const suites = ["access", "flows", "parity", "visual"].map((name, i) => ({
  name,
  port: 8791 + i,
  url: "http://127.0.0.1:" + (8791 + i),
}));
export default defineConfig({
  projects: suites.map((s) => ({
    name: s.name,
    testMatch: s.name + ".spec.ts",
    use: { baseURL: s.url },
  })),
  testDir: "tests/e2e",
  snapshotPathTemplate: "{testDir}/visual/{arg}{ext}",
  expect: {
    toHaveScreenshot: {
      animations: "disabled",
      maxDiffPixelRatio: 0.018,
      threshold: 0.25,
    },
  },
  fullyParallel: false,
  workers: 1,
  timeout: 60000,
  reporter: "list",
  use: {
    viewport: { width: 1280, height: 840 },
    trace: "off",
    timezoneId: "UTC",
  },
  webServer: suites.map((s) => ({
    command: "node scripts/local.mjs --test",
    url: s.url,
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      OVERLAP_TEST_PORT: String(s.port),
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_HIDE_BANNER: "true",
      WRANGLER_LOG_PATH: ".wrangler/logs",
    },
  })),
});

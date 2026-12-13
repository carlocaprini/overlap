import { defineConfig } from "@playwright/test";
import { randomBytes } from "node:crypto";
process.env.OVERLAP_TEST_PASSWORD ||= randomBytes(24).toString("base64url");
export default defineConfig({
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
    baseURL: "http://127.0.0.1:8791",
    viewport: { width: 1280, height: 840 },
    trace: "off",
    timezoneId: "UTC",
  },
  webServer: {
    command: "node scripts/local.mjs --test",
    url: "http://127.0.0.1:8791",
    reuseExistingServer: false,
    timeout: 60000,
    env: {
      WRANGLER_SEND_METRICS: "false",
      WRANGLER_LOG_PATH: ".wrangler/logs",
    },
  },
});

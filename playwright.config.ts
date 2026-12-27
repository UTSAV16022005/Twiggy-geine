import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
const baseURL = "http://127.0.0.1:38572";
export default defineConfig({
  testDir: "./e2e",
  timeout: 35000,
  expect: { timeout: 8000 },
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    channel: existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe")
      ? "chrome"
      : undefined,
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "desktop", use: { viewport: { width: 1366, height: 768 } } },
    {
      name: "mobile",
      use: {
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      },
    },
  ],
  webServer: {
    command: "node src/server.ts",
    url: baseURL + "/health",
    env: {
      PORT: "38572",
      HOST: "127.0.0.1",
      DATABASE_FILE: ":memory:",
      GEMINI_API_KEY: "",
      LLM_PROVIDER: "rules",
      LOCAL_MODEL: "",
      GEMINI_MODEL: "",
    },
    reuseExistingServer: false,
  },
});

import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";

const cdp = process.env.EXAMPLE_CDP_ENDPOINT || "http://127.0.0.1:39285";
if (cdp !== "http://127.0.0.1:39285") throw new Error("Only the dedicated local browser is allowed");

export default {
  tests: "tests/example.e2e.ts",
  workers: 1,
  timeout: 60_000,
  output: ".e2e/example-cdp",
  reporters: ["list", "junit", "markdown"],
  targets: [{ name: "example-cdp", engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai", connect: { cdpEndpoint: () => cdp } }),
    app: { url: "http://127.0.0.1:38085" } }],
} satisfies E2EConfig;

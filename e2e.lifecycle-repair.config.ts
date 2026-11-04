import type { E2EConfig } from "e2e";
import { web } from "@e2e-dev/web";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import fs from "node:fs";

const fixture = JSON.parse(fs.readFileSync(".private/lifecycle-repair/credentials.json", "utf8"));
if (fixture.origin !== "http://127.0.0.1:38085") throw new Error("This regression requires the isolated local fixture");
const key = process.env.MIMO_E2E_API_KEY || "";
const mimo = createOpenAICompatible({ name: "mimo", baseURL: "https://api.xiaomimimo.com/v1", apiKey: key, headers: { "api-key": key },
  supportsStructuredOutputs: true, transformRequestBody: (body) => ({ ...body, thinking: { type: "disabled" } }) });
const cdp = process.env.LIFECYCLE_BROWSER_CDP;
if (cdp && cdp !== "http://127.0.0.1:39285") throw new Error("Only the dedicated local browser is allowed");

export default {
  tests: "tests/lifecycle-positioning-repair.e2e.ts",
  workers: 1, retries: 0, timeout: 900_000,
  output: ".private/lifecycle-repair/browser",
  reporters: ["list", "markdown"],
  credentials: { member: { username: fixture.users.primary.username, password: fixture.users.primary.password } },
  targets: [{ name: "local-chromium", engine: web({ locale: "zh-CN", timezoneId: "Asia/Shanghai", ...(cdp ? { connect: { cdpEndpoint: () => cdp } } : {}) }), app: { url: fixture.origin } }],
  agents: { default: { model: mimo.chatModel("mimo-v2.6-flash"), maxModelCalls: 12, judgmentTimeout: 60_000,
    context: "Evaluate actual Chinese assistant replies against the user's exact statements. A tool result, generic completion, or Run success alone is insufficient. Never approve invented skills, ownership, salary facts, or fake expert collaboration." } },
} satisfies E2EConfig;

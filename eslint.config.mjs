import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // The agents key (ANTHROPIC_AGENTS_API_KEY) is read ONLY by the agents
  // gateway, so no existing feature can drift onto the watchers' budget and
  // no watcher can bypass the spend stop.
  {
    files: ["**/*.ts", "**/*.tsx"],
    ignores: ["app/lib/agents/gateway.ts", "tests/dashboard-client.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[property.name='ANTHROPIC_AGENTS_API_KEY'], Literal[value='ANTHROPIC_AGENTS_API_KEY']",
          message: "Only app/lib/agents/gateway.ts may read the agents key — call agentCall() instead.",
        },
        {
          selector: "NewExpression[callee.name='Anthropic']",
          message: "Do not create an Anthropic client here: use dashboardClient() (or agentCall() for a watcher) from app/lib/agents/gateway.ts so the call runs on the agents key and its spend is recorded.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Design canvas working files (not app code).
    "design-pro/**",
    "design-streamline/**",
    // Leftover copies of the whole project made by earlier work sessions, and
    // local working folders. Scanning them made a lint run take five minutes.
    ".claude/**",
    // An old design hand-off (a copy of some components) and the FactSet relay
    // that runs on its own server: neither is part of the site's build.
    "brief-redesign-sticky-command-bar/**",
    "factset-relay/**",
    "scripts/import-daily-values.js",
    "sia-samples/**",
    "meeting-notes/**",
    "gmail-apps-script-FULL.js",
  ]),
]);

export default eslintConfig;

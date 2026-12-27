import vinext from "vinext";
import { defineConfig } from "vite";
import hostingConfig from "./.openai/hosting.json";
import { readExecutionProfile } from "./scripts/execution-profile.mjs";
import { sites } from "./build/sites-vite-plugin";
import { dependencyInventory } from "./build/dependency-inventory";
import { connectorPreview } from "./build/connector-preview-plugin.mjs";

const SITE_CREATOR_PLACEHOLDER_DATABASE_ID =
  "00000000-0000-4000-8000-000000000000";

const { d1, r2 } = hostingConfig;

// macOS Seatbelt blocks FSEvents, so Codex previews need polling for HMR.
const isCodexSeatbeltSandbox = process.env.CODEX_SANDBOX === "seatbelt";
const managedLinux = readExecutionProfile() === "managed-linux";
const releaseProfile = process.env.TRIPTAB_RELEASE_PROFILE || 'app';
if (!['app', 'backup'].includes(releaseProfile)) throw new Error('Unknown TripTab release profile.');
const backupOnly = releaseProfile === 'backup';

const receiptAIOwnerEmail = (process.env.RECEIPT_AI_OWNER_EMAIL || "").trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(receiptAIOwnerEmail) || receiptAIOwnerEmail.length > 320) {
  throw new Error("Set RECEIPT_AI_OWNER_EMAIL to the verified owner's email before building TripTab.");
}

// R07 owner kill switch for background receipt resumes (lib/receipt-operations.ts
// backgroundResumeEnabled). Unset keeps them on. It can also be set in the
// Site's runtime environment; a build-time value is passed through here.
const receiptBackgroundResume = process.env.RECEIPT_BACKGROUND_RESUME?.trim();

const localBindingConfig = {
  main: backupOnly ? "./build/backup-worker.ts" : "./build/sites-worker.ts",
  vars: { RECEIPT_AI_OWNER_EMAIL: receiptAIOwnerEmail, ...(receiptBackgroundResume ? { RECEIPT_BACKGROUND_RESUME: receiptBackgroundResume } : {}) },
  // The pinned date predates Cloudflare's request.signal default. F-11 uses
  // that signal to notify a browser whose receipt finishes after disconnect.
  compatibility_flags: ["nodejs_compat", "enable_request_signal"],
  // Cloudflare-compatible output declares UTC maintenance every 15 minutes and
  // (R07) a per-minute resume of interrupted receipt readings, matched by
  // RECEIPT_RESUME_CRON in build/sites-worker.ts. Sites' production deployment
  // must separately confirm that both triggers are active.
  triggers: { crons: backupOnly ? [] : ["*/15 * * * *", "* * * * *"] },
  d1_databases: d1
    ? [
        {
          binding: d1,
          database_name: "site-creator-d1",
          database_id: SITE_CREATOR_PLACEHOLDER_DATABASE_ID,
        },
      ]
    : [],
  r2_buckets: r2
    ? [
        {
          binding: r2,
          bucket_name: "site-creator-r2",
        },
      ]
    : [],
};

export default defineConfig(async ({ command }) => {
  // Use Miniflare's local Request.cf placeholder unless fetching is requested.
  process.env.CLOUDFLARE_CF_FETCH_ENABLED ??= "false";
  process.env.WRANGLER_SEND_METRICS ??= "false";

  // Keep Wrangler and Miniflare state project-local. These are non-secret tool
  // settings; application environment belongs in ignored `.env*` files.
  process.env.WRANGLER_WRITE_LOGS ??= "false";
  process.env.WRANGLER_LOG_PATH ??= ".wrangler/logs";
  process.env.WRANGLER_REGISTRY_PATH ??= ".wrangler/dev-registry";
  process.env.MINIFLARE_REGISTRY_PATH ??= ".wrangler/registry";

  // Wrangler snapshots its log path while the Cloudflare plugin is imported.
  const { cloudflare } = await import("@cloudflare/vite-plugin");

  return {
    server: {
      ...(managedLinux
        ? { host: "0.0.0.0", allowedHosts: ["terminal.local"] }
        : {}),
      ...(isCodexSeatbeltSandbox
        ? { watch: { useFsEvents: false, usePolling: true } }
        : {}),
    },
    plugins: [
      ...(process.env.TRIPTAB_BUNDLE_INVENTORY_DIR ? [dependencyInventory(process.env.TRIPTAB_BUNDLE_INVENTORY_DIR)] : []),
      vinext(),
      sites({ mockAuth: !managedLinux, copyMigrations: !backupOnly }),
      connectorPreview(),
      cloudflare({
        viteEnvironment: { name: "rsc", childEnvironments: ["ssr"] },
        inspectorPort: false,
        config: {
          ...localBindingConfig,
          ...(command === "serve"
            ? {
                services: [
                  {
                    binding: "CONNECTORS",
                    service: "sites-connector-preview",
                    entrypoint: "ConnectorPreview",
                  },
                ],
              }
            : {}),
        },
        ...(command === "serve"
          ? {
              auxiliaryWorkers: [
                {
                  config: {
                    name: "sites-connector-preview",
                    main: "./build/connector-preview-worker.mjs",
                    compatibility_date: "2026-05-15",
                  },
                },
              ],
            }
          : {}),
      }),
    ],
  };
});

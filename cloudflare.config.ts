import { bindings, defineConfig, defineWorker } from "cf/config";
import { dashboardTarget } from "./config/dashboard-targets.mjs";

const target = dashboardTarget(process.env.ATLAS_DASHBOARD_TARGET);

export default defineConfig({
  worker: defineWorker({
    name: target.name,
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-11-18",
    workersDev: false,
    previewUrls: false,
    observability: {
      enabled: true,
      headSamplingRate: 0.1,
      redactQueryString: true,
      logs: { enabled: true, headSamplingRate: 0.1, persist: true, invocationLogs: false },
      traces: { enabled: true, headSamplingRate: 0.01, persist: true },
      issues: { enabled: true },
    },
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      OTYA_ID: bindings.worker({ worker: target.identity }),
      OPOINT_API: bindings.worker({ worker: target.api }),
    },
  }),
});

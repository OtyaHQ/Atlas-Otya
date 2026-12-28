import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "atlas-dashboard-staging",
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
      OTYA_ID: bindings.worker({ worker: "oid-staging" }),
      OPOINT_API: bindings.worker({ worker: "atlas-api-staging" }),
    },
  }),
});

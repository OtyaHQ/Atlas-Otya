import { bindings, defineConfig, defineWorker } from "cf/config";

export default defineConfig({
  worker: defineWorker({
    name: "atlas-dashboard-staging",
    entrypoint: "vinext/server/fetch-handler",
    compatibilityDate: "2026-11-18",
    workersDev: false,
    previewUrls: false,
    assets: {
      htmlHandling: "none",
      notFoundHandling: "none",
      runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
    },
    env: {
      ASSETS: bindings.assets(),
      OTYA_ID: bindings.worker({ worker: "oid-staging" }),
      OPOINT_API: bindings.worker({ worker: "opoint-api-staging" }),
    },
  }),
});

import { bindings, defineConfig, defineWorker } from "cf/config";

// One dashboard implementation, with explicit and isolated release targets.
// Vite's conventional production build is NOT a production deployment target.
const staging = {
  name: "atlas-dashboard-staging",
  identity: { worker: "oid-staging" },
  business: { worker: "atlas-api-staging" },
};
const production = {
  name: "atlas-dashboard",
  identity: { worker: "oid" },
  business: { worker: "opoint" },
};

export default defineConfig(({ mode = "staging", isPreview }) => {
  if (!["development", "production", "staging", "atlas-production", "test"].includes(mode)) {
    throw new Error("Unknown Atlas dashboard build mode");
  }
  if (mode === "atlas-production" && isPreview) {
    throw new Error("Atlas production dashboard cannot be previewed");
  }
  const target = mode === "atlas-production" ? production : staging;
  return {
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
        OTYA_ID: bindings.worker(target.identity),
        OPOINT_API: bindings.worker(target.business),
      },
    }),
  };
});

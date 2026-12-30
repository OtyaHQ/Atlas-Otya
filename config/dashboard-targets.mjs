// All dashboard environments use the same UI and application entrypoint.
// Only the Worker name and private identity/API targets differ.
const targets = Object.freeze({
  staging: Object.freeze({
    name: "atlas-dashboard-staging",
    identity: "oid-staging",
    api: "atlas-api-staging",
  }),
  production: Object.freeze({
    name: "atlas-dashboard",
    identity: "oid",
    api: "opoint",
  }),
});

/**
 * Safe default for existing local/staging builds. Production is always explicit.
 * @param {string | undefined} target
 */
export function dashboardTarget(target) {
  if (target === undefined || target === "staging") return targets.staging;
  if (target === "production") return targets.production;
  throw new Error("Unknown Atlas dashboard target; expected staging or production");
}

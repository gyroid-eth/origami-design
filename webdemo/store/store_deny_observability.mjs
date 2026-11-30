import {
  allStoreRouteApiNames,
  STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS,
} from "./store_route_metadata.mjs";

export { STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS } from "./store_route_metadata.mjs";

function fail(code, message, detail = {}) {
  const error = new Error(message);
  error.name = "StoreModeApiRoutingError";
  error.code = code;
  Object.assign(error, detail);
  throw error;
}

function sortedUnique(values, label) {
  const normalized = Array.from(values || [], (value) => String(value));
  if (new Set(normalized).size !== normalized.length) {
    fail("duplicate_store_api_classification", `${label} contains duplicates`, { label });
  }
  return normalized.sort();
}

// Derived from browser-safe route metadata, never copied into a second allowlist.
export const STORE_MODE_ROUTED_API_METHODS = allStoreRouteApiNames();

export function validateStoreModeApiRouting({
  api,
  migration,
  routedMethods = STORE_MODE_ROUTED_API_METHODS,
  intentionallyUnroutedMethods = STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS,
} = {}) {
  if (!api || typeof api !== "object" || !migration || typeof migration !== "object") {
    throw new TypeError("store-mode API routing validation requires api and migration");
  }
  const routed = sortedUnique(routedMethods, "routedMethods");
  const registryRouted = sortedUnique(STORE_MODE_ROUTED_API_METHODS, "registryRoutedMethods");
  if (JSON.stringify(routed) !== JSON.stringify(registryRouted)) {
    fail("store_route_registry_mismatch", "routed API methods must be derived from command registry implementations", {
      routed,
      registryRouted,
    });
  }
  const intentionallyUnrouted = sortedUnique(intentionallyUnroutedMethods, "intentionallyUnroutedMethods");
  const routedSet = new Set(routed);
  const intentionallyUnroutedSet = new Set(intentionallyUnrouted);
  for (const method of routed) {
    if (intentionallyUnroutedSet.has(method)) {
      fail("ambiguous_store_api_classification", `${method} is both routed and intentionally unrouted`, { method });
    }
    if (!(method in migration)) {
      fail("store_route_missing_migration", `${method} has a store route but no API migration classification`, { method });
    }
    if (!["dispatch", "runtime-only"].includes(migration[method])) {
      fail("invalid_store_route_classification", `${method} cannot be routed with class ${migration[method]}`, { method });
    }
    if (typeof api[method] !== "function") fail("store_route_missing_api", `store route API is missing: ${method}`, { method });
  }
  for (const method of intentionallyUnrouted) {
    if (migration[method] !== "dispatch") {
      fail("invalid_intentionally_unrouted_api", `${method} must be an explicit dispatch migration`, { method });
    }
    if (typeof api[method] !== "function") fail("dispatch_facade_missing", `dispatch facade is missing: ${method}`, { method });
  }
  for (const [method, classification] of Object.entries(migration)) {
    if (typeof api[method] !== "function") fail("migration_api_missing", `migration manifest API is missing: ${method}`, { method });
    if (classification !== "dispatch") continue;
    const count = Number(routedSet.has(method)) + Number(intentionallyUnroutedSet.has(method));
    if (count !== 1) {
      fail("unclassified_store_dispatch_api", `${method} must be explicitly routed or intentionally unrouted`, { method });
    }
  }
  return Object.freeze({
    routed: Object.freeze(routed),
    intentionallyUnrouted: Object.freeze(intentionallyUnrouted),
  });
}

export function installStoreModeApiDenyGuards({
  api,
  migration,
  recordDeny,
  routedMethods = STORE_MODE_ROUTED_API_METHODS,
  intentionallyUnroutedMethods = STORE_MODE_INTENTIONALLY_UNROUTED_API_METHODS,
} = {}) {
  if (!api || typeof api !== "object" || !migration || typeof migration !== "object" || typeof recordDeny !== "function") {
    throw new TypeError("store-mode deny guards require api, migration, and recordDeny");
  }
  const classification = validateStoreModeApiRouting({ api, migration, routedMethods, intentionallyUnroutedMethods });
  const guarded = [];
  for (const method of classification.intentionallyUnrouted) {
    Object.defineProperty(api, method, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: function storeModeDeniedFacade(...args) {
        recordDeny(method, "legacy_command_blocked_in_store_mode", { argsCount: args.length });
        return false;
      },
    });
    guarded.push(method);
  }
  return Object.freeze(guarded.sort());
}

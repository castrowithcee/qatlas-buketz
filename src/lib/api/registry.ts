import type { Endpoint } from "./contract";

/**
 * Joins the endpoints of all areas. Throws for a method and path described twice, whatever the
 * parameters are called, and for a path whose parameters do not match its params schema.
 */
export function collectEndpoints(
  areas: readonly (readonly Endpoint[])[],
): Endpoint[] {
  const seen = new Set<string>();
  const endpoints = areas.flat();
  for (const { method, path, params } of endpoints) {
    const key = `${method} ${path.replace(/\{[^}]*\}/g, "{}")}`;
    if (seen.has(key)) throw new Error(`Duplicate endpoint: ${method} ${path}`);
    seen.add(key);
    const inPath = [...path.matchAll(/\{([^}]*)\}/g)].map((m) => m[1]!).sort();
    const described = Object.keys(params?.shape ?? {}).sort();
    if (inPath.join() !== described.join()) {
      throw new Error(`Path parameters do not match: ${method} ${path}`);
    }
  }
  return endpoints;
}

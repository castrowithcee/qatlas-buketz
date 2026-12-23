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

export type FoundEndpoint = {
  endpoint: Endpoint;
  params: Record<string, string>;
};

/**
 * The endpoint for a method and path. Where a fixed part and a parameter both match, the fixed part
 * wins, as it does for the routes.
 */
export function findEndpoint(
  described: readonly Endpoint[],
  method: string,
  path: string,
): FoundEndpoint | null {
  const segments = path.split("/");
  let found: FoundEndpoint | null = null;
  for (const endpoint of described) {
    if (endpoint.method !== method) continue;
    const template = endpoint.path.split("/");
    if (template.length !== segments.length) continue;
    const params: Record<string, string> = {};
    const matches = template.every((part, index) => {
      const segment = segments[index]!;
      const name = /^\{(.+)\}$/.exec(part)?.[1];
      if (name === undefined) return part === segment;
      params[name] = segment;
      return segment !== "";
    });
    if (!matches) continue;
    if (
      !found ||
      Object.keys(params).length < Object.keys(found.params).length
    ) {
      found = { endpoint, params };
    }
  }
  return found;
}

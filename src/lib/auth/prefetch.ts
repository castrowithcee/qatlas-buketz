/**
 * Whether a browser asks for something that nobody has opened yet. What stands in a page of somebody
 * else can make it do so with the cookies of this app. Next.js loads ahead with a header of its own.
 */
export const isBrowserPrefetch = (headers: Headers): boolean =>
  ["sec-purpose", "purpose", "x-moz"].some((name) =>
    /prefetch|prerender/i.test(headers.get(name) ?? ""),
  );

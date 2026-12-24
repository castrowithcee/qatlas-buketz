/** What public pages, their files and images answer. src/proxy.ts adds what all of them have in common. */

export const notPublicTitle = "Diese Seite ist nicht verfügbar";

/** One answer for everything that is not public, whatever the reason. */
export const notPublic = (): Response =>
  Response.json(
    { error: "not_found" },
    { status: 404, headers: { "X-Robots-Tag": "noindex, nofollow" } },
  );

export function publicContent(
  response: Response,
  searchable: boolean,
): Response {
  if (!searchable) response.headers.set("X-Robots-Tag", "noindex, nofollow");
  return response;
}

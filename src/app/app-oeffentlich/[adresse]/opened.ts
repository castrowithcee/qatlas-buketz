import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { openPublicApp } from "@/lib/apps";
import { appAddressPath, ENTRY_PARAM } from "@/lib/auth/routes";

/** Shared by the layout and the page of one request, so that nothing is read twice. */
const read = cache(openPublicApp);

/** The app as everybody gets it. src/proxy.ts leads here only as long as it is public. */
export async function requirePublicApp(asked: string) {
  const app = await read(asked);
  // It has just ended. The address tells what is there instead.
  if (!app) redirect(appAddressPath(asked));
  return app;
}

/**
 * With the page, the first one without an id and null when there is none at all. 404 for every other id, whether there
 * is such a page or not.
 */
export async function requirePublicPage({
  adresse,
  pageId,
}: {
  adresse: string;
  pageId?: string;
}) {
  const app = await requirePublicApp(adresse);
  const page = pageId
    ? app.pages.find(({ id }) => id === pageId)
    : (app.pages[0] ?? null);
  if (page === undefined) notFound();
  return { app, page };
}

/** From an address that the app had before, its id among them, to the one it has now. */
export async function leadToPublicAddress(
  { adresse, pageId }: { adresse: string; pageId?: string },
  search: Promise<{ [ENTRY_PARAM]?: string | string[] }>,
) {
  const { address } = await requirePublicApp(adresse);
  if (address === adresse) return;
  const entry = (await search)[ENTRY_PARAM];
  const query =
    typeof entry === "string"
      ? `?${new URLSearchParams({ [ENTRY_PARAM]: entry })}`
      : "";
  redirect(appAddressPath(address, pageId) + query);
}

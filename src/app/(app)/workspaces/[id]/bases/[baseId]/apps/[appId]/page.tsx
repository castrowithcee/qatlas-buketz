import { notFound, redirect } from "next/navigation";
import { getBaseApp } from "@/lib/apps";
import { appAddressPath, baseAppsPath } from "@/lib/auth/routes";
import { requireBase } from "../../base";

/** Leads on to the app. One that is not published can only be seen in the list, by whoever manages the base. */
export default async function BaseAppEntryPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string; appId: string }>;
}) {
  const { id, baseId, appId } = await params;
  const { actor } = await requireBase(id, baseId);
  const app = await getBaseApp(actor, baseId, appId);
  if (!app) notFound();
  redirect(
    app.publishedAt
      ? appAddressPath(app.address ?? app.id)
      : baseAppsPath(id, baseId),
  );
}

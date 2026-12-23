import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { projectSettingsPath } from "@/lib/auth/routes";
import { listWebhooks } from "@/lib/webhooks";
import { requireProject } from "../../project";
import { deliveryPage } from "./delivery-data";
import { CreateWebhookForm, WebhookList } from "./forms";

export const metadata: Metadata = { title: "Webhooks – Buketz" };

export default async function ProjectWebhooksPage({
  params,
}: {
  params: Promise<{ id: string; projectId: string }>;
}) {
  const { id, projectId } = await params;
  const { session, actor, project } = await requireProject(id, projectId);
  // Refused without project.manage, like the other settings pages.
  const result = await listWebhooks(actor, project.id);
  if (result.status !== "ok") notFound();
  const webhooks = await Promise.all(
    result.items.map(async (webhook) => ({
      ...webhook,
      log: (await deliveryPage(actor, projectId, webhook.id, null)) ?? {
        items: [],
        next: null,
      },
    })),
  );
  return (
    <>
      <Link
        href={projectSettingsPath(id, projectId)}
        className="min-h-target flex items-center self-start text-sm underline"
      >
        Zurück zu den Einstellungen
      </Link>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Webhooks</h2>
        <p className="text-muted text-sm">
          Buketz meldet gewählte Ereignisse des Projekts signiert an eine
          Adresse, zum Beispiel an Make oder n8n.
        </p>
        <WebhookList
          projectId={projectId}
          selfId={session.user.id}
          webhooks={webhooks}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">Neuer Webhook</h2>
        <CreateWebhookForm projectId={projectId} />
      </section>
    </>
  );
}

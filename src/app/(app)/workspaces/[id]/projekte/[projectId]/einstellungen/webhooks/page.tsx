import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Disclosure } from "@/app/_ui/section";
import { listWebhooks } from "@/lib/webhooks";
import { requireProject } from "../../project";
import { deliveryPage } from "./delivery-data";
import { CreateWebhookForm, WebhookList } from "./forms";

export const metadata: Metadata = { title: "Webhooks – Qatlas One" };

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
    <section className="flex flex-col gap-3">
      <h2 className="sr-only">Webhooks</h2>
      <p className="text-muted text-sm">
        Qatlas One meldet gewählte Ereignisse des Projekts signiert an eine
        Adresse, zum Beispiel an Make oder n8n.
      </p>
      <Disclosure
        chevron={false}
        summary={
          <>
            <Icon name="plus" />
            Webhook
          </>
        }
        summaryClass={`${buttonClass("primary")} w-fit`}
      >
        <div className="pt-2 pb-4">
          <CreateWebhookForm projectId={projectId} />
        </div>
      </Disclosure>
      <WebhookList
        projectId={projectId}
        selfId={session.user.id}
        webhooks={webhooks}
      />
    </section>
  );
}

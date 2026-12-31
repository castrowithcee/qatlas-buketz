import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { buttonClass } from "@/app/_ui/button";
import { Icon } from "@/app/_ui/icons";
import { Disclosure } from "@/app/_ui/section";
import { listBaseTrash } from "@/lib/bases";
import { listBaseWebhooks } from "@/lib/webhooks";
import { requireBaseTables } from "../../base";
import { deliveryPage } from "./delivery-data";
import { CreateWebhookForm, WebhookList } from "./forms";

export const metadata: Metadata = { title: "Webhooks – Qatlas One" };

export default async function BaseWebhooksPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { session, actor, tables } = await requireBaseTables(id, baseId);
  // Refused without project.manage, like the other settings pages.
  const result = await listBaseWebhooks(actor, baseId);
  if (result.status !== "ok") notFound();
  const trash = await listBaseTrash(actor, baseId, {
    kinds: ["table"],
    limit: 500,
    after: null,
  });
  const choices = {
    tables: tables.map(({ id, name }) => ({ id, name })),
    trashed: Object.fromEntries(
      trash.status === "ok"
        ? trash.items.map(({ id, name }) => [id, name])
        : [],
    ),
  };
  const webhooks = await Promise.all(
    result.items.map(async (webhook) => ({
      ...webhook,
      log: (await deliveryPage(actor, baseId, webhook.id, null)) ?? {
        items: [],
        next: null,
      },
    })),
  );
  return (
    <section className="flex flex-col gap-3">
      <h2 className="sr-only">Webhooks</h2>
      <p className="text-muted text-sm">
        Qatlas One meldet gewählte Ereignisse der Einträge signiert an eine
        Adresse, zum Beispiel an Make oder n8n. Ein Import meldet nichts. Von
        verknüpften Einträgen und Dateien, die das Konto des Webhooks nicht
        sieht, nennt die Nachricht nur die Anzahl.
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
          <CreateWebhookForm baseId={baseId} choices={choices} />
        </div>
      </Disclosure>
      <WebhookList
        baseId={baseId}
        choices={choices}
        selfId={session.user.id}
        webhooks={webhooks}
      />
    </section>
  );
}

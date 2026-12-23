import type { Metadata } from "next";
import Link from "next/link";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { ADMIN_PATH } from "@/lib/auth/routes";
import { readInstanceSetting } from "@/lib/instance-settings";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { LinkPreviewsForm } from "./link-previews-form";
import { NetworksForm } from "./networks-form";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

export default async function InstanceSettingsPage() {
  await requireInstanceAdmin();
  const allowed = await readInstanceSetting("webhooks.allowed_networks");
  const previews = await readInstanceSetting("link_previews.enabled");
  return (
    <AppPage title="Einstellungen">
      <Link href={ADMIN_PATH} className={`${buttonClass("quiet")} self-start`}>
        Zur Administration
      </Link>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Webhooks</h2>
        <NetworksForm
          networks={allowed.value.join("\n")}
          version={allowed.version}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">Link-Vorschau</h2>
        <LinkPreviewsForm enabled={previews.value} version={previews.version} />
      </section>
    </AppPage>
  );
}

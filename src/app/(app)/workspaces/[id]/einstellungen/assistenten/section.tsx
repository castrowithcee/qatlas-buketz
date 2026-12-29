import { headers } from "next/headers";
import Link from "next/link";
import { getAssistantSettings } from "@/lib/assistants/settings";
import { getSessionActor } from "@/lib/auth/access";
import { TOTP_SETUP_PATH } from "@/lib/auth/routes";
import { allowAssistantAction } from "./actions";
import { AssistantSwitches } from "./switches";

/** The section „Verbindung mit Assistenten“ of the settings of a workspace. Nothing for whoever does not decide it. */
export async function AssistantSettingsSection({
  workspaceId,
}: {
  workspaceId: string;
}) {
  const actor = await getSessionActor(await headers());
  const found = actor && (await getAssistantSettings(actor, workspaceId));
  if (!found || (found.status !== "ok" && found.status !== "totp_required")) {
    return null;
  }
  return (
    <section
      aria-labelledby="assistenten"
      className="flex flex-col gap-3 text-sm"
    >
      <h2 id="assistenten" className="text-base font-semibold">
        Verbindung mit Assistenten
      </h2>
      <p className="text-muted">
        Mitglieder können ihren eigenen Assistenten verbinden. Was er liest,
        geht an dessen Anbieter.
      </p>
      {found.status === "ok" ? (
        <AssistantSwitches
          providers={found.providers}
          allow={allowAssistantAction.bind(null, workspaceId)}
        />
      ) : (
        <Link href={TOTP_SETUP_PATH} className="underline">
          Zum Ändern brauchst du die Zwei-Faktor-Anmeldung.
        </Link>
      )}
    </section>
  );
}

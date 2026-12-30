import { useId } from "react";
import type { AppBotProtection } from "@/lib/apps";
import { isBotProtection } from "@/lib/bot-protection/challenge";
import { Select } from "../choice";
import { SHARE_DETAIL } from "../share-parts";
import type { AppAccessList } from "./access-actions";
import {
  APP_BOT_PROTECTION_NAMES as NAMES,
  BOT_MOMENT_NAMES as MOMENT_NAMES,
} from "./bot-names";

const PROTECTIONS = [
  { id: "workspace", name: NAMES.workspace },
  { id: "altcha", name: NAMES.altcha },
  { id: "turnstile", name: NAMES.turnstile },
];
const MOMENTS = [
  { id: "failures", name: MOMENT_NAMES.failures },
  { id: "always", name: MOMENT_NAMES.always },
];

/** What protects the forms and the sign-in of the app against bots, and when the sign-in asks for it. */
export function AppBots({
  list: { bots, showsAtSignIn, takesGroups, isPublished },
  busy,
  onChange,
}: {
  list: Pick<
    AppAccessList,
    "bots" | "showsAtSignIn" | "takesGroups" | "isPublished"
  >;
  busy: boolean;
  onChange: (chosen: AppBotProtection) => void;
}) {
  const id = useId();
  const { protection, alwaysAtSignIn, workspace } = bots;
  const inUse = protection === "workspace" ? workspace.protection : protection;
  const inherited =
    protection === "workspace" ? `Im Workspace gilt ${NAMES[inUse]}. ` : "";
  // Then the sign-in is like that of an address without an app.
  const isUntold = !(showsAtSignIn && takesGroups && isPublished);
  return (
    <section
      aria-label="Schutz vor Bots"
      aria-busy={busy}
      className="flex flex-col gap-3 text-sm"
    >
      <div className="flex flex-col gap-1">
        <Select
          label="Schutz vor Bots"
          options={PROTECTIONS}
          value={protection}
          aria-describedby={`${id}-protection`}
          onChange={({ target: { value } }) =>
            onChange({
              protection: isBotProtection(value) ? value : "workspace",
              alwaysAtSignIn,
            })
          }
        />
        <p id={`${id}-protection`} className={SHARE_DETAIL}>
          {inherited}
          {inUse === "altcha"
            ? "Qatlas One schützt unsichtbar auf dem eigenen Server, ohne fremden Dienst."
            : workspace.hasKeys
              ? "Der Browser der Besucher lädt dafür ein Skript von Cloudflare. Antwortet Cloudflare nicht, übernimmt Qatlas One."
              : "Es fehlen aber die Schlüssel von Cloudflare, deshalb schützt Qatlas One. Ein Admin hinterlegt sie in der Verwaltung des Workspace unter „Schutz vor Bots“."}
        </p>
      </div>
      <div className="flex flex-col gap-1">
        <Select
          label="Prüfung bei der Anmeldung"
          options={MOMENTS}
          value={alwaysAtSignIn ? "always" : "failures"}
          aria-describedby={isUntold ? `${id}-moment` : undefined}
          onChange={({ target: { value } }) =>
            onChange({ protection, alwaysAtSignIn: value === "always" })
          }
        />
        {isUntold && (
          <p id={`${id}-moment`} className={SHARE_DETAIL}>
            {showsAtSignIn || !takesGroups
              ? "Fremden zeigt die Anmeldeseite diese App nicht."
              : "Die Anmeldeseite zeigt diese App Fremden nicht, siehe „Adresse“."}{" "}
            „Immer“ wirkt dort deshalb nicht: Es bleibt beim dritten Fehlversuch
            und beim Schutz von Qatlas One.
          </p>
        )}
      </div>
    </section>
  );
}

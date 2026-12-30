import type { Metadata } from "next";
import { ArchiveSetting } from "@/app/_ui/archive-setting";
import { PlaceChatSetting } from "@/app/_ui/chat/place-chat-setting";
import { DeleteSetting } from "@/app/_ui/delete-place";
import { TeamspaceShareButton } from "@/app/_ui/public-share-section";
import { SettingRow, TextSetting } from "@/app/_ui/setting";
import { SymbolSetting } from "@/app/_ui/symbol-button";
import { readAuthEnv } from "@/lib/auth/config";
import { getPlaceChat } from "@/lib/chat";
import { hasPlacePermission } from "@/lib/permissions";
import { getPublication } from "@/lib/shares";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Einstellungen – Qatlas One" };

export default async function TeamspaceSettingsPage({
  params,
}: {
  params: Promise<{ id: string; teamspaceId: string }>;
}) {
  const { id, teamspaceId } = await params;
  const { actor, teamspace } = await requireTeamspace(id, teamspaceId);
  const { name, description, version, archived } = teamspace;
  if (
    !(await hasPlacePermission(
      "teamspace",
      actor,
      teamspaceId,
      "project.manage",
    ))
  ) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Allgemein</h2>
        <p className="text-muted text-sm">
          Ändern kann nur, wer den Teamspace verwaltet.
        </p>
        <SettingRow label="Name">{name}</SettingRow>
        <SettingRow label="Beschreibung">
          <span className="whitespace-pre-wrap">{description || "Keine"}</span>
        </SettingRow>
      </section>
    );
  }
  const place = {
    accountId: actor.accountId,
    place: { kind: "teamspace" as const, id: teamspaceId },
    version,
  };
  const [publication, chat] = await Promise.all([
    getPublication(actor, { kind: "teamspace", id: teamspaceId }),
    getPlaceChat(actor, place.place),
  ]);
  const share = publication.status === "ok" ? publication.share : null;
  const isOff =
    publication.status === "ok" && publication.refused === "switched_off";
  return (
    <>
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Allgemein</h2>
        <TextSetting
          {...place}
          setting="name"
          label="Name"
          value={name}
          required
          maxLength={TEAMSPACE_NAME_MAX_LENGTH}
        />
        <TextSetting
          {...place}
          setting="description"
          label="Beschreibung"
          lines={4}
          value={description}
          maxLength={TEAMSPACE_DESCRIPTION_MAX_LENGTH}
          placeholder="Tippe, um eine Beschreibung zu ergänzen."
        />
        <SettingRow label="Symbol">
          <SymbolSetting kind="teamspace" id={teamspaceId} name={name} />
        </SettingRow>
      </section>
      <section className="flex flex-col gap-2.5">
        <h2 className="text-[0.9375rem] font-semibold">Freigabe</h2>
        <p className="text-muted text-sm wrap-anywhere">
          {isOff ? (
            "Der Owner hat öffentliche Freigaben für diesen Workspace abgeschaltet."
          ) : share ? (
            <>
              Öffentlich unter{" "}
              <span className="break-all">
                {new URL(share.path, readAuthEnv().publicUrl).href}
              </span>
            </>
          ) : (
            "Nur Personen und Gruppen mit Zugriff."
          )}
        </p>
        <TeamspaceShareButton teamspace={{ id: teamspaceId, name }} />
      </section>
      {chat?.canSwitch && (
        <PlaceChatSetting
          workspaceId={id}
          place={place.place}
          archived={archived}
          on={chat.channel !== null}
          wasOn={chat.switchedOff !== null}
        />
      )}
      <section className="flex flex-col gap-2.5">
        <h2 className="text-[0.9375rem] font-semibold">Teamspace auflösen</h2>
        <ArchiveSetting
          place={place.place}
          name={name}
          version={version}
          archived={archived}
        />
        <DeleteSetting
          place={place.place}
          name={name}
          version={version}
          archived={archived}
        />
      </section>
    </>
  );
}

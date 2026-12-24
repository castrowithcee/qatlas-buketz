import type { Metadata } from "next";
import { ArchiveSetting } from "@/app/_ui/archive-setting";
import { DeleteSetting } from "@/app/_ui/delete-place";
import { SettingRow, TextSetting } from "@/app/_ui/setting";
import { SymbolSetting } from "@/app/_ui/symbol-button";
import { hasPlacePermission } from "@/lib/permissions";
import {
  TEAMSPACE_DESCRIPTION_MAX_LENGTH,
  TEAMSPACE_NAME_MAX_LENGTH,
} from "@/lib/teamspaces";
import { requireTeamspace } from "../teamspace";

export const metadata: Metadata = { title: "Einstellungen – Buketz" };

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
        />
        <SettingRow label="Symbol">
          <SymbolSetting kind="teamspace" id={teamspaceId} name={name} />
        </SettingRow>
      </section>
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

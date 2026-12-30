import type { Metadata } from "next";
import { ArchiveSetting } from "@/app/_ui/archive-setting";
import { DeleteSetting } from "@/app/_ui/delete-place";
import { SelectSetting, SettingRow, TextSetting } from "@/app/_ui/setting";
import { SymbolSetting } from "@/app/_ui/symbol-button";
import {
  BASE_DESCRIPTION_MAX_LENGTH,
  BASE_NAME_MAX_LENGTH,
} from "@/lib/bases/rules";
import { timeZones } from "../../../projekte/[projectId]/aufgaben/time-zones";
import { requireBase } from "../base";

export const metadata: Metadata = { title: "Einstellungen – Qatlas One" };

const TIME_ZONE_HINT =
  "In dieser Zeitzone rechnet die Base mit Tagen und Uhrzeiten: in Formeln, Filtern und Gruppen.";

export default async function BaseSettingsPage({
  params,
}: {
  params: Promise<{ id: string; baseId: string }>;
}) {
  const { id, baseId } = await params;
  const { actor, base, canManage } = await requireBase(id, baseId);
  const { name, description, timeZone, version, archived } = base;
  if (!canManage) {
    return (
      <section className="flex flex-col gap-3">
        <h2 className="sr-only">Allgemein</h2>
        <p className="text-muted text-sm">
          Ändern kann nur, wer die Base verwaltet.
        </p>
        <SettingRow label="Name">{name}</SettingRow>
        <SettingRow label="Beschreibung">
          <span className="whitespace-pre-wrap">{description || "Keine"}</span>
        </SettingRow>
        <SettingRow label="Zeitzone">
          {timeZone}
          <p className="text-muted text-[0.8125rem]">{TIME_ZONE_HINT}</p>
        </SettingRow>
      </section>
    );
  }
  const place = {
    accountId: actor.accountId,
    place: { kind: "base" as const, id: baseId },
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
          maxLength={BASE_NAME_MAX_LENGTH}
        />
        <TextSetting
          {...place}
          setting="description"
          label="Beschreibung"
          lines={4}
          value={description}
          maxLength={BASE_DESCRIPTION_MAX_LENGTH}
          placeholder="Tippe, um eine Beschreibung zu ergänzen."
        />
        <SelectSetting
          {...place}
          setting="timeZone"
          label="Zeitzone"
          value={timeZone}
          options={[...new Set([timeZone, ...timeZones()])].map((zone) => ({
            id: zone,
            name: zone,
          }))}
          hint={TIME_ZONE_HINT}
        />
        <SettingRow label="Symbol">
          <SymbolSetting kind="base" id={baseId} name={name} />
        </SettingRow>
      </section>
      <section className="flex flex-col gap-2.5">
        <h2 className="text-[0.9375rem] font-semibold">Base auflösen</h2>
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

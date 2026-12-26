"use client";

import { useContext, useState } from "react";
import { useRouter } from "next/navigation";
import { fileContentPath } from "@/lib/auth/routes";
import { Button } from "../button";
import { download } from "../download";
import { EMBED } from "../embed/words";
import { Menu, type MenuItem } from "../menu";
import { RowPulled } from "../swipe-row";
import { Sign } from "../symbol";
import { useFileCommands } from "./commands";
import { PLACE_GROUPS, type Spot, type Subject } from "./subject";

/** The menu of a file or folder, in its row and beside its title. */
export function FileMenu({
  subject,
  isOpen = false,
}: {
  subject: Subject;
  /** It is what the address shows. */
  isOpen?: boolean;
}) {
  const router = useRouter();
  const { canEdit, hrefOf, rename, chooseVersion, askWhere, askPage, remove } =
    useFileCommands();
  // A folder may hold hundreds of rows, so the items come with the first click.
  const [used, setUsed] = useState(false);
  const isPulled = useContext(RowPulled);
  const isFile = subject.kind === "file";
  const mayEdit = canEdit(subject);
  const items: (MenuItem & { run: () => void })[] = [
    ...(isOpen
      ? []
      : [
          {
            id: "open",
            label: "Öffnen",
            icon: "eye" as const,
            run: () => router.push(hrefOf(subject)),
          },
        ]),
    ...(mayEdit
      ? [
          {
            id: "rename",
            label: "Umbenennen",
            icon: "edit" as const,
            run: () => rename(subject),
          },
        ]
      : []),
    ...(isFile && subject.scanStatus !== "blocked"
      ? [
          {
            id: "download",
            label: "Herunterladen",
            icon: "download" as const,
            run: () => download(fileContentPath(subject.id)),
          },
        ]
      : []),
    ...(mayEdit && isFile
      ? [
          {
            id: "version",
            label: "Neue Version hochladen",
            icon: "upload" as const,
            run: () => chooseVersion(subject),
          },
        ]
      : []),
    ...(mayEdit
      ? [
          {
            id: "move",
            label: "Verschieben",
            icon: "move" as const,
            run: () => askWhere(subject),
          },
        ]
      : []),
    ...(isFile ? [{ ...EMBED, run: () => askPage(subject) }] : []),
    ...(mayEdit
      ? [
          {
            id: "remove",
            label: "Löschen",
            icon: "trash" as const,
            separated: true,
            danger: true,
            run: () => void remove(subject),
          },
        ]
      : []),
  ];
  if (items.length === 0) return null;
  return (
    <span className="contents" onClickCapture={() => setUsed(true)}>
      <Menu
        label={`Aktionen für ${isFile ? "" : "Ordner "}${subject.name}`}
        look="quiet"
        icon="actions"
        // In pixels: with large text it would take the room of the title.
        className="min-w-[32px]! shrink-0 px-0! pointer-coarse:min-w-[44px]!"
        items={used || isPulled ? items : []}
        onSelect={(chosen) => items.find(({ id }) => id === chosen)!.run()}
      />
    </span>
  );
}

const STEPS = {
  upload: {
    label: "Datei hochladen",
    icon: "upload" as const,
    where: "Hochladen in",
  },
  folder: {
    label: "Ordner anlegen",
    icon: "projects" as const,
    where: "Ordner anlegen in",
  },
};
type Step = keyof typeof STEPS;

/** Adds files or a folder where the view is. Without a place of its own it asks for one. */
export function AddMenu({ only }: { only?: Step }) {
  const { home, places, chooseFiles, addFolder } = useFileCommands();
  const [chosen, setChosen] = useState<Step | null>(null);
  const step = only ?? chosen;
  if (places.length === 0) return null;
  const run = (what: Step, spot: Spot) =>
    (what === "upload" ? chooseFiles : addFolder)(spot);
  if (only && home) {
    return (
      <Button
        look="primary"
        icon={STEPS[only].icon}
        onClick={() => run(only, home)}
      >
        {STEPS[only].label}
      </Button>
    );
  }
  const items: MenuItem[] = step
    ? PLACE_GROUPS.flatMap(([wanted, group]) =>
        places
          .filter(({ kind }) => kind === wanted)
          .map(({ id, name }) => ({
            id,
            label: name,
            sign: <Sign kind={wanted} id={id} />,
            group,
          })),
      )
    : (["upload", "folder"] as const).map((id) => ({
        id,
        label: STEPS[id].label,
        icon: STEPS[id].icon,
        more: home === null,
      }));
  return (
    <Menu
      label={step ? STEPS[step].where : "Hinzufügen"}
      look="primary"
      compact={!only}
      icon={only ? STEPS[only].icon : "plus"}
      items={items}
      onToggle={(isShown) => {
        if (!isShown) setChosen(null);
      }}
      onSelect={(id) => {
        if (!step) {
          if (home) run(id as Step, home);
          else setChosen(id as Step);
          return;
        }
        const place = places.find((one) => one.id === id)!;
        run(step, { place, folderId: null });
      }}
    >
      {only ? STEPS[only].label : "Hinzufügen"}
    </Menu>
  );
}

export function NewVersion({ subject }: { subject: Subject }) {
  const { chooseVersion } = useFileCommands();
  return (
    <Button icon="upload" onClick={() => chooseVersion(subject)}>
      Neue Version
    </Button>
  );
}

"use client";

import Link from "next/link";
import { useRouter, useSelectedLayoutSegments } from "next/navigation";
import { useRef, useState } from "react";
import { NewBoardButton, useNewBoard } from "@/app/_ui/boards/new-board";
import { buttonClass } from "@/app/_ui/button";
import { TemplateBoardButton } from "@/app/_ui/templates/use-board";
import { Notice } from "@/app/_ui/form";
import { Icon } from "@/app/_ui/icons";
import { Menu } from "@/app/_ui/menu";
import { createNewPage } from "@/app/_ui/new-page";
import { PageHeader } from "@/app/_ui/page-header";
import { PlaceActionSlot } from "@/app/_ui/place-action";
import { UploadList } from "@/app/_ui/uploads/upload-list";
import {
  placeFilesUrl,
  removeUpload,
  startUpload,
  useUploads,
  type Upload,
} from "@/app/_ui/uploads/uploads";
import { personalPath, placeSettingsPath } from "@/lib/auth/routes";
import { NewPlaceSheet, type NewPlaceKind } from "./new-place";

/** Name of a personal area with its actions, for its layout. The server decides what is allowed. */
export function PersonalHeader({
  workspaceId,
  personal,
  maxFileBytes,
  canAddPlaces,
}: {
  workspaceId: string;
  personal: {
    id: string;
    name: string;
    canEdit: boolean;
    canManage: boolean;
    own: boolean;
  };
  maxFileBytes: number;
  /** Projects and bases of its own. */
  canAddPlaces: boolean;
}) {
  const router = useRouter();
  const [area, below] = useSelectedLayoutSegments();
  const input = useRef<HTMLInputElement>(null);
  const place = { kind: "personal" as const, id: personal.id };
  const home = personalPath(workspaceId, personal.id);
  const scope = `personal-files:${personal.id}`;
  const url = placeFilesUrl(place);
  const uploads = useUploads(scope);
  const isOverview = area === undefined;
  const [added, setAdded] = useState<NewPlaceKind | null>(null);
  const isFiles = area === "dateien";
  const isBoards = area === "boards";
  const board = useNewBoard(workspaceId, place);
  /** Why no page was added. */
  const [refused, setRefused] = useState<string | null>(null);

  async function addPage() {
    setRefused(null);
    setRefused(await createNewPage(router, workspaceId, place, null));
  }

  function settled(upload?: Upload) {
    if (upload) removeUpload(scope, upload.key);
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <PageHeader
        title={personal.name}
        titleHref={
          isOverview || ((isFiles || isBoards) && below === undefined)
            ? undefined
            : home
        }
        hasOwnTitle={
          area === "seiten" || ((isFiles || isBoards) && below !== undefined)
        }
        back={
          area === "einstellungen" || area === "export" || area === "uebergeben"
            ? { href: home, label: `Zurück zu ${personal.name}` }
            : undefined
        }
        menu={
          personal.own &&
          isOverview && (
            <span className="flex size-[32px] shrink-0 pointer-coarse:size-[44px]">
              <Menu
                label={`Aktionen für ${personal.name}`}
                look="quiet"
                items={[
                  {
                    id: "handover",
                    label: "Mehreres ans Team übergeben",
                    icon: "users",
                  },
                ]}
                onSelect={() => router.push(`${home}/uebergeben`)}
              />
            </span>
          )
        }
        action={
          isFiles ? (
            <PlaceActionSlot />
          ) : isBoards ? (
            below === undefined &&
            personal.canEdit && (
              <div className="flex items-start gap-2">
                <TemplateBoardButton
                  workspaceId={workspaceId}
                  place={place}
                  compact
                />
                <NewBoardButton
                  workspaceId={workspaceId}
                  place={place}
                  compact
                />
              </div>
            )
          ) : (
            isOverview && (
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Link
                  href={placeSettingsPath(workspaceId, place, "/personen")}
                  data-tip={personal.canManage ? "Einladen" : "Wer Zugriff hat"}
                  className={buttonClass("quiet", "compact")}
                >
                  <Icon name="users" />
                  <span className="max-md:sr-only">
                    {personal.canManage ? "Einladen" : "Wer Zugriff hat"}
                  </span>
                </Link>
                {/* A phone has it below the overview. */}
                {personal.own && (
                  <Link
                    href={`${home}/export`}
                    className={`${buttonClass("quiet")} max-md:hidden`}
                  >
                    <Icon name="download" />
                    Exportieren
                  </Link>
                )}
                {personal.canEdit && (
                  <Menu
                    label="Anlegen"
                    look="primary"
                    items={[
                      { id: "page", label: "Seite", icon: "page" },
                      { id: "board", label: "Board", icon: "layers" },
                      { id: "file", label: "Datei", icon: "upload" },
                      ...(canAddPlaces
                        ? [
                            {
                              id: "project",
                              label: "Projekt",
                              icon: "projects" as const,
                            },
                            {
                              id: "base",
                              label: "Base",
                              icon: "database" as const,
                            },
                          ]
                        : []),
                    ]}
                    onSelect={(id) => {
                      if (id === "page") {
                        void addPage();
                      } else if (id === "board") {
                        void board.create();
                      } else if (id === "project" || id === "base") {
                        setAdded(id);
                      } else input.current!.click();
                    }}
                  >
                    <Icon name="plus" />
                    <span className="max-md:sr-only">Anlegen</span>
                  </Menu>
                )}
              </div>
            )
          )
        }
      />
      {board.error && <Notice tone="error">{board.error}</Notice>}
      {refused && <Notice tone="error">{refused}</Notice>}
      {added && (
        <NewPlaceSheet
          workspaceId={workspaceId}
          kind={added}
          onClose={() => setAdded(null)}
        />
      )}
      {/* Without accept, so that a phone offers camera, photo library and files. */}
      <input
        ref={input}
        type="file"
        multiple
        hidden
        aria-label="Dateien zum Hochladen"
        onChange={(event) => {
          for (const file of event.target.files ?? []) {
            startUpload(scope, url, file, settled, maxFileBytes);
          }
          // The same file can be chosen again.
          event.target.value = "";
        }}
      />
      <UploadList scope={scope} uploads={uploads} settled={settled} />
    </div>
  );
}

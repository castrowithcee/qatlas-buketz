"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { shownClass, useAddPanel } from "@/app/_ui/add-part";
import { Button, type ButtonLook } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { NewReaders, TeamDecides } from "@/app/_ui/new-readers";
import { PlacePicker } from "@/app/_ui/place-picker";
import { Disclosure, sectionClass, sectionHeading } from "@/app/_ui/section";
import { Named } from "@/app/_ui/symbol";
import { projectPath } from "@/lib/auth/routes";
import type { CommentTarget } from "../comment-actions";
import {
  shareTaskAction,
  type ShareAnswer,
  type SharePreview,
} from "../share-actions";
import { Hidden, NO_ANSWER, useSend } from "./use-send";

export type ListedProject = { id: string; name: string; removable: boolean };

const lost = (form: FormData): ShareAnswer => ({
  status: "refused",
  targetId: String(form.get("targetId") ?? ""),
  message: NO_ANSWER,
});

export function ProjectList({
  target,
  projects,
  hidden,
  targets,
}: {
  target: CommentTarget;
  projects: ListedProject[];
  hidden: number;
  targets: { id: string; name: string }[];
}) {
  const share = useSend<ShareAnswer>(shareTaskAction, lost);
  const answer = share.answer;
  const { isOpen: isAsked, panelRef: section } = useAddPanel("project", true);
  // The project it is opened in alone says nothing new, so the menu of actions asks for this.
  const isShown =
    isAsked ||
    answer !== null ||
    projects.length + hidden > 1 ||
    projects.some(({ removable }) => removable);
  const router = useRouter();
  const left = answer?.status === "left";
  const { workspaceId, projectId } = target;

  useEffect(() => {
    if (!left) return;
    // Only the address of the view behind a sheet knows its filters, so back instead of there.
    if (section.current?.closest("dialog")) {
      // Not before: the address of the task has no page any more.
      window.addEventListener("popstate", () => setTimeout(router.refresh), {
        once: true,
      });
      router.back();
    } else {
      router.replace(projectPath(workspaceId, projectId));
    }
  }, [left, router, section, workspaceId, projectId]);

  const button = (
    fields: Record<string, string>,
    control: string,
    label: string,
    more: { name?: string; look?: ButtonLook; pressed?: boolean } = {},
  ) => (
    <form {...share.form} data-control={control}>
      <Hidden fields={{ ...target, ...fields }} />
      <Button
        type="submit"
        disabled={share.busy}
        look={more.look}
        aria-label={more.name}
        aria-pressed={more.pressed}
        className={more.pressed ? "font-semibold underline" : ""}
      >
        {label}
      </Button>
    </form>
  );

  const preview = (shown: SharePreview) => {
    const { change, targetId, targetName, scope } = shown;
    const fields = { change, targetId, scope };
    const adding = change === "add";
    return (
      <section
        aria-label="Vorschau"
        className="border-line rounded-box flex flex-col gap-2 border p-3"
      >
        <h4 className="font-semibold break-words">
          {adding
            ? `Zu „${targetName}“ hinzufügen`
            : `Aus „${targetName}“ entfernen`}
        </h4>
        {shown.message && <Notice tone="error">{shown.message}</Notice>}
        {shown.subtasks !== 0 && (
          <>
            <p>
              {shown.subtasks === 1
                ? "1 Unteraufgabe ist betroffen."
                : shown.subtasks === "many"
                  ? "Sehr viele Unteraufgaben sind betroffen."
                  : `${shown.subtasks} Unteraufgaben sind betroffen.`}
            </p>
            <div
              role="group"
              aria-label="Reichweite"
              className="flex flex-wrap gap-2"
            >
              {(
                [
                  ["subtree", "Mit Unteraufgaben"],
                  ["task", "Nur diese Aufgabe"],
                ] as const
              ).map(([value, label]) => (
                <div key={value}>
                  {button(
                    { ...fields, scope: value, intent: "preview" },
                    `share-scope-${value}`,
                    label,
                    { pressed: scope === value },
                  )}
                </div>
              ))}
            </div>
          </>
        )}
        {shown.seen !== null && adding && (
          <NewReaders readers={shown.newReaders} />
        )}
        {shown.seen !== null && !adding && (
          <>
            <p>
              Wer die Aufgabe nur über dieses Projekt sieht, sieht sie danach
              nicht mehr.
            </p>
            {shown.newReaders.length > 0 && (
              <NewReaders readers={shown.newReaders} />
            )}
          </>
        )}
        {shown.seen !== null && shown.personalAndTeam && <TeamDecides />}
        {shown.seen !== null && shown.releasesAssignee && (
          <p>
            Eine zuständige Person kann dann nicht mehr bearbeiten und wird
            ausgetragen.
          </p>
        )}
        {shown.seen !== null && !adding && targetId === target.projectId && (
          <p>Danach geht es zurück zur Ansicht.</p>
        )}
        <div className="flex flex-wrap gap-2">
          {shown.seen !== null &&
            button(
              {
                ...fields,
                intent: "confirm",
                version: String(shown.version),
                seen: shown.seen,
              },
              "share-confirm",
              "Bestätigen",
              { look: adding ? "primary" : "danger" },
            )}
          {button({ ...fields, intent: "cancel" }, "share-cancel", "Abbrechen")}
        </div>
      </section>
    );
  };

  // Without JavaScript the page is new after each form, so the choice comes back with the answer.
  const chosen = answer && "targetId" in answer ? answer.targetId : undefined;

  return (
    <section
      ref={section}
      className={`${sectionClass.replace("flex", "")} ${shownClass(isShown)}`}
    >
      <Disclosure
        reveal={isAsked || answer !== null}
        summary={<h3 className={sectionHeading}>Weitere Projekte</h3>}
      >
        <ul aria-label="Projekte der Aufgabe" className="flex flex-col gap-1">
          {projects.map((project) => (
            <li key={project.id} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 basis-40">
                <Named kind="project" id={project.id} name={project.name} />
              </span>
              {project.removable &&
                button(
                  { change: "remove", targetId: project.id, intent: "preview" },
                  `remove-project-${project.id}`,
                  "Entfernen",
                  { name: `Aus „${project.name}“ entfernen` },
                )}
            </li>
          ))}
          {hidden > 0 && (
            <li>
              {hidden === 1
                ? "1 Projekt ohne Zugriff"
                : `${hidden} Projekte ohne Zugriff`}
            </li>
          )}
        </ul>
        {targets.length > 0 && (
          <form
            {...share.form}
            data-control="share-add"
            className="flex flex-wrap items-end gap-2"
          >
            <Hidden fields={{ ...target, change: "add", intent: "preview" }} />
            <div className="min-w-0 flex-1 basis-40">
              <PlacePicker
                label="Weiteres Projekt"
                name="targetId"
                empty="Projekt wählen"
                places={targets.map((one) => ({ ...one, kind: "project" }))}
                defaultValue={chosen}
                onChange={share.reset}
              />
            </div>
            <Button type="submit" disabled={share.busy}>
              Vorschau
            </Button>
          </form>
        )}
        <div aria-live="polite">
          {answer?.status === "refused" && (
            <Notice tone="error">{answer.message}</Notice>
          )}
          {answer?.status === "preview" && preview(answer)}
        </div>
      </Disclosure>
    </section>
  );
}

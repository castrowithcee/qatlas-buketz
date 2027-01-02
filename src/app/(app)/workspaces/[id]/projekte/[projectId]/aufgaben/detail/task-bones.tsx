import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Avatar } from "@/app/_ui/actor";
import { Chip } from "@/app/_ui/chip";
import { Bone, Line, times } from "@/app/_ui/page-loading/bones";
import type { KnownTask } from "@/app/_ui/page-loading/known-task";
import {
  itemColumns,
  itemTitle,
  itemTitleLine,
  itemValues,
  propertyName,
  propertyRow,
} from "@/app/_ui/property";
import { ShortId } from "@/app/_ui/short-id";
import { Status, StatusSign } from "@/app/_ui/status";
import { ParentHint } from "../subtask-info";
import { PRIORITY_LABELS, PRIORITY_TONES } from "../values";

/**
 * The form of TaskDetail while the task loads, with what the view it opens from knows. That is only to be looked at:
 * neither the values nor the rights are those of the server yet.
 */
export function TaskBones({ known }: { known: KnownTask | null }) {
  const t = useTranslations("frame.loading.task");
  const { status, assignee, deadline, priority = "none" } = known ?? {};
  // In the order of DetailsSection.
  const values: [string, ReactNode][] = [
    [t("status"), status && <Status {...status} />],
    [
      t("assignee"),
      assignee && (
        <span className="inline-flex max-w-full items-center gap-2 align-top">
          <Avatar name={assignee.name} id={assignee.id} />
          <span className="min-w-0 wrap-anywhere">{assignee.name}</span>
        </span>
      ),
    ],
    [
      t("deadline"),
      deadline && known?.isOverdue ? (
        <span className="text-negative font-medium">
          {t("overdue", { date: deadline })}
        </span>
      ) : (
        deadline
      ),
    ],
    [
      t("priority"),
      priority !== "none" && (
        <Chip tone={PRIORITY_TONES[priority]}>{PRIORITY_LABELS[priority]}</Chip>
      ),
    ],
  ];
  return (
    <article className={itemColumns}>
      <p className="sr-only">{t("loading")}</p>
      <header className="flex min-w-0 flex-col gap-2">
        {(known?.parent || known?.hiddenParent) && (
          <div className={known.parent ? "min-h-target flex items-center" : ""}>
            <ParentHint
              parent={known.parent ?? null}
              hidden={known.hiddenParent ?? false}
              href={null}
            />
          </div>
        )}
        <div className="flex flex-wrap items-start gap-x-2">
          {known?.canEdit && status && (
            <span className="min-h-target min-w-target flex shrink-0 items-center justify-center">
              <StatusSign
                mark={status.category === "done" ? "done" : "open"}
                color={status.color}
                className="size-[1.125rem]"
              />
            </span>
          )}
          {known ? (
            <h2 className={`min-w-0 flex-1 basis-40 ${itemTitle}`}>
              <span
                className={`block wrap-anywhere ${itemTitleLine} ${known.canEdit ? "min-h-target content-center" : ""}`}
              >
                {known.title}
              </span>
            </h2>
          ) : (
            <span className="min-h-target flex flex-1 items-center">
              <Bone className="h-5 w-3/5" />
            </span>
          )}
          {known?.shortId && (
            <span className="min-h-target flex items-center px-1.5">
              <ShortId id={known.shortId} />
            </span>
          )}
        </div>
      </header>
      <div className={itemValues}>
        <dl className="flex flex-col">
          {values.map(
            ([name, value]) =>
              value && (
                <div key={name} className={`grid ${propertyRow}`}>
                  <dt className={propertyName}>{name}</dt>
                  <dd className="min-w-0 wrap-anywhere">{value}</dd>
                </div>
              ),
          )}
        </dl>
        {times(status ? 1 : 3, (at) => (
          <div key={at} className="min-h-target flex items-center">
            <Line at={at + 3} />
          </div>
        ))}
      </div>
      <div className="flex min-w-0 flex-col gap-4">
        {times(3, (part) => (
          <div key={part} className="flex min-h-24 flex-col gap-3">
            <Bone className="mt-3.5 mb-1 h-4 w-28" />
            <Line at={part * 2} />
            <Line at={part * 2 + 1} />
          </div>
        ))}
      </div>
    </article>
  );
}

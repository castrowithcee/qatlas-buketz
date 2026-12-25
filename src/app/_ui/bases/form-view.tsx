"use client";

import { useCallback, useState } from "react";
import { fetchForm } from "@/app/(app)/workspaces/[id]/bases/[baseId]/einbettung/request";
import { searchLinksAction } from "@/app/(app)/workspaces/[id]/bases/[baseId]/tabellen/[tableId]/link-actions";
import { API_V1_PREFIX } from "@/lib/auth/routes";
import { BASE_AT_REST, baseLockOf } from "../base-locked";
import { gapReasons } from "../apps/gap-notes";
import { EntryForm } from "../entry-form/entry-form";
import { sendForm } from "../entry-form/send";
import { Notice } from "../form";
import { PageFormSheet } from "./page-form-sheet";
import { PartFrame } from "./part-frame";
import { useShown } from "./use-shown";

const LOCKED = "Zum Absenden musst du diese Base bearbeiten dürfen.";

/** A form of a base in a block of a page. What is not sent yet outlives the block, see EntryForm. */
export function FormView({
  workspaceId,
  pageId,
  baseId,
  formId,
  name,
  isPageLocked,
  round,
  onChange,
}: {
  workspaceId: string;
  pageId: string;
  baseId: string;
  formId: string;
  /** Of the base, until more is known. */
  name: string;
  isPageLocked: boolean;
  round: number;
  /** Shows another form from now on. Missing where the page is only read. */
  onChange?: (formId: string) => void;
}) {
  const load = useCallback(
    (signal: AbortSignal) =>
      fetchForm(workspaceId, baseId, { pageId, formId }, signal),
    [workspaceId, baseId, pageId, formId],
  );
  const { answer, problem, reload } = useShown(load, round);
  const [isSettingUp, setSettingUp] = useState(false);

  if (problem === "hidden") {
    return <p data-live-bar>Formular: Keine Berechtigung</p>;
  }
  const { base, form, table, accountId, canSend = false } = answer ?? {};
  const canSetUp = answer?.canChange === true && !isPageLocked && onChange;
  const lock = base && baseLockOf(base);
  const path = `${API_V1_PREFIX}pages/${pageId}/base-forms/${formId}/submissions`;
  const missing = canSetUp ? gapReasons(answer.gaps) : [];
  return (
    <PartFrame
      kind="Formular"
      name={form?.title ?? base?.name ?? name}
      detail={[base?.name ?? name, table?.name].filter(Boolean).join(" · ")}
      isBusy={!answer && !problem}
      hasFailed={problem === "failed"}
      onRetry={reload}
      onSetUp={canSetUp ? () => setSettingUp(true) : undefined}
    >
      {!answer && !problem && (
        <p role="status" className="text-muted">
          Formular wird geladen.
        </p>
      )}
      {missing.map((reason) => (
        <Notice key={reason}>{reason}</Notice>
      ))}
      {answer && !form && (
        <p>Dieses Formular lässt sich gerade nicht ausfüllen.</p>
      )}
      {form && table && accountId && (
        <EntryForm
          title={form.title}
          thanks={form.thanks}
          fields={form.fields}
          closed={form.closed}
          account={{ id: accountId, name: "Ich" }}
          draftKey={`${accountId}:page:${pageId}:form:${formId}:`}
          send={
            canSend ? (values, key) => sendForm(path, values, key) : undefined
          }
          choices={async (fieldId, q) => {
            const found = await searchLinksAction(
              { workspaceId, baseId, tableId: table.id, fieldId },
              q,
            );
            return found.status === "ok"
              ? { data: found.hits, more: found.more }
              : null;
          }}
          lockedNote={lock ? BASE_AT_REST[lock] : LOCKED}
        />
      )}
      {isSettingUp && base && (
        <PageFormSheet
          pageId={pageId}
          base={base}
          formId={formId}
          onClose={() => setSettingUp(false)}
          onDone={(id) => {
            setSettingUp(false);
            if (id === formId) reload();
            else onChange?.(id);
          }}
        />
      )}
    </PartFrame>
  );
}

import type { AppEditorOptions } from "@/lib/apps";
import type { AppDocument, AppGap } from "@/lib/apps/format";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { gapReasons } from "../apps/gap-notes";
import { Button } from "../button";
import { Notice } from "../form";
import { Icon } from "../icons";
import { blockName } from "./kinds";
import type { DraftState, Problem } from "./session";

export function SaveStatus({
  isSaved,
  problem,
  conflict,
}: Pick<DraftState, "isSaved" | "problem" | "conflict">) {
  const isStuck = !isSaved && (problem !== null || conflict !== null);
  return (
    // What is wrong is announced below, and every single save would only disturb.
    <span
      data-save-state={isSaved ? "saved" : isStuck ? "unsaved" : "saving"}
      className={`flex items-center gap-1.5 text-sm ${isStuck ? "text-negative font-semibold" : "text-muted"}`}
    >
      <Icon name={isSaved ? "check" : isStuck ? "warning" : "save"} />
      {isSaved
        ? "Gespeichert"
        : isStuck
          ? "Nicht gespeichert"
          : "Wird gespeichert"}
    </span>
  );
}

/** Where in the document something leads nowhere, in words. */
export function gapTexts(
  gaps: AppGap[],
  { pages }: AppDocument,
  options: AppEditorOptions,
) {
  const byPlace = Map.groupBy(gaps, ({ pageId, blockId }) => blockId ?? pageId);
  const signIn = gapReasons(byPlace.get(null) ?? []).map(
    (reason) => `Anmeldeseite: ${reason}`,
  );
  const inPages = pages.flatMap((page) =>
    [null, ...page.blocks].flatMap((block) =>
      gapReasons(byPlace.get(block?.id ?? page.id) ?? []).map(
        (reason) =>
          `Seite „${page.name}“${block ? `, ${blockName(block, options)}` : ""}: ${reason}`,
      ),
    ),
  );
  return [...inPages, ...signIn];
}

function ProblemText({
  problem,
  document,
  options,
}: {
  problem: Problem;
  document: AppDocument;
  options: AppEditorOptions;
}) {
  switch (problem.kind) {
    case "no_answer":
      return "Deine letzten Änderungen sind nicht gespeichert, weil keine Antwort vom Server kam. Sie bleiben hier stehen, und es wird von selbst erneut versucht.";
    case "signed_out":
      return (
        <>
          Deine letzten Änderungen sind nicht gespeichert, weil du abgemeldet
          bist.{" "}
          <a href={SIGN_IN_PATH} target="_blank" className="underline">
            In einem neuen Tab anmelden
          </a>
          , dann geht es hier weiter.
        </>
      );
    case "archived":
      return "Die Base wurde archiviert. Deine letzten Änderungen lassen sich nicht mehr speichern.";
    case "refused": {
      const texts = gapTexts(problem.gaps, document, options);
      return texts.length > 0
        ? `Deine letzten Änderungen lassen sich so nicht speichern. ${texts.join(" ")} Entferne den Baustein, oder nimm die Änderung zurück.`
        : "Deine letzten Änderungen lassen sich so nicht speichern. Nimm die letzte Änderung zurück.";
    }
  }
}

/**
 * Why the server does not take what is set of this block, or of the page itself without one. Without a page it is about
 * the sign-in.
 */
export function problemsAt(
  problem: Problem | null,
  pageId: string | null,
  blockId: string | null,
): string[] {
  if (problem?.kind !== "refused") return [];
  const isHere = (one: { pageId: string | null; blockId: string | null }) =>
    one.pageId === pageId && one.blockId === blockId;
  return [
    ...gapReasons(problem.gaps.filter(isHere)),
    ...(problem.issues.some(isHere)
      ? [
          "Das nimmt der Server so nicht an, etwa weil eine Grenze überschritten ist. Nimm die letzte Änderung zurück.",
        ]
      : []),
  ];
}

/** What stands in the way of saving, and what others have done, with the ways on. */
export function DraftMessages({
  state,
  onRetry,
  onTake,
  onKeep,
  onDismiss,
}: {
  state: DraftState;
  onRetry: () => void;
  onTake: () => void;
  onKeep: () => void;
  onDismiss: () => void;
}) {
  const { conflict, problem, news, isArchived, options } = state;
  const { document } = state.history;
  return (
    <div className="border-line bg-bg flex flex-col gap-2 border-b px-4 py-2 empty:hidden">
      {conflict && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-80">
            <Notice tone="error">
              {`${conflict.by}, während du daran gearbeitet hast. Deine letzten Änderungen sind noch nicht gespeichert. Den Stand, den du hier nicht wählst, holst du mit „Rückgängig“ zurück.`}
            </Notice>
          </div>
          <Button onClick={onTake}>Neuen Stand laden</Button>
          <Button onClick={onKeep}>Meinen Stand behalten</Button>
        </div>
      )}
      {problem && !conflict && (
        <div className="flex flex-wrap items-center gap-2">
          <div className="min-w-0 flex-1 basis-80">
            <Notice tone="error">
              <ProblemText {...{ problem, document, options }} />
            </Notice>
          </div>
          {(problem.kind === "no_answer" || problem.kind === "signed_out") && (
            <Button onClick={onRetry}>Erneut versuchen</Button>
          )}
        </div>
      )}
      {isArchived && !problem && (
        <Notice>
          Die Base ist archiviert. Du kannst den Entwurf ansehen, aber nicht
          ändern.
        </Notice>
      )}
      {news && (
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-sm wrap-anywhere">{news}</p>
          <Button
            look="quiet"
            icon="close"
            label="Hinweis schließen"
            onClick={onDismiss}
          />
        </div>
      )}
    </div>
  );
}

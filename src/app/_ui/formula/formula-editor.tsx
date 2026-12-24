"use client";

import type { Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import type { NumberFormat } from "@/lib/bases/fields";
import {
  loadFormula,
  type Formula,
  type FormulaError,
  type FormulaPlace,
} from "@/lib/formulas";
import { Button } from "../button";
import { Tabs } from "../tabs";
import { useMedia } from "../use-media";
import { ChoiceList } from "./choice-list";
import { storedPath, toText } from "./document";
import { Explanation } from "./explanation";
import { FormulaInput } from "./formula-input";
import {
  chooseFormat,
  EntryValues,
  numberFormatOf,
  outcomeOf,
  type ReadValues,
} from "./result";
import { ResultView } from "./result-view";
import { formulaState, storedFormula } from "./state";
import { fromStored } from "./stored-range";
import { choiceAt, insertChoice, scopeAt, type Choice } from "./suggest";
import { SuggestionMenu } from "./suggestion-menu";

export type FormulaChange = {
  /** With the ids of its fields. */
  stored: string;
  /** Null: as calculated, or no number. */
  format: NumberFormat | null;
};
/** Why a formula was not taken. With a place it is about the stored text that was given. */
export type FormulaRefusal = { message: string } | FormulaError;

const NONE: FormulaError[] = [];
const TABS = [
  { id: "result", label: "Ergebnis" },
  { id: "fields", label: "Felder" },
  { id: "functions", label: "Funktionen" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * Writes a formula out of fields and functions and shows at once what it results in. Knows neither the server nor
 * where it stands, and has no form inside.
 */
export function FormulaEditor({
  stored,
  place: { schema, tableId },
  fieldId,
  format,
  entries,
  read,
  errors = NONE,
  applyLabel = "Übernehmen",
  onApply,
  onCancel,
  onUnsavedChange,
}: {
  /** The formula to begin with. Later ones are not looked at. */
  stored: string | null;
  /** All fields that can be reached. Another schema loads the values again, so it only changes together with the fields. */
  place: FormulaPlace;
  /** The field that the formula belongs to, null for a new one. It is not offered. */
  fieldId: string | null;
  /** Of a number, to begin with. Null: as calculated. */
  format: NumberFormat | null;
  /** To try the formula with. */
  entries: { id: string; name: string }[];
  read: ReadValues;
  /** Those that the check does not know, such as a circle. About `stored`, as long as it is unchanged. */
  errors?: FormulaError[];
  applyLabel?: string;
  /** Everything stays as it is when it answers with a refusal or fails. */
  onApply: (change: FormulaChange) => Promise<FormulaRefusal | void>;
  onCancel: () => void;
  /** Whether closing would lose something. */
  onUnsavedChange?: (hasChanges: boolean) => void;
}) {
  const id = useId();
  const place = useMemo(() => ({ schema, tableId }), [schema, tableId]);
  const isNarrow = useMedia("(width < 50rem)");
  const [editor, setEditor] = useState<Editor | null>(null);
  const state = useEditorState(editor);
  const { analysis, opened } = state ? formulaState(state) : {};
  const text = analysis?.written.text ?? "";
  const formula = analysis?.checked.ok ? analysis.checked.formula : null;

  const [before] = useState(format);
  const [ownFormat, setOwnFormat] = useState(format);
  const calculated = numberFormatOf(formula?.type ?? null);
  // The formula may have become what was chosen for it.
  const chosen =
    ownFormat !== before && ownFormat?.kind === calculated?.kind
      ? null
      : ownFormat;
  const [tab, setTab] = useState<Tab>("result");
  const [pointed, setPointed] = useState<Choice | null>(null);
  const [suggested, setSuggested] = useState<Choice | null>(null);
  const [isSending, setSending] = useState(false);
  /** What stands beside the buttons, as long as the formula and its format stay the same. */
  const [answer, setAnswer] = useState<{
    doc: EditorState["doc"];
    format: NumberFormat | null;
    message: string;
    /** About the stored text. */
    error?: { stored: string; error: FormulaError };
  } | null>(null);
  const isAnswered = answer?.doc === state?.doc && answer?.format === chosen;

  const [entryId, setEntryId] = useState<string | null>(null);
  const entry = entries.find(({ id }) => id === entryId) ?? entries[0] ?? null;
  // Other fields can mean other rights, so what was read before is not used any more.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const values = useMemo(() => new EntryValues(), [place]);
  const [outcome, retry] = useOutcome({
    values,
    read,
    entryId: entry?.id ?? null,
    formula,
    format: chosen,
  });

  const atCursor = useMemo(() => state && choiceAt(state), [state]);
  const about = pointed ?? suggested ?? atCursor;
  const aboutPath = about?.kind === "field" ? storedPath(about.path) : null;
  const aboutField = useMemo(() => {
    const loaded = aboutPath && loadFormula(aboutPath, place);
    return loaded && loaded.ok ? loaded.formula : null;
  }, [aboutPath, place]);
  const [aboutOutcome] = useOutcome({
    values,
    read,
    entryId: entry?.id ?? null,
    formula: aboutField,
    // The mouse passes many of them.
    delay: 200,
  });

  const isUntouched = !state || state.doc.eq(opened!.doc);
  const shownErrors = useMemo(() => {
    if (!analysis?.checked.ok) return NONE;
    const shown = (about: string, error: FormulaError) => ({
      ...error,
      ...fromStored(about, analysis, error),
    });
    if (isAnswered && answer?.error) {
      return [shown(answer.error.stored, answer.error.error)];
    }
    if (isUntouched && errors.length > 0) {
      return errors.map((error) => shown(stored ?? "", error));
    }
    return outcome.status === "error" ? [outcome.error] : NONE;
  }, [analysis, isAnswered, answer, isUntouched, errors, stored, outcome]);

  const hasChanges = !isUntouched || !isSameFormat(chosen, before);
  const tell = useEffectEvent(() => onUnsavedChange?.(hasChanges));
  useEffect(() => tell(), [hasChanges]);

  const variables = useMemo(() => {
    if (!state || !analysis) return [];
    const at = toText(analysis.written, state.selection.head);
    return scopeAt(analysis.written.text, at).variables;
  }, [state, analysis]);

  const isReady = formula !== null;
  async function apply() {
    if (isSending || !state) return;
    const result = storedFormula(state);
    const say = (message: string, error?: FormulaError) =>
      setAnswer({
        doc: state.doc,
        format: chosen,
        message,
        ...(error && { error: { stored: result!, error } }),
      });
    if (text.trim() === "") return say("Schreib zuerst eine Formel.");
    if (result === null) return say("Behebe zuerst den Fehler in der Formel.");
    setAnswer(null);
    setSending(true);
    const refusal = await onApply({
      stored: result,
      // Of something hidden nobody knows the type, so nothing gets lost.
      format: calculated || !formula?.type ? chosen : null,
    }).catch(() => ({ message: "Das hat nicht geklappt. Versuch es erneut." }));
    setSending(false);
    if (!refusal) return;
    if ("start" in refusal) say("Die Formel wurde nicht übernommen.", refusal);
    else say(refusal.message);
  }

  const panelId = (of: Tab) =>
    `${id}-${of === "result" ? "result" : "choices"}`;
  const panel = (isShown: boolean, name: string) =>
    isNarrow ? { role: "tabpanel", "aria-label": name, hidden: !isShown } : {};
  const tabName = TABS.find((it) => it.id === tab)!.label;
  return (
    <div className="flex min-w-0 flex-col">
      <div
        // Nothing can be changed while it is sent, and the button keeps the focus.
        inert={isSending}
        className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-x-5.5 min-[50rem]:grid-cols-[minmax(0,1fr)_19.75rem]"
      >
        <div className="min-w-0">
          <p aria-hidden="true" className="mb-1 text-sm">
            Formel
          </p>
          <FormulaInput
            label="Formel"
            stored={stored}
            place={place}
            errors={shownErrors}
            isChoosing={suggested !== null}
            onReady={setEditor}
          />
          {isNarrow && (
            <Tabs
              label="Hilfe zur Formel"
              options={[...TABS]}
              value={tab}
              onChange={setTab}
              panelId={panelId}
              className="mt-1.5"
            />
          )}
          <div
            id={panelId("result")}
            {...panel(tab === "result", tabName)}
            className="mt-3.5"
          >
            <ResultView
              entries={entries}
              entryId={entry?.id ?? null}
              onEntry={setEntryId}
              outcome={outcome}
              type={formula?.type ?? null}
              format={calculated && (chosen ?? calculated).kind}
              onFormat={(kind) =>
                setOwnFormat(chooseFormat(kind, calculated, before))
              }
              onRetry={retry}
            />
          </div>
        </div>
        <div
          id={panelId("fields")}
          {...panel(tab !== "result", tabName)}
          className="min-[50rem]:border-line flex min-h-0 min-w-0 flex-col gap-2 max-[50rem]:mt-3 min-[50rem]:border-l min-[50rem]:pl-4.5 [&[hidden]]:hidden"
        >
          <ChoiceList
            place={place}
            fieldId={fieldId}
            variables={variables}
            part={!isNarrow || tab === "result" ? "all" : tab}
            onChoose={(choice) => {
              setPointed(null);
              insertChoice(editor!.view, choice);
            }}
            onPoint={(choice) =>
              setPointed((now) => (now?.key === choice?.key ? now : choice))
            }
            explanation={
              <Explanation
                choice={about}
                entryName={entry?.name ?? ""}
                outcome={aboutOutcome}
              />
            }
          />
        </div>
      </div>
      {/* The shadow covers the padding of the sheet below. With large text it would take too much of the window. */}
      <div className="bg-surface z-10 -mx-1 mt-1 flex flex-wrap items-center justify-end gap-2 px-1 pt-3 pb-1 [@media(height>=40rem)]:sticky [@media(height>=40rem)]:bottom-0 [@media(height>=40rem)]:shadow-[0_2rem_0_var(--surface)]">
        <p
          id={`${id}-answer`}
          role="status"
          className="text-negative mr-auto min-w-0 text-[0.8125rem] wrap-anywhere max-[50rem]:basis-full max-[50rem]:empty:hidden"
        >
          {isAnswered && answer?.message}
        </p>
        <Button onClick={onCancel}>Abbrechen</Button>
        <Button
          look="primary"
          // Not disabled: it says what is missing, and keeps the focus.
          aria-disabled={!isReady}
          aria-busy={isSending}
          aria-describedby={`${id}-answer`}
          onClick={apply}
          className="aria-disabled:opacity-60"
        >
          {isSending ? "Wird gesendet…" : applyLabel}
        </Button>
      </div>
      {editor && !isSending && (
        <SuggestionMenu
          editor={editor}
          fieldId={fieldId}
          isNarrow={isNarrow}
          onActive={setSuggested}
        />
      )}
    </div>
  );
}

const isSameFormat = (a: NumberFormat | null, b: NumberFormat | null) =>
  a?.kind === b?.kind &&
  (a?.kind === "currency" ? a.currency : null) ===
    (b?.kind === "currency" ? b.currency : null);

function useEditorState(editor: Editor | null): EditorState | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      editor?.on("transaction", listener);
      return () => void editor?.off("transaction", listener);
    },
    [editor],
  );
  const now = () => editor?.state ?? null;
  return useSyncExternalStore(subscribe, now, () => null);
}

/** What a formula results in for an entry, with the values loaded where they are missing, and how to try again. */
function useOutcome({
  values,
  read,
  entryId,
  formula,
  format = null,
  delay = 0,
}: {
  values: EntryValues;
  read: ReadValues;
  entryId: string | null;
  formula: Formula | null;
  format?: NumberFormat | null;
  delay?: number;
}) {
  const uses = formula?.uses;
  const load = (isAgain: boolean) => {
    if (entryId !== null && uses) values.ask(entryId, uses, read, isAgain);
  };
  const ask = useEffectEvent(() => load(false));
  useEffect(() => {
    if (delay === 0) return ask();
    const timer = setTimeout(() => ask(), delay);
    return () => clearTimeout(timer);
  }, [values, entryId, uses, delay]);
  const context = useSyncExternalStore(
    values.subscribe,
    () => (entryId !== null && uses ? values.get(entryId, uses) : null),
    () => null,
  );
  const outcome = useMemo(
    () => outcomeOf(formula, entryId !== null, context, format),
    [formula, entryId, context, format],
  );
  return [outcome, () => load(true)] as const;
}

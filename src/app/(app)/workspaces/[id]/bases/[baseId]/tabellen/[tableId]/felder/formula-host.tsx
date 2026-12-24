"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useState,
} from "react";
import { followChanges, shownIn } from "@/app/_ui/follow-changes";
import { Notice } from "@/app/_ui/form";
import { Button } from "@/app/_ui/button";
import { FormulaEditor } from "@/app/_ui/formula/formula-editor";
import { FormulaSchema } from "@/lib/formulas";
import {
  loadFormulaEditorAction,
  readFormulaValuesAction,
} from "../../../../formula-actions";
import { readerOf } from "./formula-values";
import type { Place } from "./types";

type Loaded = NonNullable<Awaited<ReturnType<typeof loadFormulaEditorAction>>>;
type EditorProps = Omit<
  Parameters<typeof FormulaEditor>[0],
  "place" | "entries" | "read"
>;

/** The editor with the fields and entries of a table. Loaded with its code, which is big. */
export function FormulaHost({
  place,
  ...editor
}: { place: Place } & EditorProps) {
  const { workspaceId, baseId, tableId } = place;
  const [loaded, setLoaded] = useState<Loaded>();
  const [hasFailed, setFailed] = useState(false);
  const load = useCallback(
    () =>
      loadFormulaEditorAction({ workspaceId, baseId, tableId }).then(
        (next) => {
          setFailed(!next);
          if (!next) return;
          // The same fields stay the same object, because another schema loads all values again.
          setLoaded((now) => ({
            ...next,
            fields:
              now && JSON.stringify(now.fields) === JSON.stringify(next.fields)
                ? now.fields
                : next.fields,
          }));
        },
        () => setFailed(true),
      ),
    [workspaceId, baseId, tableId],
  );
  const start = useEffectEvent(() => void load());
  useEffect(() => {
    start();
    // Such as a field that somebody renames meanwhile.
    const following = followChanges({
      workspaceId,
      concerns: (change) =>
        change.type !== "base_entry" && shownIn(baseId)(change),
      refresh: () => void load().finally(() => following.refreshed()),
      onConnection: () => {},
    });
    return following.stop;
  }, [workspaceId, baseId, load]);
  const fields = loaded?.fields;
  const schema = useMemo(() => fields && new FormulaSchema(fields), [fields]);
  const read = useMemo(
    () =>
      readerOf((entryId, uses) =>
        readFormulaValuesAction(
          { workspaceId, baseId, tableId },
          entryId,
          uses,
        ),
      ),
    [workspaceId, baseId, tableId],
  );
  if (!loaded || !schema) {
    return hasFailed ? (
      <div role="status" className="flex flex-wrap items-center gap-2">
        <Notice tone="error">Die Felder wurden nicht geladen.</Notice>
        <Button onClick={() => void load()}>Erneut versuchen</Button>
      </div>
    ) : (
      <p role="status" className="text-muted text-sm">
        Wird geladen…
      </p>
    );
  }
  return (
    <FormulaEditor
      {...editor}
      place={{ schema, tableId }}
      entries={loaded.entries}
      read={read}
    />
  );
}

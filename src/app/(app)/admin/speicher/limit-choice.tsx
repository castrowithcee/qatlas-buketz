"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { controlClass } from "@/app/_ui/choice";
import { fileSize } from "@/app/_ui/files/size";
import { Field, Notice } from "@/app/_ui/form";
import { FormSheet } from "@/app/_ui/form-sheet";
import { setStorageLimitAction, type LimitState } from "./actions";

const GB = 1024 ** 3;
const PRESETS = ["25", "50", "100"];
const CUSTOM = "custom";
const NO_ANSWER: LimitState = {
  tone: "error",
  message: "Der Server hat nicht geantwortet. Versuche es erneut.",
};

/** The element that the link from the list of the workspaces leads to. */
export const limitAnchor = (workspaceId: string) => `workspace-${workspaceId}`;

export function LimitChoice({
  workspaceId,
  name,
  maxBytes,
  version,
}: {
  workspaceId: string;
  name: string;
  maxBytes: number | null;
  version: number;
}) {
  const id = limitAnchor(workspaceId);
  const select = useRef<HTMLSelectElement>(null);
  const [answer, setAnswer] = useState<LimitState>();
  const [chosen, setChosen] = useState("");
  const [pending, start] = useTransition();
  const [isCustom, setCustom] = useState(false);

  useEffect(() => {
    if (window.location.hash !== `#${id}`) return;
    select.current!.focus();
    select.current!.scrollIntoView({ block: "center" });
  }, [id]);

  const preset = PRESETS.find((gb) => Number(gb) * GB === maxBytes);
  const stored = maxBytes === null ? "" : (preset ?? "stored");

  const send = async (gb: string) => {
    const result = await setStorageLimitAction(workspaceId, gb, version).catch(
      () => NO_ANSWER,
    );
    setAnswer(result);
    return result;
  };

  return (
    <div className="flex max-w-48 min-w-32 flex-col gap-1 py-1">
      <select
        ref={select}
        id={id}
        aria-label={`Grenze für ${name}`}
        aria-busy={pending}
        className={controlClass}
        value={pending ? chosen : stored}
        onChange={({ target }) => {
          setAnswer(undefined);
          if (target.value === CUSTOM) return setCustom(true);
          // Not disabled while it waits: that would lose the focus.
          if (pending) return;
          setChosen(target.value);
          start(async () => void (await send(target.value)));
        }}
      >
        {PRESETS.map((gb) => (
          <option key={gb} value={gb}>
            {gb} GB
          </option>
        ))}
        {stored === "stored" && (
          <option value="stored">{fileSize(maxBytes!)}</option>
        )}
        <option value="">Ohne Grenze</option>
        <option value={CUSTOM}>Eigener Wert …</option>
      </select>
      {answer && !isCustom && (
        <Notice tone={answer.tone}>{answer.message}</Notice>
      )}
      {isCustom && (
        <FormSheet
          title={`Grenze für ${name}`}
          submit="Übernehmen"
          error={answer?.tone === "error" ? answer.message : undefined}
          onClose={() => {
            setCustom(false);
            setAnswer(undefined);
          }}
          onSend={async (form) => {
            const gb = String(form.get("gb")).trim();
            // Empty would end the limit.
            const result = await send(gb || "0");
            if (result.tone === "info") setCustom(false);
          }}
        >
          <Field
            label="Grenze in GB"
            name="gb"
            inputMode="decimal"
            autoComplete="off"
            data-autofocus
          />
          <p className="text-muted">
            Liegt die Grenze unter der Belegung, wird nichts gelöscht. Es kommt
            nur nichts Neues dazu.
          </p>
        </FormSheet>
      )}
    </div>
  );
}

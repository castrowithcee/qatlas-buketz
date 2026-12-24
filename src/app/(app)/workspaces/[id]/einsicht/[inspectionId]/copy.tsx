"use client";

import Link from "next/link";
import { useState } from "react";
import { Button, buttonClass } from "@/app/_ui/button";
import { FormSheet } from "@/app/_ui/form-sheet";
import { PlacePicker } from "@/app/_ui/place-picker";
import { Sheet } from "@/app/_ui/sheet";
import { copyInspectedAction, type CopyAnswer, type CopyKind } from "./actions";
import { useInspected } from "./guard";

const TITLE = "Ins Team kopieren";

/** Copies one object of the area into a project or teamspace that the account may edit. */
export function CopyButton({
  object,
}: {
  object: { kind: CopyKind; id: string; name: string };
}) {
  const { workspaceId, inspectionId, check, ...inspected } = useInspected();
  const { kind, id, name } = object;
  // A task only lies in projects.
  const places = inspected.places.filter(
    (place) => kind !== "task" || place.kind === "project",
  );
  const [isOpen, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [copy, setCopy] = useState<
    (Extract<CopyAnswer, { status: "copied" }> & { place: string }) | null
  >(null);

  async function send(form: FormData) {
    const place = places.find((one) => one.id === form.get("placeId"));
    setError(undefined);
    if (place?.kind !== "project" && place?.kind !== "teamspace")
      return setError("Wähle einen Ort.");
    const answer = await copyInspectedAction(
      workspaceId,
      inspectionId,
      { kind, id },
      { kind: place.kind, id: place.id },
    ).catch(() => ({
      status: "error" as const,
      message: "Das Kopieren hat nicht geklappt. Versuche es noch einmal.",
      isGone: false,
    }));
    if (answer.status === "copied") {
      return setCopy({ ...answer, place: place.name });
    }
    setError(answer.message);
    if (answer.isGone) check();
  }
  function close() {
    setOpen(false);
    setCopy(null);
    setError(undefined);
  }

  return (
    <span className="shrink-0 noscript:hidden">
      <Button
        icon="copy"
        compact
        title={TITLE}
        aria-label={`${name} ins Team kopieren`}
        onClick={() => setOpen(true)}
      >
        {TITLE}
      </Button>
      {isOpen && !copy && (
        <FormSheet
          title={`„${name}“ kopieren`}
          submit={places.length > 0 ? "Kopieren" : null}
          error={error}
          onSend={send}
          onClose={close}
        >
          {places.length > 0 ? (
            <PlacePicker
              label="Kopieren nach"
              name="placeId"
              places={places}
              empty="Ort wählen"
              autoFocus
            />
          ) : (
            <p>
              {kind === "task"
                ? "Es gibt kein Projekt, das du bearbeiten darfst."
                : "Es gibt kein Projekt und keinen Teamspace, den du bearbeiten darfst."}
            </p>
          )}
          <p className="text-muted">
            Das Original bleibt, wie es ist. Dass du es kopierst, steht im
            Protokoll.
          </p>
        </FormSheet>
      )}
      {isOpen && copy && (
        <Sheet
          title="Kopiert"
          onClose={close}
          footer={
            <>
              <Button onClick={close}>Schließen</Button>
              <Link href={copy.href} className={buttonClass("primary")}>
                Zur Kopie
              </Link>
            </>
          }
        >
          <div role="status" className="flex flex-col gap-2 text-sm">
            <p className="wrap-anywhere">
              {`„${name}“ liegt jetzt auch in „${copy.place}“.`}
            </p>
            {copy.omitted && <p>{copy.omitted}</p>}
          </div>
        </Sheet>
      )}
    </span>
  );
}

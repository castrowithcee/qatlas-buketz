"use client";

import { useState, type FormEvent } from "react";
import { NO_ANSWER } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/detail/use-send";
import { BOARD_NAME_MAX_LENGTH } from "@/lib/boards/rules";
import {
  restoreBoardVersionAction,
  saveBoardVersionAction,
  type BoardVersionAnswer,
} from "../board-version-actions";
import { Button } from "../button";
import { Field, Notice } from "../form";
import { RestoreDisclosure } from "../restore-disclosure";

function useAnswer() {
  const [answer, setAnswer] = useState<BoardVersionAnswer>();
  const [busy, setBusy] = useState(false);
  async function send(work: () => Promise<BoardVersionAnswer>) {
    if (busy) return;
    setBusy(true);
    setAnswer(
      await work().catch(
        () => ({ status: "refused", message: NO_ANSWER }) as const,
      ),
    );
    setBusy(false);
  }
  const said = answer && (
    <Notice tone={answer.status === "done" ? "info" : "error"}>
      {answer.message}
    </Notice>
  );
  return { send, busy, said };
}

export function SaveBoardVersionForm({ boardId }: { boardId: string }) {
  const { send, busy, said } = useAnswer();
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = String(new FormData(event.currentTarget).get("name"));
    await send(() => saveBoardVersionAction(boardId, name));
  }
  return (
    <form onSubmit={save} className="flex flex-col items-start gap-2 pb-2">
      {said}
      <Field
        label="Name der Fassung"
        name="name"
        autoComplete="off"
        required
        maxLength={BOARD_NAME_MAX_LENGTH}
      />
      <Button type="submit" aria-busy={busy}>
        {busy ? "Wird gespeichert…" : "Version speichern"}
      </Button>
    </form>
  );
}

/** Asks before it restores. */
export function RestoreBoardVersion({
  boardId,
  number,
  when,
}: {
  boardId: string;
  number: number;
  /** Of the version, as it is shown. */
  when: string;
}) {
  const { send, busy, said } = useAnswer();
  return (
    <div className="flex flex-col gap-2">
      {said}
      <RestoreDisclosure label="Diese Fassung">
        <div className="flex flex-col items-start gap-2 pb-3 text-sm">
          <p className="wrap-anywhere">
            Das Board bekommt wieder Inhalt, Name, Hintergrund und Raster dieser
            Fassung: {when}. Der jetzige Stand bleibt als Fassung erhalten.
          </p>
          <Button
            look="primary"
            aria-busy={busy}
            onClick={() =>
              void send(() => restoreBoardVersionAction(boardId, number))
            }
          >
            {busy ? "Wird wiederhergestellt…" : "Fassung wiederherstellen"}
          </Button>
        </div>
      </RestoreDisclosure>
    </div>
  );
}

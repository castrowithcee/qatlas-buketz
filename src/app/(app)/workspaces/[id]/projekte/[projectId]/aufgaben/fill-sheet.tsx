"use client";

import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { Sheet } from "@/app/_ui/sheet";
import { completeAction, type CompleteAnswer, type Fill } from "./actions";
import { ControlInput } from "./control-input";
import { Hidden, NO_ANSWER, useSend } from "./detail/use-send";
import type { Values } from "./values";

const unanswered = (): CompleteAnswer => ({
  status: "refused",
  message: NO_ANSWER,
});

/**
 * Asks for the required fields that keep a task from its status, and sets both at once. Something
 * else that they keep it from brings its own words and action.
 */
export function FillSheet({
  fill: first,
  reason = (title) =>
    `„${title}“ lässt sich erst erledigen, wenn diese Felder ausgefüllt sind.`,
  submit = "Speichern und erledigen",
  complete = completeAction,
  onClose,
  onDone,
}: {
  fill: Fill;
  reason?: (title: string) => string;
  submit?: string;
  complete?: (
    previous: CompleteAnswer | null,
    form: FormData,
  ) => Promise<CompleteAnswer>;
  onClose: () => void;
  onDone: (notice?: string) => void;
}) {
  const id = useId();
  const [fill, setFill] = useState(first);
  const [values, setValues] = useState<Values>({});
  const inputs = useRef<HTMLFormElement>(null);
  const send = useSend<CompleteAnswer>(async (previous, form) => {
    const answer = await complete(previous, form);
    if (answer.status === "saved") onDone(answer.notice);
    else if (answer.fill) setFill(answer.fill);
    return answer;
  }, unanswered);
  // After the sheet, which focuses itself.
  useEffect(() => {
    inputs.current
      ?.querySelector<HTMLElement>("input:not([type=hidden]), select, textarea")
      ?.focus();
  }, []);
  return (
    <Sheet
      title="Pflichtfelder ausfüllen"
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Abbrechen</Button>
          <Button type="submit" look="primary" form={id} disabled={send.busy}>
            {submit}
          </Button>
        </>
      }
    >
      <p className="text-sm break-words">{reason(fill.title)}</p>
      <form {...send.form} id={id} ref={inputs} className="flex flex-col gap-3">
        <Hidden
          fields={{
            projectId: fill.projectId,
            taskId: fill.taskId,
            status: fill.status,
            version: String(fill.version),
          }}
        />
        {fill.controls.map((control) => (
          <div key={control.name}>
            <input type="hidden" name="fill" value={control.name} />
            <ControlInput
              control={control}
              values={values}
              onChange={(name, texts) =>
                setValues((all) => ({ ...all, [name]: texts }))
              }
            />
          </div>
        ))}
      </form>
      {send.answer?.status === "refused" && (
        <Notice tone="error">{send.answer.message}</Notice>
      )}
    </Sheet>
  );
}

/** The sheet for a place that sends a value on its own: `open` takes what the server asks for. */
export function useFillSheet() {
  const [fill, setFill] = useState<Fill | null>(null);
  const close = () => setFill(null);
  return {
    open: setFill,
    // Outside of the task, whose controls are disabled once somebody else deletes it: what is
    // entered here is kept nowhere else.
    sheet:
      fill &&
      createPortal(
        <FillSheet fill={fill} onClose={close} onDone={close} />,
        document.body,
      ),
  };
}

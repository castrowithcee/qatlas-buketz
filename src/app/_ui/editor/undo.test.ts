// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { PageCopy } from "@/lib/pages/collab/copy";
import { deleteBlock } from "./block-commands";
import { block, closeEditors, openEditor, p } from "./test-editor";
import { canRedo, canUndo } from "./undo";

afterEach(closeEditors);

const mention = (account: string) => ({ type: "mention", attrs: { account } });

/** A page with somebody the author sees and somebody and a file that the author does not. */
async function open() {
  const editor = openEditor(
    [
      block("paragraph", "a", {}, "mit ", mention("anna"), " und "),
      block("callout", "b", { kind: "note" }, p("Text", "c"), {
        ...block("paragraph", "d", {}, "für ", mention("bert"), "!"),
      }),
      block("file", "e", { file: "geheim" }),
      p("Ende"),
    ],
    async () => [{ kind: "account", id: "anna", title: "Anna" }],
  );
  await vi.waitFor(() =>
    expect(editor.element.textContent).toMatch(/Anna.*Keine Berechtigung/),
  );
  return editor;
}

it("brings back what was deleted, but not what the author does not see", async () => {
  const editor = await open();
  editor.select("Ende");
  editor.type("Neu ");
  editor.editor.commands.setTextSelection({
    from: 1,
    to: editor.placeOf("Neu"),
  });
  editor.apply(deleteBlock());
  expect(editor.outline()).toBe("p()");
  // As the service has it by then.
  const stored = new PageCopy(Y.encodeStateAsUpdate(editor.doc), 1);
  const sent: Uint8Array[] = [];
  editor.doc.on("update", (update: Uint8Array) => sent.push(update));

  editor.undo();
  expect(editor.outline()).toBe(
    'p("mit " mention[account=anna]() " und ") ' +
      'callout[kind=note](p("Text") p("für Keine Berechtigung!")) ' +
      'p("Keine Berechtigung") p("Neu Ende")',
  );
  expect(editor.onNotice).toHaveBeenCalledOnce();
  expect(stored.join([Y.mergeUpdates(sent)])).toMatchObject({
    status: "ok",
    newTargets: [{ kind: "account", id: "anna" }],
  });

  // What was done before and after can still be undone and done again.
  expect(canRedo(editor.view.state)).toBe(true);
  editor.undo();
  expect(editor.outline()).toContain('p("Ende")');
  expect(canUndo(editor.view.state)).toBe(false);
  expect(editor.undo()).toBe(false);
  editor.editor.commands.redo();
  editor.editor.commands.redo();
  expect(editor.outline()).toBe('p() p("Keine Berechtigung")');
});

it("leaves alone what was there all the time", async () => {
  const editor = await open();
  const before = editor.outline();
  editor.select("Ende");
  editor.type("x");
  editor.undo();
  expect(editor.outline()).toBe(before);
  expect(editor.onNotice).not.toHaveBeenCalled();
});

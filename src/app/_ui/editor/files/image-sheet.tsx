"use client";

import type { Editor } from "@tiptap/core";
import { useState } from "react";
import { Button } from "../../button";
import { Select } from "../../choice";
import { Field } from "../../form";
import { Sheet } from "../../sheet";
import { isEnter } from "../format-bar";
import { linkContext } from "../links/context";
import { openTool } from "../tool-state";
import { leaveTool, useEditorValue } from "../use-editor";
import { asLine, selectedImage, setImage, type ImageAttrs } from "./image";

const WIDTHS = [25, 33, 50, 67, 75];

/** Alternative text, caption, width and alignment of the selected image, changed in one step. */
export function ImageSheet({ editor }: { editor: Editor }) {
  const tool = useEditorValue(editor, openTool);
  return tool === "image" && <Fields editor={editor} />;
}

function Fields({ editor }: { editor: Editor }) {
  // As it was when the sheet opened: what others change meanwhile does not move the fields.
  const [image] = useState(() => selectedImage(editor.state));
  const [alt, setAlt] = useState<string>(image?.attrs.alt ?? "");
  const [caption, setCaption] = useState<string>(image?.attrs.caption ?? "");
  const [width, setWidth] = useState(String(image?.attrs.width ?? ""));
  const [align, setAlign] = useState<string>(
    image?.attrs.align === "left" ? "" : (image?.attrs.align ?? ""),
  );
  if (!image) return null;
  const href = linkContext(editor.schema)?.titles.href(
    "file",
    image.attrs.file,
  );
  const close = () => leaveTool(editor);
  const apply = () =>
    leaveTool(
      editor,
      setImage(image.attrs.id, {
        alt: asLine(alt),
        caption: asLine(caption),
        width: width ? Number(width) : null,
        align: (align || null) as ImageAttrs["align"],
      }),
    );
  // A width that was set elsewhere stays one of the choices.
  const widths = [...new Set([...WIDTHS, Number(image.attrs.width)])]
    .filter((it) => it > 0)
    .sort((a, b) => a - b);
  return (
    <Sheet
      title="Bildangaben"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Abbrechen</Button>
          <Button look="primary" onClick={apply}>
            Übernehmen
          </Button>
        </>
      }
    >
      {/* No form: the editor may stand in one. */}
      <div
        className="flex flex-col gap-3"
        onKeyDown={(event) => {
          if (isEnter(event) && event.target instanceof HTMLInputElement) {
            apply();
          }
        }}
      >
        {href && (
          <a
            href={href}
            className="min-h-target inline-flex items-center self-start underline"
          >
            Datei öffnen
          </a>
        )}
        <Field
          label="Alternativtext"
          data-autofocus
          value={alt}
          onChange={(event) => setAlt(event.target.value)}
        />
        <Field
          label="Beschriftung"
          value={caption}
          onChange={(event) => setCaption(event.target.value)}
        />
        <Select
          label="Breite"
          empty="Automatisch"
          options={widths.map((it) => ({
            id: String(it),
            name: `${it} Prozent`,
          }))}
          value={width}
          onChange={(event) => setWidth(event.target.value)}
        />
        <Select
          label="Ausrichtung"
          empty="Linksbündig"
          options={[
            { id: "center", name: "Zentriert" },
            { id: "right", name: "Rechtsbündig" },
          ]}
          value={align}
          onChange={(event) => setAlign(event.target.value)}
        />
      </div>
    </Sheet>
  );
}

/** Test helper: every block, mark and inline object, and two unknown types (`poll`, `sparkline`). */

import { FORMAT_VERSION, type Page } from "./types";

export function examplePage(): Page {
  let count = 0;
  const id = () => `block${String(++count).padStart(7, "0")}`;
  const text = (value: string) => ({ type: "text" as const, text: value });
  const paragraph = (value: string) => ({
    type: "paragraph" as const,
    attrs: { id: id() },
    content: [text(value)],
  });
  const item = (value: string) => ({
    type: "listItem" as const,
    attrs: { id: id() },
    content: [paragraph(value)],
  });

  return {
    formatVersion: FORMAT_VERSION,
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { id: id(), level: 1, color: "blue", align: "center" },
        content: [text("Überschrift 🚀")],
      },
      {
        type: "paragraph",
        attrs: { id: id(), background: "yellow", align: "right" },
        content: [
          { ...text("fett"), marks: [{ type: "bold" }] },
          { ...text("kursiv"), marks: [{ type: "italic" }] },
          { ...text("durch"), marks: [{ type: "strike" }] },
          { ...text("code"), marks: [{ type: "code" }] },
          { ...text("unter"), marks: [{ type: "underline" }] },
          {
            ...text("Link"),
            marks: [
              {
                type: "link",
                attrs: { href: "https://example.org/a?b=1", title: "Titel" },
              },
            ],
          },
          {
            ...text("bunt"),
            marks: [
              { type: "color", attrs: { text: "red", background: "gray" } },
            ],
          },
          { type: "hardBreak" },
          { type: "reference", attrs: { kind: "page", target: "page-1" } },
          { type: "reference", attrs: { kind: "task", target: "task-1" } },
          {
            type: "reference",
            attrs: { kind: "project", target: "project-1" },
          },
          {
            type: "reference",
            attrs: { kind: "teamspace", target: "teamspace-1" },
          },
          { type: "reference", attrs: { kind: "file", target: "file-1" } },
          {
            type: "weblink",
            attrs: { href: "mailto:a@example.org", title: "Post" },
          },
          { type: "mention", attrs: { account: "account-1" } },
        ],
      },
      {
        type: "paragraph",
        attrs: { id: id() },
        content: [
          text("Verlauf: "),
          { type: "sparkline", attrs: { values: [1, 2, 3] } },
        ],
      },
      { type: "paragraph", attrs: { id: id() } },
      {
        type: "bulletList",
        attrs: { id: id() },
        content: [
          {
            type: "listItem",
            attrs: { id: id() },
            content: [
              paragraph("außen"),
              {
                type: "bulletList",
                attrs: { id: id() },
                content: [item("innen")],
              },
            ],
          },
        ],
      },
      {
        type: "orderedList",
        attrs: { id: id(), start: 3 },
        content: [item("drei")],
      },
      {
        type: "taskList",
        attrs: { id: id() },
        content: [
          {
            type: "taskItem",
            attrs: { id: id(), checked: true },
            content: [paragraph("erledigt")],
          },
          {
            type: "taskItem",
            attrs: { id: id() },
            content: [paragraph("offen")],
          },
        ],
      },
      {
        type: "blockquote",
        attrs: { id: id() },
        content: [paragraph("Zitat")],
      },
      {
        type: "codeBlock",
        attrs: { id: id(), language: "md" },
        content: [text(":::callout\n\t# kein Baustein\n:::")],
      },
      {
        type: "table",
        attrs: { id: id() },
        content: [
          {
            type: "tableRow",
            attrs: { id: id() },
            content: [
              { type: "tableHeader", content: [text("A")] },
              {
                type: "tableHeader",
                attrs: { align: "right", colwidth: [120] },
                content: [text("B | C")],
              },
            ],
          },
          {
            type: "tableRow",
            attrs: { id: id() },
            content: [
              {
                type: "tableCell",
                content: [text("eins"), { type: "hardBreak" }, text("zwei")],
              },
              { type: "tableCell", attrs: { align: "right" } },
            ],
          },
        ],
      },
      { type: "horizontalRule", attrs: { id: id() } },
      {
        type: "callout",
        attrs: { id: id(), kind: "warning", icon: "⚠️" },
        content: [paragraph("Achtung")],
      },
      {
        type: "details",
        attrs: { id: id() },
        content: [
          { type: "detailsSummary", content: [text("Mehr")] },
          { type: "detailsContent", content: [paragraph("Inhalt")] },
        ],
      },
      {
        type: "columns",
        attrs: { id: id() },
        content: [
          {
            type: "column",
            attrs: { id: id(), width: 30 },
            content: [paragraph("links")],
          },
          {
            type: "column",
            attrs: { id: id() },
            content: [
              {
                type: "bulletList",
                attrs: { id: id() },
                content: [item("rechts")],
              },
            ],
          },
        ],
      },
      {
        type: "image",
        attrs: {
          id: id(),
          file: "file-2",
          alt: "Bild",
          caption: "Unterschrift",
          width: 50,
          align: "left",
        },
      },
      { type: "file", attrs: { id: id(), file: "file-3" } },
      {
        type: "base",
        attrs: { id: id(), base: "base-1", view: "view-1" },
      },
      {
        type: "bookmark",
        attrs: { id: id(), kind: "page", target: "page-2" },
      },
      {
        type: "bookmark",
        attrs: { id: id(), href: "/w/seite", title: "Seite" },
      },
      {
        type: "poll",
        attrs: { id: id(), question: "Wann?" },
        content: [paragraph("Morgen")],
      },
      { type: "board", attrs: { id: id(), board: "board-1" } },
      { type: "app", attrs: { id: id(), app: "app-1", start: "start-1" } },
      { type: "form", attrs: { id: id(), base: "base-1", form: "form-1" } },
      {
        type: "button",
        attrs: {
          id: id(),
          base: "base-1",
          field: "field-1",
          entry: "entry-1",
          label: "Inventur [neu] anstoßen",
        },
      },
    ],
  };
}

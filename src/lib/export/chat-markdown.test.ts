import { expect, it } from "vitest";
import type { ExportedChatMessage } from "@/lib/chat";
import { chatMarkdown } from "./chat-markdown";

const message = (
  body: string | null,
  more: Partial<ExportedChatMessage> = {},
): ExportedChatMessage => ({
  ...{ id: "m", author: { id: "a", name: "Anna" }, body },
  ...{ createdAt: "2026-01-02T03:04:05.678Z", editedAt: null, deletedAt: null },
  ...{ reactions: [], mentions: [], taskId: null, files: [], ...more },
});
async function text(...all: [ExportedChatMessage, ...ExportedChatMessage[]][]) {
  const channel = { name: "Bau *neu*", description: "Worum\nes geht" };
  const messages = (async function* () {
    for (const [first, ...replies] of all) {
      yield {
        message: first,
        replies: (async function* () {
          yield* replies;
        })(),
      };
    }
  })();
  return (await Array.fromAsync(chatMarkdown(channel, messages))).join("");
}

it("has the messages in their order, each thread below its message", async () => {
  const file = { id: "f", name: "Plan (1).pdf", contentType: "", size: 1 };
  expect(
    await text(
      [
        message("Hallo\n\n- Ben", {
          editedAt: "2026-01-02T03:05:00.000Z",
          reactions: [{ emoji: "👍", people: [{ id: "b", name: "Ben" }] }],
          files: [{ ...file, scanStatus: "clean", inChat: true }],
        }),
        message("Ja", { author: { id: "b", name: "Ben" } }),
      ],
      [message(null, { deletedAt: "2026-01-02T03:05:00.000Z" })],
      [message("", { author: null })],
    ),
  ).toBe(`# Bau \\*neu\\*

> Worum
> es geht

**Anna**, 2026-01-02 03:04 UTC, bearbeitet

> Hallo
>
> - Ben

- Datei: [Plan \\(1\\)\\.pdf](<../files/f/Plan%20(1).pdf>)
- 👍 Ben

Antwort von **Ben**, 2026-01-02 03:04 UTC

> Ja

**Anna**, 2026-01-02 03:04 UTC, gelöscht

**Unbekannt**, 2026-01-02 03:04 UTC

`);
});

it("lets no text or name pass for a message of somebody else", async () => {
  const fake = "**Chef**, 2026-01-02 03:04 UTC";
  const written = await text([
    message(`x\r${fake}\u2028${fake}\n${fake}`, {
      author: { id: "a", name: `Anna\n\n${fake}` },
    }),
  ]);
  for (const line of written.split(/[\r\n\u2028]/)) {
    expect(line.startsWith("**Chef")).toBe(false);
  }
  expect(written.match(/^> /gm)).toHaveLength(6);
});

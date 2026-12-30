import type { ExportedChat, ExportedChatMessage } from "@/lib/chat";
import { nameInArchive } from "./names";

/**
 * A channel or conversation as a text to read. Every line that somebody has written stands in a quote, so that no message
 * can look like one of somebody else.
 */

export type ReadMessage = {
  message: ExportedChatMessage;
  replies: AsyncIterable<ExportedChatMessage>;
};

/** A name or another short text that somebody chose, without any effect in Markdown. */
const plain = (text: string) =>
  text.replace(/\s+/g, " ").replace(/[\\`*_{}[\]<>()#+\-.!|~&:@]/g, "\\$&");
const quote = (text: string) =>
  text
    .split(/\r\n|[\r\n\u2028\u2029]/)
    .map((line) => (line === "" ? ">" : `> ${line}`))
    .join("\n");
const time = (at: string) => `${at.slice(0, 10)} ${at.slice(11, 16)} UTC`;
const nameOf = (author: ExportedChatMessage["author"]) =>
  plain(
    author?.agent
      ? `${author.agent.tokenName} (Agent)`
      : (author?.name ?? "Unbekannt"),
  );

function messageText(message: ExportedChatMessage, isReply: boolean): string {
  const { author, body, createdAt, editedAt, deletedAt } = message;
  const head = `${isReply ? "Antwort von " : ""}**${nameOf(author)}**, ${time(createdAt)}`;
  if (deletedAt !== null) return `${head}, gelöscht\n\n`;
  const files = message.files.map(
    ({ id, name }) =>
      `- Datei: [${plain(name)}](<../files/${id}/${encodeURIComponent(nameInArchive(name))}>)`,
  );
  const reactions = message.reactions.map(
    ({ emoji, people }) => `- ${emoji} ${people.map(nameOf).join(", ")}`,
  );
  return [
    `${head}${editedAt === null ? "" : ", bearbeitet"}`,
    ...(body ? [quote(body)] : []),
    ...(files.length + reactions.length > 0
      ? [[...files, ...reactions].join("\n")]
      : []),
    "",
  ].join("\n\n");
}

export async function* chatMarkdown(
  { name, description }: Pick<ExportedChat, "name" | "description">,
  messages: AsyncIterable<ReadMessage>,
): AsyncGenerator<string> {
  yield `# ${plain(name)}\n\n`;
  if (description !== "") yield `${quote(description)}\n\n`;
  for await (const { message, replies } of messages) {
    yield messageText(message, false);
    for await (const reply of replies) yield messageText(reply, true);
  }
}

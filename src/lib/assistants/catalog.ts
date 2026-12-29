/** The assistants a person can connect. Nobody else gets in, whatever their document says. */
export type Assistant = {
  /** As shown to people. Never what the document of the assistant calls itself. */
  name: string;
  /** Who gets what the assistant reads here. */
  provider: string;
  /** The addresses it names itself by, each of them that of its document. */
  clientIds: string | RegExp;
};

export const ASSISTANTS: readonly Assistant[] = [
  {
    name: "Claude",
    provider: "Anthropic",
    clientIds: "https://claude.ai/oauth/mcp-oauth-client-metadata",
  },
  {
    name: "Claude Code",
    provider: "Anthropic",
    clientIds: "https://claude.ai/oauth/claude-code-client-metadata",
  },
  {
    name: "ChatGPT",
    provider: "OpenAI",
    // Also one of its own for each connector.
    clientIds:
      /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,128}\/)?client\.json$/,
  },
];

export const assistantOf = (clientId: unknown): Assistant | null =>
  typeof clientId === "string"
    ? (ASSISTANTS.find(({ clientIds }) =>
        typeof clientIds === "string"
          ? clientIds === clientId
          : clientIds.test(clientId),
      ) ?? null)
    : null;

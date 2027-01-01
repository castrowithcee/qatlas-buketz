/**
 * The assistants a person can connect, by the provider a workspace can keep out. Nobody else gets in, whatever their
 * document says. A further provider is one entry here.
 */
export type Provider = {
  /** As stored at connections and in the settings of a workspace. */
  key: string;
  /** As shown to people. */
  name: string;
  /** Who gets what its assistants read here. */
  company: string;
  /** What connecting takes, on the card. */
  pitch: string;
  /** Where the person goes. `connector` leads to a form that is filled in already. */
  url: string;
  connector?: { path: string; ownerPath: string };
  /** In the dialog, in order. The address of the instance is shown in the step that has `address`. */
  steps: readonly { text: string; address?: true }[];
  /** After the steps. */
  note?: string;
  /** For the command line of the provider, where signing in works from the person's own device. */
  command?: (address: string) => string;
  /** Under each of the addresses it names itself by, that of its document. Never what that document calls itself. */
  clients: readonly { name: string; clientIds: string | RegExp }[];
};

export const PROVIDERS: readonly Provider[] = [
  {
    key: "claude",
    name: "Claude",
    company: "Anthropic",
    pitch: "Zwei Klicks, die Adresse ist schon ausgefüllt.",
    url: "https://claude.ai/",
    connector: {
      path: "/customize/connectors",
      ownerPath: "/admin-settings/connectors",
    },
    steps: [
      {
        text: "Claude öffnet sich, Name und Adresse sind schon ausgefüllt. Bestätige dort mit „Hinzufügen“.",
      },
      {
        text: "Klicke in Claude auf „Verbinden“. Qatlas One fragt dich, worauf Claude zugreifen darf.",
      },
    ],
    command: (address) =>
      `claude mcp add --transport http Qatlas_One ${address}`,
    clients: [
      {
        name: "Claude",
        clientIds: "https://claude.ai/oauth/mcp-oauth-client-metadata",
      },
      {
        name: "Claude Code",
        clientIds: "https://claude.ai/oauth/claude-code-client-metadata",
      },
    ],
  },
  {
    key: "chatgpt",
    name: "ChatGPT",
    company: "OpenAI",
    pitch: "Du trägst einmal eine Adresse ein.",
    url: "https://chatgpt.com/",
    steps: [
      {
        text: "Öffne in ChatGPT im Browser „Plugins“, dann das Plus und „Add custom MCP server“.",
      },
      {
        text: "Trage „Qatlas One“ als Name und diese Adresse ein, bestätige den Hinweis und wähle „Create as a plugin“.",
        address: true,
      },
      { text: "Qatlas One fragt dich danach, worauf ChatGPT zugreifen darf." },
    ],
    note: "Ob das geht, hängt von deinem Tarif und deinen Rechten bei ChatGPT ab.",
    clients: [
      {
        name: "ChatGPT",
        // Also one of its own for each connector.
        clientIds:
          /^https:\/\/chatgpt\.com\/oauth\/(?:[A-Za-z0-9_-]{1,128}\/)?client\.json$/,
      },
    ],
  },
];

export type Assistant = {
  /** As shown to people. */
  name: string;
  /** Who gets what the assistant reads here. */
  provider: string;
  /** The key of its Provider. */
  key: string;
  clientIds: string | RegExp;
};

export const ASSISTANTS: readonly Assistant[] = PROVIDERS.flatMap(
  ({ key, company, clients }) =>
    clients.map((client) => ({ ...client, key, provider: company })),
);

export const assistantOf = (clientId: unknown): Assistant | null =>
  typeof clientId === "string"
    ? (ASSISTANTS.find(({ clientIds }) =>
        typeof clientIds === "string"
          ? clientIds === clientId
          : clientIds.test(clientId),
      ) ?? null)
    : null;

/** A link that opens the form of the provider for a new connection, filled in. */
export function connectLink(
  provider: Provider,
  address: string,
  asOwner = false,
): string {
  const { url, connector } = provider;
  if (!connector) return url;
  const query = `modal=add-custom-connector&connectorName=Qatlas One&connectorUrl=${encodeURIComponent(address)}`;
  return `${new URL(asOwner ? connector.ownerPath : connector.path, url)}?${query}`;
}

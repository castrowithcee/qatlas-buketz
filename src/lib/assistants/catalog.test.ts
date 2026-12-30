import { describe, expect, it } from "vitest";
import { assistantOf, connectLink, PROVIDERS } from "./catalog";

const [claude, chatgpt] = PROVIDERS;

describe("the link to the form of a provider", () => {
  it.each([
    "https://qatlas-one.example/mcp",
    "https://münchen.example/a b/?x=1&y=#z+%",
  ])("carries %s as it is", (address) => {
    for (const asOwner of [false, true]) {
      const link = new URL(connectLink(claude!, address, asOwner));
      expect(link.origin + link.pathname).toBe(
        asOwner
          ? "https://claude.ai/admin-settings/connectors"
          : "https://claude.ai/customize/connectors",
      );
      expect([...link.searchParams]).toEqual([
        ["modal", "add-custom-connector"],
        ["connectorName", "Qatlas One"],
        ["connectorUrl", address],
      ]);
      expect(link.hash).toBe("");
    }
  });

  it("is the start page where there is no form to fill in", () => {
    expect(connectLink(chatgpt!, "https://qatlas-one.example/mcp")).toBe(
      "https://chatgpt.com/",
    );
  });
});

it("knows each assistant by the provider a workspace decides about", () => {
  expect(
    [
      "https://claude.ai/oauth/mcp-oauth-client-metadata",
      "https://claude.ai/oauth/claude-code-client-metadata",
      "https://chatgpt.com/oauth/abc/client.json",
      "https://example.org/client.json",
    ].map((id) => assistantOf(id)?.key),
  ).toEqual(["claude", "claude", "chatgpt", undefined]);
});

it("knows the addresses of the assistants and nothing beside them", () => {
  for (const [clientId, name] of [
    ["https://claude.ai/oauth/mcp-oauth-client-metadata", "Claude"],
    ["https://claude.ai/oauth/claude-code-client-metadata", "Claude Code"],
    ["https://chatgpt.com/oauth/client.json", "ChatGPT"],
    ["https://chatgpt.com/oauth/a1_B-2/client.json", "ChatGPT"],
  ]) {
    expect(assistantOf(clientId)?.name, clientId).toBe(name);
  }
  for (const clientId of [
    undefined,
    ["https://chatgpt.com/oauth/client.json"],
    "",
    "claude",
    "http://claude.ai/oauth/mcp-oauth-client-metadata",
    "https://claude.ai/oauth/mcp-oauth-client-metadata/",
    "https://claude.ai/oauth/mcp-oauth-client-metadata?x",
    "https://claude.ai.example.org/oauth/mcp-oauth-client-metadata",
    "https://chatgpt.com/oauth/client.json?x=1",
    "https://chatgpt.com/oauth/client.json#x",
    "https://chatgpt.com/oauth/client.json\n",
    "https://chatgpt.com/oauth//client.json",
    "https://chatgpt.com/oauth/a/b/client.json",
    "https://chatgpt.com/oauth/../client.json",
    "https://chatgpt.com/oauth/%2e%2e/client.json",
    `https://chatgpt.com/oauth/${"a".repeat(129)}/client.json`,
    "https://chatgptXcom/oauth/client.json",
    `https://${"x@"}chatgpt.com/oauth/client.json`,
  ]) {
    expect(assistantOf(clientId), String(clientId)).toBeNull();
  }
});

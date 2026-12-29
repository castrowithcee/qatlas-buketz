import { expect, it } from "vitest";
import { assistantOf } from "./catalog";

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

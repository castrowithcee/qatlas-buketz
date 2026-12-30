import { expect, it, vi } from "vitest";
import { endpoints } from "@/lib/api/endpoints";
import { OPERATIONS, type Operation } from "./operations";

vi.stubEnv("PUBLIC_URL", "http://app.test");
vi.stubEnv("BETTER_AUTH_SECRET", "x".repeat(32));

const shape = (path: string) => path.replace("{catalog}", "statuses");

it.each(Object.entries(OPERATIONS) as [string, Operation][])(
  "%s is a described endpoint that a token may call, behind apiRoute",
  async (_, { method, path, load }) => {
    const described = endpoints.find(
      (endpoint) => endpoint.method === method && endpoint.path === shape(path),
    );
    expect(described).toBeDefined();
    const { inner } = await load();
    expect(inner.options.access).toBe(path.includes("/chat-") ? "chat" : "any");
    // Limits that go beyond a single answer belong to people and scripts.
    expect(described!.limit).not.toBe("exports");
  },
);

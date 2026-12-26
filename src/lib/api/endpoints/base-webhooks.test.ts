import { describe, expect, it } from "vitest";
import {
  baseWebhookChangeSchema,
  baseWebhookCreationSchema,
} from "./base-webhooks";

const table = "0b6f5c1e-1111-4222-8333-444455556666";
const creation = {
  url: "https://example.com/",
  events: ["entry.changed"],
};

describe("the tables of a webhook", () => {
  it("are all of them without a list, and never an empty one", () => {
    const takes = (tableIds?: unknown) =>
      baseWebhookCreationSchema.safeParse({
        ...creation,
        ...(tableIds !== undefined && { tableIds }),
      }).success;
    expect(takes()).toBe(true);
    expect(takes(null)).toBe(true);
    expect(takes([table])).toBe(true);
    expect(takes([])).toBe(false);
  });

  it("can be the only change, also to all of them", () => {
    const takes = (change: object) =>
      baseWebhookChangeSchema.safeParse({ version: 1, ...change }).success;
    expect(takes({ tableIds: null })).toBe(true);
    expect(takes({ active: false })).toBe(true);
    expect(takes({})).toBe(false);
  });
});

it("takes no events of a project", () => {
  expect(
    baseWebhookCreationSchema.safeParse({
      ...creation,
      events: ["task.created"],
    }).success,
  ).toBe(false);
});

import { describe, expect, it } from "vitest";
import { checkManagers } from "./handover-rules";

const creator = { id: "creator", mayCreate: true };
const other = { id: "other", mayCreate: false };
const may = { id: "me", mayCreate: true };
const mayNot = { id: "me", mayCreate: false };

describe("checkManagers", () => {
  it.each([
    ["nobody", [], may, "no_manager"],
    ["somebody unknown", [creator, undefined], may, "unknown_manager"],
    [
      "themselves without the right",
      [mayNot],
      mayNot,
      "own_account_not_allowed",
    ],
    [
      "themselves without the right beside a creator",
      [mayNot, creator],
      mayNot,
      "own_account_not_allowed",
    ],
    ["nobody with the right", [other], mayNot, "creator_needed"],
  ])("refuses %s", (_, managers, actor, status) => {
    expect(checkManagers(managers, actor)).toEqual({ status });
  });

  it.each([
    ["themselves with the right", [may], may],
    ["others when the actor has the right", [other], may],
    ["one with the right among others", [other, creator], mayNot],
  ])("takes %s", (_, managers, actor) => {
    expect(checkManagers(managers, actor)).toBeNull();
  });
});

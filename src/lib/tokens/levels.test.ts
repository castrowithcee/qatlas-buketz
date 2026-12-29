import { describe, expect, it } from "vitest";
import { resolveAccess, type ChatLevel, type TokenLevel } from "./levels";

const levels = (
  projects: TokenLevel,
  knowledge: TokenLevel,
  bases: TokenLevel,
) => ({ levels: { projects, knowledge, bases } });

describe("resolveAccess", () => {
  it("only reads when no level goes further", () => {
    for (const [input, readOnly] of [
      [levels("read", "none", "read"), true],
      [levels("none", "read", "none"), true],
      [levels("read", "comment", "none"), false],
      [levels("none", "none", "edit"), false],
      [levels("manage", "manage", "manage"), false],
    ] as const) {
      expect(resolveAccess(input)).toMatchObject({ ...input, readOnly });
    }
  });

  it("gives a token with levels deleting alone, unless told otherwise", () => {
    const input = levels("edit", "edit", "edit");
    expect(resolveAccess(input)).toMatchObject({
      rights: { delete: true, export: false, import: false, automate: false },
    });
    const rights = { delete: false, export: true, import: true };
    expect(resolveAccess({ ...input, rights })).toMatchObject({
      rights: { ...rights, automate: false },
    });
    expect(
      resolveAccess({ ...input, rights: { ...rights, automate: true } }),
    ).toMatchObject({ rights: { ...rights, automate: true } });
  });

  it("keeps the two kinds of tokens from before the levels", () => {
    const { levels: everywhere } = levels("manage", "manage", "manage");
    expect(resolveAccess({ readOnly: false })).toEqual({
      ...{ readOnly: false, levels: everywhere, chat: "none" },
      rights: { delete: true, export: true, import: true, automate: false },
    });
    expect(resolveAccess({ readOnly: true })).toEqual({
      ...{ readOnly: true, levels: everywhere, chat: "none" },
      rights: { delete: false, export: true, import: false, automate: false },
    });
  });

  it("opens the chat only when told so, and nothing else with it", () => {
    for (const [input, readOnly] of [
      [levels("manage", "manage", "manage"), false],
      [{ readOnly: false }, false],
      [{ readOnly: true }, true],
    ] as const) {
      expect(resolveAccess(input)).toMatchObject({ chat: "none", readOnly });
      const chat = "write";
      expect(resolveAccess({ ...input, chat })).toMatchObject({
        chat,
        readOnly,
      });
    }
    // The chat alone is access, but nothing outside of it is written then.
    for (const chat of ["read", "write"] as const) {
      const input = { ...levels("none", "none", "none"), chat };
      expect(resolveAccess(input)).toMatchObject({ ...input, readOnly: true });
    }
    expect(
      resolveAccess({
        ...levels("read", "none", "none"),
        chat: "comment" as ChatLevel,
      }),
    ).toBe("invalid_levels");
  });

  it("refuses no access at all, a level that does not exist and both forms at once", () => {
    expect(resolveAccess({})).toBe("invalid_levels");
    expect(
      resolveAccess({ ...levels("edit", "edit", "edit"), readOnly: true }),
    ).toBe("invalid_levels");
    expect(resolveAccess(levels("none", "none", "none"))).toBe("no_access");
    expect(resolveAccess(levels("read", "owner" as TokenLevel, "none"))).toBe(
      "invalid_levels",
    );
  });
});

import { describe, expect, it } from "vitest";
import type { Endpoint } from "./contract";
import { endpoints } from "./endpoints";

/**
 * What reads like deleting, exporting or importing needs its right, so that a new endpoint cannot
 * slip past a token that lacks it, or a place here with the reason why it needs none.
 */

const readsLikeARight = ({ method, path, responses }: Endpoint) =>
  method === "DELETE" ||
  (method !== "GET" &&
    /delet|trash|purge|cleanup|discard|remov|undo/.test(path)) ||
  /export|archive|import|download/.test(path) ||
  responses[200] === "binary";

const EXCEPTIONS: { reason: string; calls: RegExp[] }[] = [
  {
    reason: "ends an assignment or a link, which is editing",
    calls: [
      /^DELETE .*\/(members|access)\/\{\w+\}$/,
      /^DELETE \/api\/v1\/(projects|teamspaces|bases)\/\{\w+\}\/groups\/\{groupId\}$/,
      /^DELETE .*\/editors$/,
      /^DELETE .*\/links\/\{kind\}\/\{linkedId\}$/,
      /^DELETE \/api\/v1\/tasks\/\{taskId\}\/(blocked-by\/\{blockerId\}|projects\/\{projectId\}|claim)$/,
      /^DELETE \/api\/v1\/attachments\/\{attachmentId\}$/,
      /^DELETE .*\/entries\/\{entryId\}\/attachments\/\{fileId\}$/,
      /^DELETE \/api\/v1\/notifications\/devices\/\{deviceId\}$/,
      /^DELETE \/api\/v1\/me\/calendars\/\{calendarId\}$/,
      /^POST \/api\/v1\/projects\/\{projectId\}\/fields\/\{projectFieldId\}\/removal$/,
    ],
  },
  {
    reason: "removes a value of an object, which is editing",
    calls: [/^DELETE .*\/symbol\/image$/],
  },
  {
    reason: "only tells what would happen",
    calls: [/^POST .*\/delete\/preview$/],
  },
  {
    reason:
      "mostly edits, the database refuses it where it would trash something",
    calls: [/^POST \/api\/v1\/bases\/\{baseId\}\/history\/\{lineId\}\/undo$/],
  },
  {
    reason: "tells of an import, and imports nothing",
    calls: [/^GET .*\/(base-|page-)?imports(\/.*)?$/],
  },
  {
    reason: "reads what is looked at, not an export",
    calls: [
      /^GET .*\/files\/\{fileId\}\/content$/,
      /^GET .*\/symbol\/image$/,
      /^GET .*\/link-previews\/\{previewId\}\/\{asset\}$/,
    ],
  },
];

const called = ({ method, path }: Endpoint) => `${method} ${path}`;
const excepted = (endpoint: Endpoint) =>
  EXCEPTIONS.some(({ calls }) =>
    calls.some((call) => call.test(called(endpoint))),
  );

describe("the rights of a token", () => {
  it("are asked by all that deletes, exports or imports", () => {
    expect(
      endpoints
        .filter((e) => readsLikeARight(e) && !e.right && !excepted(e))
        .map(called),
    ).toEqual([]);
  });

  it("are asked by everything about webhooks and by every change of a rule", () => {
    const automates = ({ method, path }: Endpoint) =>
      path.includes("/webhooks") ||
      (/\/(automations|workflows)(\/|$)/.test(path) && method !== "GET");
    expect(endpoints.filter((e) => e.right === "automate").map(called)).toEqual(
      endpoints.filter(automates).map(called),
    );
  });

  it("have no exception that is not one any more", () => {
    for (const { calls } of EXCEPTIONS) {
      for (const call of calls) {
        const matched = endpoints.filter((e) => call.test(called(e)));
        expect(matched.length, `${call}`).toBeGreaterThan(0);
        expect(matched.filter((e) => e.right).map(called), `${call}`).toEqual(
          [],
        );
      }
    }
  });
});

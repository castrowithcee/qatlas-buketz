import { describe, expect, it, vi } from "vitest";
import { GET } from "@/app/sw.js/route";
import { classifyPath, SERVICE_WORKER_PATH } from "@/lib/auth/routes";
import { SERVICE_WORKER } from "./service-worker";

const ORIGIN = "https://app.test";

/** Runs the worker against a stand-in for its global scope. */
function start(windows: object[] = []) {
  const listeners = new Map<string, (event: object) => void>();
  const self = {
    location: { origin: ORIGIN },
    addEventListener: (type: string, listener: (event: object) => void) =>
      void listeners.set(type, listener),
    skipWaiting: vi.fn(),
    registration: { showNotification: vi.fn() },
    navigator: {
      setAppBadge: vi.fn<(count: number) => Promise<void>>(async () => {}),
    },
    clients: {
      claim: vi.fn(),
      matchAll: vi.fn(async () => windows),
      openWindow: vi.fn(),
    },
  };
  new Function("self", SERVICE_WORKER)(self);
  const dispatch = async (type: string, event: object = {}) => {
    const waited: unknown[] = [];
    listeners.get(type)?.({
      ...event,
      waitUntil: (work: unknown) => waited.push(work),
    });
    await Promise.all(waited);
  };
  return { self, listeners, dispatch };
}

const click = (url: string) => ({
  notification: { close: vi.fn(), data: { url } },
});

describe("the service worker", () => {
  it("is served to everybody and checked again each time", async () => {
    expect(classifyPath(SERVICE_WORKER_PATH)).toBe("public");
    const response = GET();
    expect(response.headers.get("content-type")).toContain("text/javascript");
    expect(response.headers.get("cache-control")).toBe("no-cache");
    expect(await response.text()).toBe(SERVICE_WORKER);
  });

  it("has nothing to do with requests", () => {
    expect([...start().listeners.keys()].sort()).toEqual([
      "activate",
      "install",
      "notificationclick",
      "push",
    ]);
  });

  it("shows a message with its id as the tag", async () => {
    const { self, dispatch } = start();
    const message = {
      id: "n1",
      title: "Anna",
      body: "Neu",
      url: "/hinweise/n1",
    };
    await dispatch("push", { data: { json: () => message } });
    expect(self.registration.showNotification).toHaveBeenCalledWith("Anna", {
      body: "Neu",
      tag: "n1",
      icon: "/icon/192",
      data: { url: "/hinweise/n1" },
    });
  });

  it("puts the number on the symbol of the app where that is possible", async () => {
    const push = async (
      badge: unknown,
      change: (self: { navigator: object }) => void = () => {},
    ) => {
      const { self, dispatch } = start();
      change(self);
      await dispatch("push", { data: { json: () => ({ badge }) } });
      expect(self.registration.showNotification).toHaveBeenCalled();
      return self.navigator.setAppBadge?.mock.calls;
    };
    expect(await push(3)).toEqual([[3]]);
    expect(await push(0)).toEqual([[0]]);
    for (const none of [undefined, "3", -1, 1.5]) {
      expect(await push(none), String(none)).toEqual([]);
    }
    await push(3, (self) => void (self.navigator = {}));
    await push(3, (self) => {
      self.navigator = {
        setAppBadge: vi.fn().mockRejectedValue(new Error("refused")),
      };
    });
  });

  it("shows a neutral one for what it cannot read", async () => {
    for (const data of [
      null,
      {
        json: () => {
          throw new SyntaxError();
        },
      },
      { json: () => null },
    ]) {
      const { self, dispatch } = start();
      await dispatch("push", { data });
      expect(self.registration.showNotification).toHaveBeenCalledWith(
        "Qatlas One",
        expect.objectContaining({ data: { url: "/hinweise" } }),
      );
    }
  });

  it("leads an open window there", async () => {
    const focused = { navigate: vi.fn(async () => ({})) };
    const open = { focus: vi.fn(async () => focused) };
    const { self, dispatch } = start([open]);
    const event = click("/hinweise/n1");
    await dispatch("notificationclick", event);
    expect(event.notification.close).toHaveBeenCalled();
    expect(focused.navigate).toHaveBeenCalledWith(`${ORIGIN}/hinweise/n1`);
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });

  it("opens a window without one, or with one that cannot be led", async () => {
    const stuck = {
      focus: async () => ({
        navigate: async () => {
          throw new TypeError();
        },
      }),
    };
    for (const windows of [[], [stuck]]) {
      const { self, dispatch } = start(windows);
      await dispatch("notificationclick", click("/hinweise/n1"));
      expect(self.clients.openWindow).toHaveBeenCalledWith(
        `${ORIGIN}/hinweise/n1`,
      );
    }
  });

  it("opens nothing of another origin", async () => {
    const { self, dispatch } = start();
    for (const url of ["https://other.test/x", "//other.test/x"]) {
      await dispatch("notificationclick", click(url));
    }
    expect(self.clients.matchAll).not.toHaveBeenCalled();
    expect(self.clients.openWindow).not.toHaveBeenCalled();
  });
});

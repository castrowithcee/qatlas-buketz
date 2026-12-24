// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { pushDeviceAction } from "./push-actions";
import { currentPushDevice, endPushSubscription } from "./push-device";

vi.mock("./push-actions", () => ({ pushDeviceAction: vi.fn() }));

const unsubscribe = vi.fn();
const subscription = { endpoint: "https://push.test/1", unsubscribe };

beforeEach(() => {
  vi.resetAllMocks();
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {
      getRegistration: async () => ({
        pushManager: { getSubscription: async () => subscription },
      }),
    },
  });
});

describe("the subscription of the browser", () => {
  it("stays when it is of this account", async () => {
    vi.mocked(pushDeviceAction).mockResolvedValue("device");
    expect(await currentPushDevice()).toBe("device");
    expect(pushDeviceAction).toHaveBeenCalledWith(subscription.endpoint);
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("ends when it is not", async () => {
    vi.mocked(pushDeviceAction).mockResolvedValue(null);
    expect(await currentPushDevice()).toBeNull();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("stays without an answer", async () => {
    vi.mocked(pushDeviceAction).mockResolvedValue(undefined);
    expect(await currentPushDevice()).toBeNull();
    vi.mocked(pushDeviceAction).mockRejectedValue(new Error("offline"));
    expect(await currentPushDevice()).toBeNull();
    expect(unsubscribe).not.toHaveBeenCalled();
  });

  it("ends for a sign-out without ever failing it", async () => {
    unsubscribe.mockRejectedValue(new Error("no"));
    await expect(endPushSubscription()).resolves.toBeUndefined();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});

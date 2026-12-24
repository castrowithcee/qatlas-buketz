// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentPushDevice } from "@/app/_ui/push-device";
import { removePushDeviceAction } from "./actions";
import { PhoneSection } from "./phone-section";
import { PHONE_TEXTS, phoneState, type Device } from "./phone-state";

vi.mock("@/app/_ui/push-device", () => ({
  currentPushDevice: vi.fn(),
  endPushSubscription: vi.fn(),
}));
vi.mock("./actions", () => ({
  removePushDeviceAction: vi.fn(),
  signUpPushDeviceAction: vi.fn(),
}));

const fine: Device = {
  hasKey: true,
  needsInstall: false,
  supported: true,
  denied: false,
  isSignedUp: false,
  devices: 0,
};

const requestPermission = vi.fn();
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(currentPushDevice).mockResolvedValue(null);
  vi.stubGlobal("PushManager", class {});
  vi.stubGlobal("Notification", {
    permission: "default",
    requestPermission,
  });
  Object.defineProperty(navigator, "serviceWorker", {
    configurable: true,
    value: {},
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the state of a device", () => {
  it("names what stands in the way", () => {
    const state = (change: Partial<Device>) =>
      phoneState({ ...fine, ...change });
    expect(state({})).toBe("off");
    expect(state({ hasKey: false, supported: false })).toBe("no_key");
    expect(state({ needsInstall: true, supported: false })).toBe(
      "install_first",
    );
    expect(state({ supported: false })).toBe("unsupported");
    expect(state({ denied: true })).toBe("denied");
    expect(state({ devices: 10 })).toBe("limit");
    expect(state({ devices: 10, isSignedUp: true })).toBe("on");
  });
});

describe("the section about the phone", () => {
  const device = { id: "d1", name: "Chrome auf Android", date: "1. März 2030" };

  it("asks for the permission only after a tap", async () => {
    requestPermission.mockResolvedValue("denied");
    render(<PhoneSection publicKey="key" devices={[]} />);
    const allow = await screen.findByRole("button", { name: "Erlauben" });
    expect(requestPermission).not.toHaveBeenCalled();
    fireEvent.click(allow);
    expect(await screen.findByText(PHONE_TEXTS.denied)).toBeTruthy();
  });

  it("offers nothing without a key", () => {
    render(<PhoneSection publicKey={null} devices={[]} />);
    expect(screen.getByText(PHONE_TEXTS.no_key)).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("marks this device and removes it", async () => {
    vi.mocked(currentPushDevice).mockResolvedValue("d1");
    vi.mocked(removePushDeviceAction).mockResolvedValue(true);
    render(<PhoneSection publicKey="key" devices={[device]} />);
    expect(await screen.findByText(/Dieses Gerät$/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: "Chrome auf Android abmelden" }),
    );
    expect(await screen.findByText(PHONE_TEXTS.off)).toBeTruthy();
    expect(removePushDeviceAction).toHaveBeenCalledWith("d1");
  });
});

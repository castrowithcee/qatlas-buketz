"use client";

import { useEffect, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";
import { currentPushDevice, endPushSubscription } from "@/app/_ui/push-device";
import { SERVICE_WORKER_PATH } from "@/lib/auth/routes";
import { removePushDeviceAction, signUpPushDeviceAction } from "./actions";
import { PHONE_TEXTS, phoneState, type Device } from "./phone-state";

const FAILED =
  "Das hat nicht geklappt. Prüfe die Verbindung und versuche es erneut.";

export type ShownDevice = { id: string; name: string; date: string };

type Browser = Pick<
  Device,
  "needsInstall" | "supported" | "denied" | "isSignedUp"
> & { id: string | null };

function readBrowser(): Omit<Browser, "id" | "isSignedUp"> {
  const { userAgent, maxTouchPoints } = navigator;
  // An iPad says it is a Mac, but has a touch screen.
  const isIos =
    /iPhone|iPad|iPod/.test(userAgent) ||
    (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
  const isInstalled =
    (navigator as { standalone?: boolean }).standalone === true ||
    window.matchMedia?.("(display-mode: standalone)").matches === true;
  return {
    needsInstall: isIos && !isInstalled,
    supported:
      "serviceWorker" in navigator &&
      "PushManager" in window &&
      "Notification" in window,
    denied: "Notification" in window && Notification.permission === "denied",
  };
}

/** Signs this browser up with a new subscription, so that none of another key or account stays. */
async function signUp(publicKey: string) {
  await navigator.serviceWorker.register(SERVICE_WORKER_PATH);
  const { pushManager } = await navigator.serviceWorker.ready;
  await (await pushManager.getSubscription())?.unsubscribe();
  const subscription = await pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: publicKey,
  });
  const { endpoint, keys } = subscription.toJSON();
  const result = await signUpPushDeviceAction({ endpoint, keys, publicKey });
  if (result.status !== "signed_up") await subscription.unsubscribe();
  return result;
}

/** The state of this device and the devices of the account. */
export function PhoneSection({
  publicKey,
  devices,
}: {
  publicKey: string | null;
  devices: ShownDevice[];
}) {
  /** Unknown on the server and until the subscription is checked. */
  const [browser, setBrowser] = useState<Browser>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    let isShown = true;
    void currentPushDevice().then((id) => {
      if (isShown) setBrowser({ ...readBrowser(), id, isSignedUp: !!id });
    });
    return () => void (isShown = false);
  }, []);

  const state =
    publicKey === null
      ? "no_key"
      : browser &&
        phoneState({ ...browser, hasKey: true, devices: devices.length });

  async function allow() {
    setError(undefined);
    setBusy(true);
    try {
      // First, while the tap still counts: browsers ask only then.
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setBrowser((now) => now && { ...now, denied: permission === "denied" });
        return;
      }
      // A check that runs would end what is made now.
      await currentPushDevice();
      const result = await signUp(publicKey!);
      if (result.status === "signed_up") {
        const { id } = result.device;
        setBrowser((now) => now && { ...now, id, isSignedUp: true });
      } else {
        setError(
          result.status === "limit_reached" ? PHONE_TEXTS.limit : FAILED,
        );
      }
    } catch {
      setError(FAILED);
    } finally {
      setBusy(false);
    }
  }

  async function remove(id: string) {
    setError(undefined);
    setBusy(true);
    try {
      const isThis = id === browser?.id;
      if (!(await removePushDeviceAction(id))) return setError(FAILED);
      if (!isThis) return;
      await endPushSubscription();
      setBrowser((now) => now && { ...now, id: null, isSignedUp: false });
    } catch {
      setError(FAILED);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-muted min-w-0 flex-1 basis-48">
          {state && PHONE_TEXTS[state]}
        </p>
        {state === "off" && (
          <Button icon="bell" disabled={busy} onClick={allow}>
            Erlauben
          </Button>
        )}
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {devices.length > 0 && (
        <ul aria-label="Angemeldete Geräte" className="divide-line divide-y">
          {devices.map((device) => (
            <li
              key={device.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
                <span className="block font-semibold">{device.name}</span>
                <span className="text-muted">
                  Angemeldet am {device.date}
                  {device.id === browser?.id && " · Dieses Gerät"}
                </span>
              </span>
              <Button
                disabled={busy}
                aria-label={`${device.name} abmelden`}
                onClick={() => remove(device.id)}
              >
                Abmelden
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

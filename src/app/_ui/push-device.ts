import { pushDeviceAction } from "./push-actions";

/** The push subscription of this browser. Never more than one, for whoever signed it up. */
async function subscriptionOfBrowser() {
  const registration = await navigator.serviceWorker?.getRegistration("/");
  return (await registration?.pushManager?.getSubscription()) ?? null;
}

/** Ends the subscription of this browser. Never rejects. */
export async function endPushSubscription(): Promise<void> {
  try {
    await (await subscriptionOfBrowser())?.unsubscribe();
  } catch {
    // The server has no device for it after a sign-out, and the next check ends it.
  }
}

async function check(): Promise<string | null> {
  const subscription = await subscriptionOfBrowser();
  if (!subscription) return null;
  const id = await pushDeviceAction(subscription.endpoint);
  // Of another account, of an ended session, removed, replaced or of a former key: it goes, so that
  // nothing shows here that is not for this account. A tap signs up again without another question.
  if (id === null) await subscription.unsubscribe();
  return id ?? null;
}

let checking: Promise<string | null> | undefined;

/**
 * The id under which this browser gets notifications for the account that uses it, null when it does
 * not. Ends a subscription that is not of this account. One check at a time, so that none ends what
 * a sign-up is about to make.
 */
export function currentPushDevice(): Promise<string | null> {
  checking ??= check()
    .catch(() => null)
    .finally(() => (checking = undefined));
  return checking;
}

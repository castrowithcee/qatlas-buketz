import {
  findApp,
  openApp,
  openPublicApp,
  readAppSignIn,
  type AppLook,
} from "@/lib/apps";
import { readAppAddress } from "@/lib/apps/address-rules";
import { getSessionActor } from "@/lib/auth/access";

/**
 * What the device of whoever asks may know of the app at the address: who may open it all of its look, everybody else
 * what the sign-in there shows or a public app does. Null for nothing, which is the same for every address.
 */
export async function readDeviceLook(
  request: Request,
  asked: string,
): Promise<{ address: string; look: AppLook } | null> {
  const known = readAppAddress(asked);
  if (!known) return null;
  const actor = await getSessionActor(request.headers);
  const found = actor && (await findApp(actor, known));
  const app = found && (await openApp(actor, found.id));
  if (app) return { address: found.address, look: app };
  const look = await readAppSignIn(known);
  // Not under its present address, which only those may learn who can open it.
  if (look) return { address: known, look };
  const open = await openPublicApp(known);
  return open && { address: open.address, look: open };
}

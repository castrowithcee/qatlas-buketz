import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { isAccountOpen } from "@/lib/auth/account-state";
import { accountActor, type Actor } from "@/lib/auth/actor";
import { readAuthSecret } from "@/lib/auth/config";
import { HTML_RUNS_PREFIX, readHtmlPreviewUrl } from "./html-preview-url";
import { getDownload, type DownloadableFile } from "./index";
import { isHtmlName } from "./rules";

/**
 * One start of an HTML file with its scripts. Its address on the second domain is the only thing
 * that opens it there, as nobody has a session on that domain. It is sealed: the script in the file
 * can read it, and must learn nothing of the account from it. Never log one.
 */
export type HtmlRun = { accountId: string; fileId: string; version: number };

/** Only for the browser to load the frame. Whoever starts the file again gets a new address. */
export const HTML_RUN_MS = 60_000;

const CIPHER = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

let key: Buffer | undefined;
const sealingKey = () =>
  (key ??= Buffer.from(
    hkdfSync("sha256", readAuthSecret(), "", "qatlas-one html run", 32),
  ));

export function sealHtmlRun(
  { accountId, fileId, version }: HtmlRun,
  now = Date.now(),
): string {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, sealingKey(), nonce);
  return Buffer.concat([
    nonce,
    cipher.update(
      JSON.stringify([accountId, fileId, version, now + HTML_RUN_MS]),
    ),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64url");
}

/** Null for what this instance has not sealed, and for what is over. */
export function readHtmlRun(token: string, now = Date.now()): HtmlRun | null {
  const sealed = Buffer.from(token, "base64url");
  if (
    sealed.length <= NONCE_BYTES + TAG_BYTES ||
    // The decoder skips what does not belong there.
    sealed.toString("base64url") !== token
  ) {
    return null;
  }
  let text: string;
  try {
    const cipher = createDecipheriv(
      CIPHER,
      sealingKey(),
      sealed.subarray(0, NONCE_BYTES),
      { authTagLength: TAG_BYTES },
    );
    cipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    text = Buffer.concat([
      cipher.update(sealed.subarray(NONCE_BYTES, -TAG_BYTES)),
      cipher.final(),
    ]).toString();
  } catch {
    return null;
  }
  const [accountId, fileId, version, until] = JSON.parse(text) as [
    string,
    string,
    number,
    number,
  ];
  return now < until ? { accountId, fileId, version } : null;
}

/** The version of an HTML file that the actor sees, null unless the virus scan has let it pass. */
async function findReleased(
  actor: Actor,
  fileId: string,
): Promise<DownloadableFile | null> {
  const download = await getDownload(actor, fileId);
  return download.status === "ok" &&
    download.file.scanStatus !== "pending" &&
    isHtmlName(download.file)
    ? download.file
    : null;
}

/** The address of a new run. Null without a second domain, for a token and for who may not see the file. */
export async function startHtmlRun(
  actor: Actor,
  fileId: string,
): Promise<string | null> {
  const url = readHtmlPreviewUrl();
  if (!url || actor.tokenId) return null;
  const file = await findReleased(actor, fileId);
  if (!file) return null;
  const { accountId } = actor;
  const token = sealHtmlRun({ accountId, fileId, version: file.version });
  return `${url.origin}${HTML_RUNS_PREFIX}${token}`;
}

/** The file of a run. The right may have ended since it was started, and the file may have changed. */
export async function openHtmlRun({
  accountId,
  fileId,
  version,
}: HtmlRun): Promise<DownloadableFile | null> {
  if (!(await isAccountOpen(accountId))) return null;
  const file = await findReleased(accountActor(accountId), fileId);
  return file?.version === version ? file : null;
}

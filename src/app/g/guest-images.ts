import type { BoardImages } from "@/app/_ui/board/board-editor";
import { isBoardImage, NOT_AN_IMAGE } from "@/app/_ui/board/image-files";
import { guestImagePath } from "@/lib/auth/routes";
import { uploadImage } from "./requests";

/** An image is held back by the virus scan, and until the board that shows it was looked through. */
const RETRIES_MS = [3_000, 5_000, 10_000, 20_000, 40_000, 60_000];
const LATER_MS = 120_000;
/** About an hour. After that it is only asked for again when somebody changes the image on the board. */
const MAX_TRIES = 35;
/** A board can show hundreds, and a whole workshop asks from one address. */
const AT_ONCE = 4;

type Wanted = {
  address: Promise<string | null>;
  done: (address: string | null) => void;
  tries: number;
  dueAt: number;
  isLoading: boolean;
};

export type GuestImages = BoardImages & {
  /** Of an image that is in this tab already. */
  addressOf: (fileId: string) => string | null;
  /** Nothing of the images stays. */
  forget: () => void;
};

/**
 * The images of a board as a guest sees them. Their bytes are only in the memory of this tab, so that they are gone
 * together with the board. An own one is shown at once, all others once the app hands them out.
 */
export function guestImages(linkId: string): GuestImages {
  const addresses = new Map<string, string>();
  const wanted = new Map<string, Wanted>();
  let loading = 0;
  let pausedUntil = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let isOver = false;

  function keep(fileId: string, content: Blob): string {
    const address = URL.createObjectURL(content);
    addresses.set(fileId, address);
    return address;
  }

  async function load(fileId: string): Promise<string | null> {
    try {
      const response = await fetch(guestImagePath(linkId, fileId));
      if (response.status === 429) {
        const seconds = Number(response.headers.get("retry-after")) || 60;
        pausedUntil = Date.now() + seconds * 1_000;
      }
      if (!response.ok) return null;
      const content = await response.blob();
      return isOver ? null : (addresses.get(fileId) ?? keep(fileId, content));
    } catch {
      return null;
    }
  }

  async function attempt(fileId: string, one: Wanted) {
    loading++;
    one.isLoading = true;
    const address = await load(fileId);
    loading--;
    one.isLoading = false;
    if (isOver) return;
    one.dueAt = Date.now() + (RETRIES_MS[one.tries++] ?? LATER_MS);
    if (address || one.tries >= MAX_TRIES) {
      wanted.delete(fileId);
      one.done(address);
    }
    run();
  }

  function run() {
    clearTimeout(timer);
    let next = Infinity;
    for (const [fileId, one] of wanted) {
      if (one.isLoading) continue;
      const wait = Math.max(one.dueAt, pausedUntil) - Date.now();
      if (wait > 0) next = Math.min(next, wait);
      // Otherwise the end of another one comes back here.
      else if (loading < AT_ONCE) void attempt(fileId, one);
    }
    if (next < Infinity) timer = setTimeout(run, next);
  }

  return {
    addressOf: (fileId) => addresses.get(fileId) ?? null,
    async resolve(fileId) {
      const known = addresses.get(fileId);
      if (known || isOver) return known ?? null;
      let one = wanted.get(fileId);
      if (!one) {
        const { promise, resolve } = Promise.withResolvers<string | null>();
        one = {
          address: promise,
          done: resolve,
          tries: 0,
          dueAt: 0,
          isLoading: false,
        };
        wanted.set(fileId, one);
        run();
      }
      return one.address;
    },
    resolveNow: async (fileId) => addresses.get(fileId) ?? load(fileId),
    async store(file) {
      if (!isBoardImage(file)) throw new Error(NOT_AN_IMAGE);
      const answer = await uploadImage(linkId, file);
      if (answer.status !== "ok" || isOver) {
        throw new Error(
          answer.status === "refused"
            ? answer.message
            : "Das Bild wurde nicht hochgeladen.",
        );
      }
      const { fileId } = answer.value;
      keep(fileId, file);
      return fileId;
    },
    forget() {
      isOver = true;
      clearTimeout(timer);
      wanted.clear();
      addresses.forEach((address) => URL.revokeObjectURL(address));
      addresses.clear();
    },
  };
}

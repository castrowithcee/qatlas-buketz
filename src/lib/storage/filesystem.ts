import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import {
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  statfs,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { assertStorageKey } from "./key";
import { measure, StorageNotFoundError, type Storage } from "./types";

// Inside the root, so that the rename stays on one volume and is atomic.
const TEMPORARY = ".tmp";

function isMissing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === "ENOENT";
}

export function filesystemStorage(root: string): Storage {
  const pathOf = (key: string) => {
    assertStorageKey(key);
    return join(root, key);
  };

  return {
    async write(key, source, maxBytes) {
      const target = pathOf(key);
      await mkdir(join(root, TEMPORARY), { recursive: true });
      const temporary = join(root, TEMPORARY, randomUUID());
      const { body, result } = measure(source, maxBytes);
      try {
        await pipeline(
          body,
          createWriteStream(temporary, {
            flags: "wx",
            mode: 0o600,
            flush: true,
          }),
        );
        await mkdir(dirname(target), { recursive: true });
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { force: true });
        throw error;
      }
      return result();
    },

    async read(key, range) {
      const path = pathOf(key);
      try {
        return (await open(path, "r")).createReadStream(range);
      } catch (error) {
        if (isMissing(error)) throw new StorageNotFoundError();
        throw error;
      }
    },

    async stat(key) {
      const path = pathOf(key);
      try {
        return { size: (await stat(path)).size };
      } catch (error) {
        if (isMissing(error)) return null;
        throw error;
      }
    },

    async delete(key) {
      await rm(pathOf(key), { force: true });
    },

    async removeStale(olderThanMs) {
      const directory = join(root, TEMPORARY);
      let names: string[];
      try {
        names = await readdir(directory);
      } catch (error) {
        if (isMissing(error)) return 0;
        throw error;
      }
      // A running write keeps the modification time fresh.
      const limit = Date.now() - olderThanMs;
      let removed = 0;
      for (const name of names) {
        const path = join(directory, name);
        try {
          if ((await stat(path)).mtimeMs > limit) continue;
          await rm(path);
          removed += 1;
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
      }
      return removed;
    },

    async check() {
      // Among the unfinished writes, so that removeStale takes what a crash leaves.
      const directory = join(root, TEMPORARY);
      await mkdir(directory, { recursive: true });
      const id = randomUUID();
      const path = join(directory, id);
      try {
        await writeFile(path, id, { flag: "wx", mode: 0o600, flush: true });
        if ((await readFile(path, "utf8")) !== id) {
          throw new Error("The storage gives back something else");
        }
      } finally {
        await rm(path, { force: true });
      }
      const { bavail, bsize } = await statfs(root);
      return { freeBytes: bavail * bsize };
    },
  };
}

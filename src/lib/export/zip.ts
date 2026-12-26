import { promisify } from "node:util";
import { constants, crc32, deflateRaw } from "node:zlib";

const deflate = promisify(deflateRaw);

const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;
const CENTRAL = 0x02014b50;
const ZIP64_END = 0x06064b50;
const ZIP64_LOCATOR = 0x07064b50;
const END = 0x06054b50;
/** What a field without ZIP64 can hold. The value itself says that ZIP64 has the real one. */
const MAX_16 = 0xffff;
const MAX_32 = 0xffffffff;
/** Version of the format that an entry needs, without and with ZIP64. */
const PLAIN = 20;
const WITH_ZIP64 = 45;
/** The name is UTF-8. */
const UTF_8 = 0x0800;
/** Checksum and sizes follow the content in a data descriptor. */
const DESCRIBED = 0x0008;
const STORED = 0;
const DEFLATED = 8;
/** 1980-01-01, the first date there is. */
const DATE = 0x0021;
/** An empty last block: ends what the flushed blocks before it leave open. */
const DEFLATE_END = Buffer.of(3, 0);
const DIRECTORY_ENTRIES = 512;

/** The name is used as it is, so it has to be a safe path that no other entry has. */
export type ZipEntry = { name: string } & (
  | { data: Buffer }
  | {
      content: AsyncIterable<Buffer>;
      /** In bytes. Without it there is room for any size, and an entry that has more may fail. */
      size?: number;
      /** Without compression, for what is mostly compressed already. */
      stored?: boolean;
    }
);
type Written = { crc: number; packed: number; size: number };

/**
 * A ZIP archive (APPNOTE 6.3) with ZIP64 where the sizes need it. Everything is handed on as it
 * comes, only the directory of about a hundred bytes per entry is held until the end.
 */
export async function* zip(
  entries: AsyncIterable<ZipEntry>,
): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let recent: Buffer[] = [];
  let count = 0;
  let offset = 0;
  const add = (header: Buffer, length: number) => {
    // Many small buffers take several times the memory of what they hold.
    recent.push(header);
    if (recent.length === DIRECTORY_ENTRIES) {
      directory.push(Buffer.concat(recent));
      recent = [];
    }
    count += 1;
    offset += length;
  };
  for await (const entry of entries) {
    const fileName = Buffer.from(entry.name);
    if ("data" in entry) {
      const data = await deflate(entry.data);
      const written: Written = {
        crc: crc32(entry.data),
        packed: data.length,
        size: entry.data.length,
      };
      const header = localHeader(fileName, DEFLATED, false, written);
      yield header;
      yield data;
      add(
        centralHeader(fileName, DEFLATED, UTF_8, written, offset, false),
        header.length + data.length,
      );
      continue;
    }

    const { content, size: expected, stored } = entry;
    const method = stored ? STORED : DEFLATED;
    // Half of it, because compression can make something larger.
    const large = expected === undefined || expected >= MAX_32 / 2;
    const header = localHeader(fileName, method, large);
    yield header;

    let crc = 0;
    let size = 0;
    let packed = 0;
    for await (const chunk of content) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      // Each chunk by itself, which leaves nothing to clean up when the download breaks off.
      const data = stored
        ? chunk
        : await deflate(chunk, { finishFlush: constants.Z_SYNC_FLUSH });
      packed += data.length;
      yield data;
    }
    if (!stored) {
      packed += DEFLATE_END.length;
      yield DEFLATE_END;
    }
    if (!large && Math.max(size, packed) >= MAX_32) {
      throw new Error("An entry of the ZIP is larger than announced");
    }
    const written: Written = { crc, packed, size };
    const end = descriptor(written, large);
    yield end;
    add(
      centralHeader(
        fileName,
        method,
        UTF_8 | DESCRIBED,
        written,
        offset,
        large,
      ),
      header.length + packed + end.length,
    );
  }

  directory.push(Buffer.concat(recent));
  yield* directory;
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  yield endOfDirectory(count, size, offset);
}

/** Without written the sizes follow in a descriptor, large ones if there is to be room for them. */
function localHeader(
  name: Buffer,
  method: number,
  large: boolean,
  written?: Written,
): Buffer {
  const header = Buffer.alloc(30);
  header.writeUInt32LE(LOCAL, 0);
  header.writeUInt16LE(large ? WITH_ZIP64 : PLAIN, 4);
  header.writeUInt16LE(written ? UTF_8 : UTF_8 | DESCRIBED, 6);
  header.writeUInt16LE(method, 8);
  header.writeUInt16LE(DATE, 12);
  header.writeUInt32LE(written?.crc ?? 0, 14);
  header.writeUInt32LE(written?.packed ?? 0, 18);
  header.writeUInt32LE(written?.size ?? 0, 22);
  header.writeUInt16LE(name.length, 26);
  if (!large) return Buffer.concat([header, name]);
  // Tells that the sizes in the descriptor have eight bytes.
  header.writeUInt32LE(MAX_32, 18);
  header.writeUInt32LE(MAX_32, 22);
  const extra = zip64Extra([0, 0]);
  header.writeUInt16LE(extra.length, 28);
  return Buffer.concat([header, name, extra]);
}

function descriptor({ crc, packed, size }: Written, large: boolean): Buffer {
  const end = Buffer.alloc(large ? 24 : 16);
  end.writeUInt32LE(DESCRIPTOR, 0);
  end.writeUInt32LE(crc, 4);
  if (large) {
    end.writeBigUInt64LE(BigInt(packed), 8);
    end.writeBigUInt64LE(BigInt(size), 16);
  } else {
    end.writeUInt32LE(packed, 8);
    end.writeUInt32LE(size, 12);
  }
  return end;
}

function centralHeader(
  name: Buffer,
  method: number,
  flags: number,
  { crc, packed, size }: Written,
  offset: number,
  large: boolean,
): Buffer {
  // Only those that do not fit, in this order.
  const tooLarge = [size, packed, offset].filter((value) => value >= MAX_32);
  const extra = tooLarge.length > 0 ? zip64Extra(tooLarge) : Buffer.alloc(0);
  const version = large || tooLarge.length > 0 ? WITH_ZIP64 : PLAIN;
  const header = Buffer.alloc(46);
  header.writeUInt32LE(CENTRAL, 0);
  header.writeUInt16LE(version, 4);
  header.writeUInt16LE(version, 6);
  header.writeUInt16LE(flags, 8);
  header.writeUInt16LE(method, 10);
  header.writeUInt16LE(DATE, 14);
  header.writeUInt32LE(crc, 16);
  header.writeUInt32LE(Math.min(packed, MAX_32), 20);
  header.writeUInt32LE(Math.min(size, MAX_32), 24);
  header.writeUInt16LE(name.length, 28);
  header.writeUInt16LE(extra.length, 30);
  header.writeUInt32LE(Math.min(offset, MAX_32), 42);
  return Buffer.concat([header, name, extra]);
}

function zip64Extra(values: number[]): Buffer {
  const extra = Buffer.alloc(4 + 8 * values.length);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(8 * values.length, 2);
  values.forEach((value, i) =>
    extra.writeBigUInt64LE(BigInt(value), 4 + 8 * i),
  );
  return extra;
}

function endOfDirectory(count: number, size: number, offset: number): Buffer {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(END, 0);
  end.writeUInt16LE(Math.min(count, MAX_16), 8);
  end.writeUInt16LE(Math.min(count, MAX_16), 10);
  end.writeUInt32LE(Math.min(size, MAX_32), 12);
  end.writeUInt32LE(Math.min(offset, MAX_32), 16);
  if (count < MAX_16 && size < MAX_32 && offset < MAX_32) return end;

  const large = Buffer.alloc(56);
  large.writeUInt32LE(ZIP64_END, 0);
  // Of what follows this field.
  large.writeBigUInt64LE(44n, 4);
  large.writeUInt16LE(WITH_ZIP64, 12);
  large.writeUInt16LE(WITH_ZIP64, 14);
  large.writeBigUInt64LE(BigInt(count), 24);
  large.writeBigUInt64LE(BigInt(count), 32);
  large.writeBigUInt64LE(BigInt(size), 40);
  large.writeBigUInt64LE(BigInt(offset), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(ZIP64_LOCATOR, 0);
  locator.writeBigUInt64LE(BigInt(offset + size), 8);
  locator.writeUInt32LE(1, 16);
  return Buffer.concat([large, locator, end]);
}

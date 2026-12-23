import { crc32, deflateRawSync } from "node:zlib";

/**
 * A ZIP archive (APPNOTE 6.3), made entry by entry so that only one is held at a time.
 * shortcut: without ZIP64, so at most 65,535 entries and 4 GiB; add it when a project gets there.
 */
export async function* zip(
  entries: AsyncIterable<{ name: string; data: Buffer }>,
): AsyncGenerator<Buffer> {
  const directory: Buffer[] = [];
  let offset = 0;
  for await (const { name, data } of entries) {
    const fileName = Buffer.from(name);
    const packed = deflateRawSync(data);
    // Shared by both headers: version 2.0, UTF-8 name, deflate, 1980-01-01, CRC and sizes.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt32LE(0x00210000, 6);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(fileName.length, 22);

    const local = Buffer.alloc(4);
    local.writeUInt32LE(0x04034b50);
    const header = Buffer.concat([local, common, fileName]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    central.writeUInt16LE(20, 4);
    common.copy(central, 6);
    central.writeUInt32LE(offset, 42);
    directory.push(central, fileName);
    offset += header.length + packed.length;
    yield header;
    yield packed;
  }
  const count = directory.length / 2;
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  if (count > 0xffff || offset + size > 0xffffffff) {
    throw new Error("Too large for a ZIP without ZIP64");
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  yield Buffer.concat([...directory, end]);
}

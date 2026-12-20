'use strict';

// Minimal ZIP archive writer built on Node's built-in zlib - no third-party
// dependency needed. Supports exactly what we need: a handful of small
// in-memory text files, DEFLATE-compressed, with a standard local file
// header + central directory so every OS/browser/zip tool can open it.

const zlib = require('zlib');

// Standard ZIP CRC-32 (polynomial 0xEDB88320), computed with a lazily-built
// lookup table.
let CRC_TABLE = null;
function buildCrcTable() {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
        }
        table[n] = c >>> 0;
    }
    return table;
}
function crc32(buffer) {
    if (!CRC_TABLE) CRC_TABLE = buildCrcTable();
    let crc = 0xFFFFFFFF;
    for (let i = 0; i < buffer.length; i++) {
        crc = CRC_TABLE[(crc ^ buffer[i]) & 0xFF] ^ (crc >>> 8);
    }
    return (crc ^ 0xFFFFFFFF) >>> 0;
}

// DOS date/time fields ZIP stores timestamps in (local time, 2-second
// resolution). Not important for our use case beyond "valid and sane".
function toDosDateTime(date = new Date()) {
    const dosTime =
        ((date.getHours() & 0x1F) << 11) |
        ((date.getMinutes() & 0x3F) << 5) |
        ((date.getSeconds() >> 1) & 0x1F);
    const dosDate =
        (((date.getFullYear() - 1980) & 0x7F) << 9) |
        (((date.getMonth() + 1) & 0x0F) << 5) |
        (date.getDate() & 0x1F);
    return { dosTime, dosDate };
}

/**
 * Build a ZIP archive in memory from a list of {name, data} entries.
 * @param {{name: string, data: Buffer}[]} files
 * @returns {Buffer}
 */
function createZip(files) {
    const { dosTime, dosDate } = toDosDateTime(new Date());
    const localParts = [];
    const centralParts = [];
    let offset = 0;

    for (const file of files) {
        const nameBuf = Buffer.from(file.name, 'utf8');
        const data = file.data;
        const compressed = zlib.deflateRawSync(data, { level: 9 });
        const crc = crc32(data);

        // Local file header
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);   // local file header signature
        local.writeUInt16LE(20, 4);           // version needed to extract
        local.writeUInt16LE(0, 6);            // general purpose flag
        local.writeUInt16LE(8, 8);            // compression method: DEFLATE
        local.writeUInt16LE(dosTime, 10);
        local.writeUInt16LE(dosDate, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(compressed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBuf.length, 26);
        local.writeUInt16LE(0, 28);           // extra field length

        localParts.push(local, nameBuf, compressed);

        // Central directory header
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); // central dir header signature
        central.writeUInt16LE(20, 4);         // version made by
        central.writeUInt16LE(20, 6);         // version needed to extract
        central.writeUInt16LE(0, 8);          // general purpose flag
        central.writeUInt16LE(8, 10);         // compression method
        central.writeUInt16LE(dosTime, 12);
        central.writeUInt16LE(dosDate, 14);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(compressed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBuf.length, 28);
        central.writeUInt16LE(0, 30);         // extra field length
        central.writeUInt16LE(0, 32);         // file comment length
        central.writeUInt16LE(0, 34);         // disk number start
        central.writeUInt16LE(0, 36);         // internal file attributes
        central.writeUInt32LE(0, 38);         // external file attributes
        central.writeUInt32LE(offset, 42);    // relative offset of local header

        centralParts.push(central, nameBuf);

        offset += local.length + nameBuf.length + compressed.length;
    }

    const centralDirStart = offset;
    const centralDirBuf = Buffer.concat(centralParts);

    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);          // end of central dir signature
    end.writeUInt16LE(0, 4);                   // disk number
    end.writeUInt16LE(0, 6);                   // disk with central dir
    end.writeUInt16LE(files.length, 8);        // entries on this disk
    end.writeUInt16LE(files.length, 10);       // total entries
    end.writeUInt32LE(centralDirBuf.length, 12); // central dir size
    end.writeUInt32LE(centralDirStart, 16);      // central dir offset
    end.writeUInt16LE(0, 20);                    // comment length

    return Buffer.concat([...localParts, centralDirBuf, end]);
}

module.exports = { createZip };

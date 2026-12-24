import fs from 'fs';
import zlib from 'zlib';

/**
 * Reads PNG binary text chunks (tEXt, iTXt, zTXt) without modifying the file.
 */
export function readPngTextChunks(filePath: string): Record<string, string> {
  const chunks: Record<string, string> = {};
  try {
    const buffer = fs.readFileSync(filePath);
    if (buffer.length < 8 || buffer.readUInt32BE(0) !== 0x89504e47) {
      return chunks;
    }

    let offset = 8;
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset);
      const type = buffer.toString('ascii', offset + 4, offset + 8);
      const dataStart = offset + 8;
      const dataEnd = dataStart + length;
      if (dataEnd > buffer.length) break;

      const data = buffer.subarray(dataStart, dataEnd);
      if (type === 'tEXt') {
        const nul = data.indexOf(0);
        if (nul !== -1) {
          const key = data.toString('latin1', 0, nul);
          const val = data.toString('utf8', nul + 1);
          chunks[key] = val;
        }
      } else if (type === 'zTXt') {
        const nul = data.indexOf(0);
        if (nul !== -1 && nul + 2 <= data.length) {
          const key = data.toString('latin1', 0, nul);
          const compressed = data.subarray(nul + 2);
          try {
            chunks[key] = zlib.inflateSync(compressed).toString('utf8');
          } catch {
            // ignore malformed compressed chunk
          }
        }
      } else if (type === 'iTXt') {
        const nul = data.indexOf(0);
        if (nul !== -1 && nul + 3 <= data.length) {
          const key = data.toString('latin1', 0, nul);
          const compressionFlag = data[nul + 1];
          let pos = nul + 3;
          // Skip language tag and translated keyword (null-terminated)
          const langEnd = data.indexOf(0, pos);
          if (langEnd !== -1) {
            const transEnd = data.indexOf(0, langEnd + 1);
            if (transEnd !== -1) {
              pos = transEnd + 1;
              const payload = data.subarray(pos);
              try {
                chunks[key] =
                  compressionFlag === 1
                    ? zlib.inflateSync(payload).toString('utf8')
                    : payload.toString('utf8');
              } catch {
                // ignore malformed payload
              }
            }
          }
        }
      } else if (type === 'IEND') {
        break;
      }
      offset = dataEnd + 4; // skip 4-byte CRC
    }
  } catch {
    // non-PNG or unreadable
  }
  return chunks;
}

import { crc32, deflateSync } from "node:zlib";
import { MedusaError } from "@medusajs/framework/utils";

/**
 * Synthetic product images for the upload tests (CMPE 48A task I1). Every
 * image is generated or embedded here. No image comes from a merchant.
 */

/** A 16 x 16 baseline JPEG with no metadata segments, 691 bytes. */
export const JPEG_IMAGE = Buffer.from(
  [
    "/9j/4AAQSkZJRgABAQAASABIAAD/wAARCAAQABADASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEA",
    "AAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1Fh",
    "ByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVW",
    "V1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5",
    "usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEB",
    "AQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdh",
    "cRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RV",
    "VldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3",
    "uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9sAQwACAgICAgIDAgID",
    "BAMDAwQFBAQEBAUHBQUFBQUHCAcHBwcHBwgICAgICAgICgoKCgoKCwsLCwsNDQ0NDQ0NDQ0N",
    "/9sAQwECAgIDAwMGAwMGDQkHCQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0NDQ0N",
    "DQ0NDQ0NDQ0NDQ0NDQ0N/90ABAAB/9oADAMBAAIRAxEAPwD4A8KfCr7n7n07V9M+E/hT9z9z",
    "6dq+k/Cfwq+5+59O1fTXhT4U/c/c+navQ4x8YPi98X0bfHr+F+87dT//2Q==",
  ].join(""),
  "base64"
);

/** A 1 x 1 GIF. Its type is not supported. */
export const GIF_IMAGE = Buffer.from(
  "R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  "base64"
);

const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
/** Length, type and CRC of one PNG chunk. */
const PNG_CHUNK_OVERHEAD = 12;

const pngChunk = (type: string, data: Buffer) => {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
};

/**
 * A `width` x `height` RGB PNG with a colour gradient. With `size`, a
 * private ancillary chunk (`pdNg`) pads the file to exactly `size` bytes, so
 * the file stays a valid PNG.
 */
export const pngImage = ({
  width = 16,
  height = 16,
  size,
}: { width?: number; height?: number; size?: number } = {}): Buffer => {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // RGB
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      rows[offset] = (x * 255) / Math.max(1, width - 1);
      rows[offset + 1] = (y * 255) / Math.max(1, height - 1);
      rows[offset + 2] = 128;
    }
  }
  const head = Buffer.concat([
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(rows)),
  ]);
  const end = pngChunk("IEND", Buffer.alloc(0));
  if (size === undefined) {
    return Buffer.concat([head, end]);
  }
  const padding = size - head.length - end.length - PNG_CHUNK_OVERHEAD;
  if (padding < 0) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `A PNG of ${width} x ${height} needs more than ${size} bytes`
    );
  }
  return Buffer.concat([
    head,
    pngChunk("pdNg", Buffer.alloc(padding, 0x2a)),
    end,
  ]);
};

/** The longest data of one JPEG comment segment. */
const JPEG_COMMENT_MAX = 65_533;

/**
 * `JPEG_IMAGE` padded to exactly `size` bytes with comment segments after
 * the start-of-image marker, so the file stays a valid JPEG.
 */
export const jpegImage = (size?: number): Buffer => {
  if (size === undefined) {
    return JPEG_IMAGE;
  }
  const padding = size - JPEG_IMAGE.length;
  if (padding !== 0 && padding < 4) {
    throw new MedusaError(
      MedusaError.Types.INVALID_DATA,
      `A JPEG of ${size} bytes needs no padding or at least 4 bytes of it`
    );
  }
  // Each segment adds a 2-byte marker and a 2-byte length to its data.
  const count = Math.ceil(padding / (JPEG_COMMENT_MAX + 4));
  const data = padding - 4 * count;
  const segments: Buffer[] = [];
  for (let index = 0; index < count; index++) {
    const length = Math.floor(data / count) + (index < data % count ? 1 : 0);
    const segment = Buffer.alloc(4 + length, 0x2a);
    segment[0] = 0xff;
    segment[1] = 0xfe;
    segment.writeUInt16BE(length + 2, 2);
    segments.push(segment);
  }
  return Buffer.concat([
    JPEG_IMAGE.subarray(0, 2),
    ...segments,
    JPEG_IMAGE.subarray(2),
  ]);
};

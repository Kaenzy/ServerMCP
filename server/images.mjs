import { readFile, stat } from "node:fs/promises";

const MAX = 10 * 1024 * 1024;

function mime(b) {
    if (b.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return "image/png";
    if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
    if (/^GIF8[79]a/.test(b.toString("latin1", 0, 6))) return "image/gif";
    if (b.toString("latin1", 0, 4) === "RIFF" && b.toString("latin1", 8, 12) === "WEBP") return "image/webp";
    throw new Error("Not a PNG, JPEG, GIF or WebP image.");
}

/** Reads a local image into the data URI format Discord expects. */
export async function image(path, max = MAX) {
    if ((await stat(path)).size > max) throw new Error(`${path} is larger than ${Math.round(max / 1024)} KB.`);
    const data = await readFile(path);
    return `data:${mime(data)};base64,${data.toString("base64")}`;
}

import { createHash } from "node:crypto";
import { formatLfsPointer } from "../dist/lfs.js";

const packetLimit = 65520;

async function* packets(input) {
  let pending = Buffer.alloc(0);
  for await (const bytes of input) {
    pending = pending.length ? Buffer.concat([pending, bytes]) : bytes;
    while (pending.length >= 4) {
      const header = pending.toString("latin1", 0, 4);
      if (!/^[0-9a-f]{4}$/.test(header)) throw new Error("Invalid Git LFS retirement filter packet header.");
      const length = Number.parseInt(header, 16);
      if (length === 0) {
        pending = pending.subarray(4);
        yield null;
        continue;
      }
      if (length < 4 || length > packetLimit) throw new Error("Invalid Git LFS retirement filter packet length.");
      if (pending.length < length) break;
      const payload = pending.subarray(4, length);
      pending = pending.subarray(length);
      yield payload;
    }
  }
  if (pending.length) throw new Error("Truncated Git LFS retirement filter packet.");
}

const input = packets(process.stdin);

async function section(allowEnd = false) {
  const fields = [];
  for (;;) {
    const packet = await input.next();
    if (packet.done) {
      if (allowEnd && !fields.length) return;
      throw new Error("Truncated Git LFS retirement filter request.");
    }
    if (packet.value === null) return fields;
    if (fields.length >= 16) throw new Error("Git LFS retirement filter request has too many headers.");
    fields.push(packet.value);
  }
}

function send(...values) {
  const framed = values.flatMap(value => {
    if (value === null) return [Buffer.from("0000")];
    const bytes = Buffer.from(value);
    return [Buffer.from((bytes.length + 4).toString(16).padStart(4, "0")), bytes];
  });
  return new Promise((resolve, reject) => process.stdout.write(Buffer.concat(framed), error => error ? reject(error) : resolve()));
}

const greeting = await section();
if (greeting.length !== 2 || !greeting[0].equals(Buffer.from("git-filter-client\n")) ||
    !greeting[1].equals(Buffer.from("version=2\n"))) throw new Error("Unsupported Git LFS retirement filter protocol.");
await send("git-filter-server\n", "version=2\n", null);
const capabilities = await section();
if (!capabilities.some(value => value.equals(Buffer.from("capability=clean\n")))) {
  throw new Error("Git LFS retirement filter requires clean support.");
}
await send("capability=clean\n", null);

for (;;) {
  const headers = await section(true);
  if (!headers) break;
  // The payload is Git's only input to the conversion. Request paths are never used.
  if (!headers[0]?.equals(Buffer.from("command=clean\n"))) throw new Error("Unsupported Git LFS retirement filter operation.");
  const digest = createHash("sha256");
  let size = 0;
  for (;;) {
    const packet = await input.next();
    if (packet.done) throw new Error("Truncated Git LFS retirement filter input.");
    if (packet.value === null) break;
    size += packet.value.length;
    if (!Number.isSafeInteger(size)) throw new Error("Git LFS retirement input size exceeds the supported range.");
    digest.update(packet.value);
  }
  const pointer = formatLfsPointer({ oid: digest.digest("hex"), size });
  await send("status=success\n", null, ...(pointer.length ? [pointer] : []), null, null);
}

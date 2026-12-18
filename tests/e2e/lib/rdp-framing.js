// Firefox Remote Debugging Protocol (RDP) framing.
// Every JSON packet on the wire is "<byteLength>:<JSON text>", where byteLength counts
// UTF-8 bytes. Pure helpers, unit-tested in tests/unit/e2e-harness.test.js.

/**
 * Serialize one packet for the wire.
 * @param {object} packet
 * @returns {string}
 */
export function encodePacket(packet) {
  const json = JSON.stringify(packet);
  return `${Buffer.byteLength(json, 'utf8')}:${json}`;
}

/**
 * Create an incremental parser. Feed it socket chunks; it calls onPacket once per
 * complete packet, in order, and keeps any partial packet for the next chunk.
 * Bulk packets ("bulk <actor> <type> <length>:") are not used by this harness and
 * are rejected as framing errors.
 * @param {(packet: object) => void} onPacket
 * @returns {(chunk: Buffer|Uint8Array|string) => void}
 */
export function createFrameParser(onPacket) {
  let pending = Buffer.alloc(0);
  return function push(chunk) {
    const data = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk);
    pending = pending.length ? Buffer.concat([pending, data]) : data;
    for (;;) {
      const colon = pending.indexOf(0x3a);
      if (colon < 0) {
        if (pending.length > 32) {
          throw new Error(`RDP framing error: no length header in "${preview(pending)}"`);
        }
        return;
      }
      const header = pending.subarray(0, colon).toString('ascii');
      if (!/^\d+$/.test(header)) {
        throw new Error(`RDP framing error: bad length header "${header.slice(0, 32)}"`);
      }
      const end = colon + 1 + Number(header);
      if (pending.length < end) return;
      const json = pending.subarray(colon + 1, end).toString('utf8');
      pending = pending.subarray(end);
      onPacket(JSON.parse(json));
    }
  };
}

function preview(buffer) {
  return buffer
    .subarray(0, 32)
    .toString('utf8')
    .replace(/[^\x20-\x7e]/g, '?');
}

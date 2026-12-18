// Minimal Firefox Remote Debugging Protocol client over TCP (Node built-ins only).
// Works with desktop Firefox (-start-debugger-server <port>) and with Firefox for Android
// through `adb forward tcp:<port> localabstract:<package>/firefox-debugger-socket`.
import net from 'node:net';
import { createFrameParser, encodePacket } from './rdp-framing.js';

// Unsolicited packets: events, never replies to a request.
const EVENT_TYPES = new Set([
  'evaluationResult',
  'resources-available-array',
  'resources-updated-array',
  'resources-destroyed-array',
  'target-available-form',
  'target-destroyed-form',
  'tabNavigated',
  'tabListChanged',
  'addonListChanged',
  'frameUpdate',
  'descriptor-destroyed',
  'workerListChanged',
  'processListChanged',
  'serviceWorkerRegistrationListChanged',
  'networkEvent',
  'networkEventUpdate',
]);

export class RdpError extends Error {
  constructor(packet) {
    super(`${packet.error}: ${packet.message || ''}`.trim());
    this.name = 'RdpError';
    this.code = packet.error;
  }
}

export class RdpClient {
  constructor({ host = '127.0.0.1', port }) {
    this.host = host;
    this.port = port;
    this.socket = null;
    this.greeting = null;
    this.closed = false;
    // Replies come back in request order per actor, so pending requests are a FIFO per actor.
    this.pending = new Map();
    this.listeners = new Set();
  }

  connect({ timeoutMs = 10000 } = {}) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`RDP connect timeout (${this.host}:${this.port})`));
        this.close();
      }, timeoutMs);
      const parse = createFrameParser((packet) => this.dispatch(packet));
      this.onGreeting = (packet) => {
        clearTimeout(timer);
        resolve(packet);
      };
      this.socket = net.connect(this.port, this.host);
      this.socket.on('data', (chunk) => {
        try {
          parse(chunk);
        } catch (error) {
          this.failAll(error);
          this.close();
        }
      });
      this.socket.on('error', (error) => {
        clearTimeout(timer);
        reject(error);
        this.failAll(error);
      });
      this.socket.on('close', () => {
        this.closed = true;
        this.failAll(new Error('RDP connection closed'));
      });
    });
  }

  close() {
    this.closed = true;
    if (this.socket) this.socket.destroy();
  }

  failAll(error) {
    for (const queue of this.pending.values()) {
      for (const entry of queue) {
        if (!entry.settled) {
          entry.settled = true;
          clearTimeout(entry.timer);
          entry.reject(error);
        }
      }
    }
    this.pending.clear();
  }

  dispatch(packet) {
    if (!this.greeting && packet.from === 'root' && packet.applicationType) {
      this.greeting = packet;
      if (this.onGreeting) this.onGreeting(packet);
      return;
    }
    if (packet.type && EVENT_TYPES.has(packet.type)) {
      this.emit(packet);
      return;
    }
    const queue = this.pending.get(packet.from);
    if (!queue || queue.length === 0) {
      this.emit(packet);
      return;
    }
    const entry = queue.shift();
    if (entry.settled) return; // reply to a request that already timed out
    entry.settled = true;
    clearTimeout(entry.timer);
    if (packet.error) entry.reject(new RdpError(packet));
    else entry.resolve(packet);
  }

  emit(packet) {
    for (const listener of this.listeners) {
      try {
        listener(packet);
      } catch {
        /* a listener bug must not break the protocol loop */
      }
    }
  }

  onEvent(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  request(to, type, extra = {}, { timeoutMs = 30000 } = {}) {
    if (this.closed || !this.socket) return Promise.reject(new Error('RDP connection closed'));
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, settled: false, timer: null };
      entry.timer = setTimeout(() => {
        // Keep the entry queued so a late reply is consumed by it instead of being
        // handed to the next request for the same actor.
        entry.settled = true;
        reject(new Error(`RDP request timeout: ${type} -> ${to}`));
      }, timeoutMs);
      if (!this.pending.has(to)) this.pending.set(to, []);
      this.pending.get(to).push(entry);
      this.socket.write(encodePacket({ to, type, ...extra }));
    });
  }

  async readLongString(grip) {
    if (!grip || typeof grip !== 'object' || grip.type !== 'longString') return grip;
    const reply = await this.request(grip.actor, 'substring', { start: 0, end: grip.length });
    return reply.substring;
  }

  /**
   * Evaluate JavaScript through a console actor and return the result value.
   * Snippets used by the harness return JSON strings, so the value is a string.
   */
  async evaluate(consoleActor, text, { timeoutMs = 30000 } = {}) {
    // The evaluationResult event can arrive in the same chunk as the reply, before the
    // code after `await request()` runs, so collect results from the moment of sending.
    const early = [];
    const offEarly = this.onEvent((packet) => {
      if (packet.type === 'evaluationResult') early.push(packet);
    });
    let reply;
    try {
      reply = await this.request(
        consoleActor,
        'evaluateJSAsync',
        { text, mapped: { await: true } },
        { timeoutMs }
      );
    } finally {
      offEarly();
    }
    const finish = async (packet) => {
      if (packet.exceptionMessage || packet.exception) {
        const message =
          typeof packet.exceptionMessage === 'string'
            ? packet.exceptionMessage
            : JSON.stringify(packet.exceptionMessage || packet.exception);
        throw new Error(`Page exception: ${message}`);
      }
      return this.readLongString(packet.result);
    };
    const hit = early.find((packet) => packet.resultID === reply.resultID);
    if (hit) return finish(hit);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error('RDP evaluate timeout'));
      }, timeoutMs);
      const off = this.onEvent((packet) => {
        if (packet.type !== 'evaluationResult' || packet.resultID !== reply.resultID) return;
        clearTimeout(timer);
        off();
        finish(packet).then(resolve, reject);
      });
    });
  }
}

/**
 * Open a connection, run `fn`, and always close the connection.
 * @template T
 * @param {number} port
 * @param {(client: RdpClient) => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withRdp(port, fn) {
  const client = new RdpClient({ port });
  try {
    await client.connect();
    return await fn(client);
  } finally {
    client.close();
  }
}

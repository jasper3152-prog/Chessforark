// Minimal RFC 6455 WebSocket server (text messages), zero dependencies.
// Supports: handshake, masked client frames, fragmentation, ping/pong, close.
// Deliberately small: the game protocol is JSON text frames only.
import { createHash } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Socket } from 'node:net';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_PAYLOAD = 256 * 1024;
/** Slow-consumer cap: drop the connection instead of buffering unboundedly. */
export const MAX_BUFFERED_BYTES = 1024 * 1024;

export class WsConnection {
  socket: Socket;
  alive = true;
  /** Last pong (or any inbound frame) time; server heartbeat kicks stale peers. */
  lastSeenAt = Date.now();
  onPong: (() => void) | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private fragments: Buffer[] = [];
  private fragmentOpcode = 0;
  onMessage: ((text: string) => void) | null = null;
  onClose: (() => void) | null = null;

  constructor(socket: Socket) {
    this.socket = socket;
    socket.on('data', (chunk: Buffer) => this.feed(chunk));
    socket.on('close', () => this.emitClose());
    socket.on('error', () => this.emitClose());
  }

  private emitClose(): void {
    if (!this.alive) return;
    this.alive = false;
    if (this.onClose) this.onClose();
  }

  /** Returns false when the peer is gone or too slow (backpressure cap). */
  send(text: string): boolean {
    if (!this.alive) return false;
    if ((this.socket.writableLength || 0) > MAX_BUFFERED_BYTES) {
      this.close(); // slow consumer: never let one socket grow server memory
      return false;
    }
    this.socket.write(encodeFrame(0x1, Buffer.from(text, 'utf8')));
    return true;
  }

  ping(): void {
    if (!this.alive) return;
    try { this.socket.write(encodeFrame(0x9, Buffer.alloc(0))); } catch { this.close(); }
  }

  close(): void {
    if (!this.alive) return;
    try { this.socket.write(encodeFrame(0x8, Buffer.alloc(0))); } catch { /* already gone */ }
    this.socket.end();
    this.emitClose();
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const frame = this.tryParseFrame();
      if (!frame) return;
      const { fin, opcode, payload } = frame;
      this.lastSeenAt = Date.now();
      if (opcode === 0x8) { this.close(); return; }
      if (opcode === 0x9) { // ping -> pong with same payload
        if (this.alive) this.socket.write(encodeFrame(0xa, payload));
        continue;
      }
      if (opcode === 0xa) { // pong: heartbeat answer
        this.lastSeenAt = Date.now();
        if (this.onPong) this.onPong();
        continue;
      }
      if (opcode === 0x1 || opcode === 0x2) {
        if (fin) { this.deliver(payload); }
        else { this.fragments = [payload]; this.fragmentOpcode = opcode; }
        continue;
      }
      if (opcode === 0x0) { // continuation
        this.fragments.push(payload);
        const total = this.fragments.reduce((n, b) => n + b.length, 0);
        if (total > MAX_PAYLOAD) { this.close(); return; }
        if (fin) {
          const whole = Buffer.concat(this.fragments);
          this.fragments = [];
          this.deliver(whole);
        }
        continue;
      }
      this.close(); // unknown opcode
      return;
    }
  }

  private deliver(payload: Buffer): void {
    if (this.onMessage) this.onMessage(payload.toString('utf8'));
  }

  private tryParseFrame(): { fin: boolean; opcode: number; payload: Buffer } | null {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let length = buf[1] & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < offset + 2) return null;
      length = buf.readUInt16BE(offset); offset += 2;
    } else if (length === 127) {
      if (buf.length < offset + 8) return null;
      const big = buf.readBigUInt64BE(offset); offset += 8;
      if (big > BigInt(MAX_PAYLOAD)) { this.close(); return null; }
      length = Number(big);
    }
    if (length > MAX_PAYLOAD) { this.close(); return null; }
    let mask: Buffer | null = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      mask = buf.subarray(offset, offset + 4); offset += 4;
    }
    if (buf.length < offset + length) return null;
    const payload = Buffer.from(buf.subarray(offset, offset + length));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    this.buffer = buf.subarray(offset + length);
    return { fin, opcode, payload };
  }
}

function encodeFrame(opcode: number, payload: Buffer): Buffer {
  const length = payload.length;
  let header: Buffer;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  header[0] = 0x80 | opcode;
  return Buffer.concat([header, payload]);
}

/** Perform the upgrade handshake. Returns the connection, or null if rejected. */
export function acceptWebSocket(req: IncomingMessage, socket: Socket): WsConnection | null {
  const key = req.headers['sec-websocket-key'];
  if (!key || typeof key !== 'string') {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return null;
  }
  const accept = createHash('sha1').update(key + GUID).digest('base64');
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
    'Upgrade: websocket\r\n' +
    'Connection: Upgrade\r\n' +
    'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
  );
  socket.setNoDelay(true);
  return new WsConnection(socket);
}

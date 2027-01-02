// Zero-dependency RFC 6455 WebSocket client built on Node built-ins (http/https/crypto).
// Supports custom HTTP Upgrade headers (Authorization: Bearer ...) without external packages,
// client masking, fragmented frames, automatic Ping->Pong, graceful Close, and backpressure cap.
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import https from 'node:https';

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

export const WS_CONNECTING = 0;
export const WS_OPEN = 1;
export const WS_CLOSING = 2;
export const WS_CLOSED = 3;

export const DEFAULT_MAX_QUEUED_BYTES = 160_000; // ~5s of 16kHz Int16 mono PCM

function encodeClientFrame(opcode, payloadBuf) {
  const payload = Buffer.isBuffer(payloadBuf) ? payloadBuf : Buffer.from(payloadBuf);
  const len = payload.length;
  let headerLen = 2;
  if (len >= 126 && len < 65536) headerLen = 4;
  else if (len >= 65536) headerLen = 10;

  const maskKey = randomBytes(4);
  const frame = Buffer.allocUnsafe(headerLen + 4 + len);
  frame[0] = 0x80 | (opcode & 0x0f); // FIN=1

  let offset = 2;
  if (len < 126) {
    frame[1] = 0x80 | len; // MASK=1
  } else if (len < 65536) {
    frame[1] = 0x80 | 126;
    frame.writeUInt16BE(len, 2);
    offset = 4;
  } else {
    frame[1] = 0x80 | 127;
    frame.writeBigUInt64BE(BigInt(len), 2);
    offset = 10;
  }

  maskKey.copy(frame, offset);
  offset += 4;
  for (let i = 0; i < len; i += 1) {
    frame[offset + i] = payload[i] ^ maskKey[i & 3];
  }
  return frame;
}

function buildClosePayload(code, reason = '') {
  const reasonBuf = Buffer.from(String(reason).slice(0, 120), 'utf8');
  const buf = Buffer.allocUnsafe(2 + reasonBuf.length);
  buf.writeUInt16BE(code || 1000, 0);
  reasonBuf.copy(buf, 2);
  return buf;
}

export class MinimalWebSocket extends EventEmitter {
  constructor(urlStr, options = {}) {
    super();
    this.readyState = WS_CONNECTING;
    this.maxQueuedBytes = options.maxQueuedBytes ?? DEFAULT_MAX_QUEUED_BYTES;
    this._socket = null;
    this._req = null;
    this._buffer = Buffer.alloc(0);
    this._fragOpcode = null;
    this._fragChunks = [];
    this._closeSent = false;
    this._closedEmitted = false;
    this._closeCode = 1006;
    this._closeReason = '';
    this._connectTimer = null;

    this._connect(urlStr, options);
  }

  _connect(urlStr, options) {
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      queueMicrotask(() => this._failAndClose(new Error('无效的 WebSocket 地址')));
      return;
    }

    const isTls = parsed.protocol === 'wss:';
    if (!isTls && parsed.protocol !== 'ws:') {
      queueMicrotask(() => this._failAndClose(new Error('WebSocket 地址仅支持 ws 或 wss 协议')));
      return;
    }

    const key = randomBytes(16).toString('base64');
    const expectedAccept = createHash('sha1')
      .update(key + WS_MAGIC)
      .digest('base64');

    const headers = {
      ...(options.headers || {}),
      Connection: 'Upgrade',
      Upgrade: 'websocket',
      'Sec-WebSocket-Version': '13',
      'Sec-WebSocket-Key': key,
    };

    const transport = isTls ? https : http;
    const req = transport.request({
      protocol: isTls ? 'https:' : 'http:',
      hostname: parsed.hostname,
      port: parsed.port || (isTls ? 443 : 80),
      path: `${parsed.pathname}${parsed.search}`,
      method: 'GET',
      headers,
      timeout: options.timeoutMs ?? 15_000,
    });
    this._req = req;

    const timeoutMs = options.timeoutMs ?? 15_000;
    this._connectTimer = setTimeout(() => {
      if (this.readyState === WS_CONNECTING) {
        this._failAndClose(new Error('WebSocket 连接超时'));
      }
    }, timeoutMs);
    this._connectTimer.unref?.();

    req.on('upgrade', (res, socket, head) => {
      this._clearConnectTimer();
      const accept = String(res.headers['sec-websocket-accept'] || '');
      if (accept !== expectedAccept) {
        socket.destroy();
        this._failAndClose(new Error('WebSocket 握手校验失败'));
        return;
      }
      if (this.readyState !== WS_CONNECTING) {
        socket.destroy();
        return;
      }
      this._socket = socket;
      socket.setNoDelay?.(true);
      this.readyState = WS_OPEN;

      socket.on('data', (chunk) => this._onData(chunk));
      socket.on('error', (err) => {
        if (!this._closedEmitted) this.emit('error', err);
      });
      socket.on('close', () => {
        this._emitClose(this._closeCode, this._closeReason);
      });

      this.emit('open');
      if (head && head.length > 0) {
        this._onData(head);
      }
    });

    req.on('response', (res) => {
      this._clearConnectTimer();
      res.resume();
      const status = res.statusCode || 0;
      const err = new Error(`WebSocket 握手被拒绝（HTTP ${status}）`);
      err.statusCode = status;
      this._failAndClose(err);
    });

    req.on('error', (err) => {
      this._clearConnectTimer();
      this._failAndClose(err);
    });

    req.on('timeout', () => {
      this._clearConnectTimer();
      this._failAndClose(new Error('WebSocket 连接超时'));
    });

    req.end();
  }

  _clearConnectTimer() {
    if (this._connectTimer) {
      clearTimeout(this._connectTimer);
      this._connectTimer = null;
    }
  }

  _failAndClose(err) {
    if (this._closedEmitted) return;
    if (this._req) {
      try {
        this._req.destroy();
      } catch {
        // ignore
      }
      this._req = null;
    }
    if (this._socket) {
      try {
        this._socket.destroy();
      } catch {
        // ignore
      }
    }
    this.readyState = WS_CLOSED;
    this.emit('error', err);
    this._emitClose(this._closeCode, err?.message || '');
  }

  _emitClose(code, reason) {
    if (this._closedEmitted) return;
    this._closedEmitted = true;
    this._clearConnectTimer();
    this.readyState = WS_CLOSED;
    this._socket = null;
    this._req = null;
    this.emit('close', code, reason);
  }

  _onData(chunk) {
    if (!chunk || chunk.length === 0) return;
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);

    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let headerLen = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        headerLen = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(16 * 1024 * 1024)) {
          this.close(1009, 'Frame too large');
          return;
        }
        payloadLen = Number(bigLen);
        headerLen = 10;
      }

      const maskOffset = headerLen;
      if (masked) headerLen += 4;
      if (this._buffer.length < headerLen + payloadLen) return;

      let payload = this._buffer.subarray(headerLen, headerLen + payloadLen);
      if (masked) {
        const mask = this._buffer.subarray(maskOffset, maskOffset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      } else {
        payload = Buffer.from(payload);
      }
      this._buffer = this._buffer.subarray(headerLen + payloadLen);

      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    // Control frames may interleave fragmented data frames.
    if (opcode === OP_PING) {
      if (this.readyState === WS_OPEN && this._socket) {
        try {
          this._socket.write(encodeClientFrame(OP_PONG, payload));
        } catch {
          // ignore
        }
      }
      return;
    }
    if (opcode === OP_PONG) return;
    if (opcode === OP_CLOSE) {
      let code = 1000;
      let reason = '';
      if (payload.length >= 2) {
        code = payload.readUInt16BE(0);
        if (payload.length > 2) reason = payload.subarray(2).toString('utf8');
      }
      this._closeCode = code;
      this._closeReason = reason;
      if (!this._closeSent && this._socket && !this._socket.destroyed) {
        this._closeSent = true;
        try {
          this._socket.write(encodeClientFrame(OP_CLOSE, buildClosePayload(code, '')));
          this._socket.end();
        } catch {
          this._socket.destroy();
        }
      }
      return;
    }

    if (opcode === OP_CONT) {
      if (this._fragOpcode === null) return;
      this._fragChunks.push(payload);
      if (fin) {
        const full = Buffer.concat(this._fragChunks);
        const orig = this._fragOpcode;
        this._fragOpcode = null;
        this._fragChunks = [];
        this._emitMessage(orig, full);
      }
      return;
    }

    if (opcode === OP_TEXT || opcode === OP_BINARY) {
      if (fin) {
        this._emitMessage(opcode, payload);
      } else {
        this._fragOpcode = opcode;
        this._fragChunks = [payload];
      }
    }
  }

  _emitMessage(opcode, payload) {
    if (opcode === OP_TEXT) {
      this.emit('message', payload.toString('utf8'), false);
    } else {
      this.emit('message', payload, true);
    }
  }

  get writableLength() {
    return this._socket ? this._socket.writableLength : 0;
  }

  sendText(text) {
    if (this.readyState !== WS_OPEN || !this._socket || this._socket.destroyed) return false;
    try {
      this._socket.write(encodeClientFrame(OP_TEXT, Buffer.from(String(text), 'utf8')));
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(buf) {
    if (this.readyState !== WS_OPEN || !this._socket || this._socket.destroyed) return false;
    if (this._socket.writableLength > this.maxQueuedBytes) return false;
    const payload = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
    try {
      this._socket.write(encodeClientFrame(OP_BINARY, payload));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = '') {
    if (this.readyState === WS_CLOSED) return;
    if (this.readyState === WS_CONNECTING) {
      this._closeCode = code;
      this._closeReason = reason;
      this._clearConnectTimer();
      if (this._req) {
        try {
          this._req.destroy();
        } catch {
          // ignore
        }
        this._req = null;
      }
      this._emitClose(code, reason);
      return;
    }
    this.readyState = WS_CLOSING;
    this._closeCode = code;
    this._closeReason = reason;
    if (!this._closeSent && this._socket && !this._socket.destroyed) {
      this._closeSent = true;
      try {
        this._socket.write(encodeClientFrame(OP_CLOSE, buildClosePayload(code, reason)));
        this._socket.end();
      } catch {
        this._socket.destroy();
      }
    }
    const forceTimer = setTimeout(() => {
      if (this._socket && !this._socket.destroyed) {
        this._socket.destroy();
      }
      this._emitClose(this._closeCode, this._closeReason);
    }, 1000);
    forceTimer.unref?.();
  }
}

export function createWebSocket(urlStr, options) {
  return new MinimalWebSocket(urlStr, options);
}

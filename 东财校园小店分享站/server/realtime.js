"use strict";

const crypto = require("node:crypto");

const WEBSOCKET_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_CLIENT_FRAME_BYTES = 64 * 1024;

function encodeWebSocketFrame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  let header;

  if (body.length < 126) {
    header = Buffer.alloc(2);
    header[1] = body.length;
  } else if (body.length < 65_536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }

  header[0] = 0x80 | opcode;
  return Buffer.concat([header, body]);
}

function rejectUpgrade(socket, status, message) {
  const body = Buffer.from(message);
  const response = [
    `HTTP/1.1 ${status} ${message}`,
    "Connection: close",
    "Content-Type: text/plain; charset=utf-8",
    `Content-Length: ${body.length}`,
    "",
    "",
  ].join("\r\n");
  socket.end(Buffer.concat([Buffer.from(response), body]));
}

class RealtimeHub {
  constructor() {
    this.clients = new Map();
    this.sockets = new Map();
    this.keyCounts = new Map();
    this.sequence = 0;
    this.heartbeat = setInterval(() => this.sendHeartbeat(), 20_000);
    this.heartbeat.unref();
  }

  trackPresence(presenceKey) {
    const existing = this.keyCounts.get(presenceKey) || 0;
    this.keyCounts.set(presenceKey, existing + 1);
    return existing;
  }

  untrackPresence(presenceKey) {
    const count = (this.keyCounts.get(presenceKey) || 1) - 1;
    if (count <= 0) this.keyCounts.delete(presenceKey);
    else this.keyCounts.set(presenceKey, count);
  }

  connect(req, res, auth) {
    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();

    const presenceKey = auth
      ? `session:${auth.tokenHash}`
      : `guest:${crypto.randomUUID()}`;
    const existing = this.trackPresence(presenceKey);
    this.clients.set(res, { presenceKey });

    this.writeEvent(res, "connected", {
      onlineCount: this.onlineCount(),
    });
    if (existing === 0) this.broadcastPresence();

    const remove = () => this.removeSse(res);
    req.on("close", remove);
    req.on("aborted", remove);
    res.on("close", remove);
    res.on("error", remove);
  }

  connectWebSocket(req, socket, auth) {
    const upgrade = String(req.headers.upgrade || "").toLowerCase();
    const websocketKey = String(req.headers["sec-websocket-key"] || "");
    const version = String(req.headers["sec-websocket-version"] || "");
    if (upgrade !== "websocket" || !websocketKey || version !== "13") {
      rejectUpgrade(socket, 400, "Bad Request");
      return false;
    }

    const accept = crypto
      .createHash("sha1")
      .update(`${websocketKey}${WEBSOCKET_GUID}`)
      .digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    socket.setNoDelay(true);
    socket.setTimeout(0);

    const presenceKey = auth
      ? `session:${auth.tokenHash}`
      : `mini-guest:${crypto.randomUUID()}`;
    const existing = this.trackPresence(presenceKey);
    this.sockets.set(socket, {
      presenceKey,
      buffer: Buffer.alloc(0),
    });

    this.sendWebSocketEvent(socket, "connected", {
      onlineCount: this.onlineCount(),
    });
    if (existing === 0) this.broadcastPresence();

    socket.on("data", (chunk) => this.consumeWebSocketData(socket, chunk));
    socket.on("close", () => this.removeWebSocket(socket));
    socket.on("end", () => this.removeWebSocket(socket));
    socket.on("error", () => this.removeWebSocket(socket));
    return true;
  }

  removeSse(response) {
    const connection = this.clients.get(response);
    if (!connection) return;
    this.clients.delete(response);
    this.untrackPresence(connection.presenceKey);
    this.broadcastPresence();
  }

  removeWebSocket(socket) {
    const connection = this.sockets.get(socket);
    if (!connection) return;
    this.sockets.delete(socket);
    this.untrackPresence(connection.presenceKey);
    if (!socket.destroyed) socket.destroy();
    this.broadcastPresence();
  }

  onlineCount() {
    return this.keyCounts.size;
  }

  disconnectSession(tokenHash) {
    const presenceKey = `session:${tokenHash}`;
    for (const [response, connection] of this.clients) {
      if (connection.presenceKey === presenceKey) {
        try {
          response.end();
        } catch {
          this.removeSse(response);
        }
      }
    }
    for (const [socket, connection] of this.sockets) {
      if (connection.presenceKey === presenceKey) {
        try {
          this.writeWebSocketFrame(socket, 0x8, Buffer.alloc(0));
          socket.end();
        } catch {
          this.removeWebSocket(socket);
        }
      }
    }
  }

  writeEvent(response, event, data) {
    if (!this.clients.has(response) && event !== "connected") return;
    if (response.writableEnded || response.destroyed) {
      this.removeSse(response);
      return;
    }
    this.sequence += 1;
    try {
      response.write(
        `id: ${this.sequence}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`,
      );
    } catch {
      this.removeSse(response);
    }
  }

  writeWebSocketFrame(socket, opcode, payload) {
    if (!this.sockets.has(socket) || socket.destroyed || !socket.writable) {
      this.removeWebSocket(socket);
      return;
    }
    try {
      socket.write(encodeWebSocketFrame(opcode, payload));
    } catch {
      this.removeWebSocket(socket);
    }
  }

  sendWebSocketEvent(socket, event, data) {
    this.writeWebSocketFrame(
      socket,
      0x1,
      Buffer.from(JSON.stringify({ event, data })),
    );
  }

  consumeWebSocketData(socket, chunk) {
    const connection = this.sockets.get(socket);
    if (!connection) return;

    connection.buffer = Buffer.concat([connection.buffer, chunk]);
    while (connection.buffer.length >= 2) {
      const buffer = connection.buffer;
      const first = buffer[0];
      const second = buffer[1];
      const final = Boolean(first & 0x80);
      const opcode = first & 0x0f;
      const masked = Boolean(second & 0x80);
      let payloadLength = second & 0x7f;
      let offset = 2;

      if (!masked) {
        this.writeWebSocketFrame(socket, 0x8, Buffer.alloc(0));
        this.removeWebSocket(socket);
        return;
      }

      if (payloadLength === 126) {
        if (buffer.length < 4) return;
        payloadLength = buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLength === 127) {
        if (buffer.length < 10) return;
        const longLength = buffer.readBigUInt64BE(2);
        if (longLength > BigInt(MAX_CLIENT_FRAME_BYTES)) {
          this.removeWebSocket(socket);
          return;
        }
        payloadLength = Number(longLength);
        offset = 10;
      }

      if (payloadLength > MAX_CLIENT_FRAME_BYTES) {
        this.removeWebSocket(socket);
        return;
      }
      if (buffer.length < offset + 4 + payloadLength) return;

      const mask = buffer.subarray(offset, offset + 4);
      const payload = Buffer.from(
        buffer.subarray(offset + 4, offset + 4 + payloadLength),
      );
      for (let index = 0; index < payload.length; index += 1) {
        payload[index] ^= mask[index % 4];
      }
      connection.buffer = buffer.subarray(offset + 4 + payloadLength);

      if (!final) {
        this.writeWebSocketFrame(socket, 0x8, Buffer.alloc(0));
        this.removeWebSocket(socket);
        return;
      }
      if (opcode === 0x8) {
        this.writeWebSocketFrame(socket, 0x8, Buffer.alloc(0));
        this.removeWebSocket(socket);
        return;
      }
      if (opcode === 0x9) {
        this.writeWebSocketFrame(socket, 0xa, payload);
      }
    }
  }

  broadcast(event, data) {
    for (const response of this.clients.keys()) {
      this.writeEvent(response, event, data);
    }
    for (const socket of this.sockets.keys()) {
      this.sendWebSocketEvent(socket, event, data);
    }
  }

  broadcastPresence() {
    this.broadcast("presence", { onlineCount: this.onlineCount() });
  }

  sendHeartbeat() {
    for (const response of this.clients.keys()) {
      if (response.writableEnded || response.destroyed) {
        this.removeSse(response);
        continue;
      }
      try {
        response.write(`: heartbeat ${Date.now()}\n\n`);
      } catch {
        this.removeSse(response);
      }
    }
    for (const socket of this.sockets.keys()) {
      this.writeWebSocketFrame(socket, 0x9, Buffer.alloc(0));
    }
  }

  close() {
    clearInterval(this.heartbeat);
    for (const response of this.clients.keys()) {
      try {
        response.end();
      } catch {
        // The socket may already be closed.
      }
    }
    for (const socket of this.sockets.keys()) {
      try {
        this.writeWebSocketFrame(socket, 0x8, Buffer.alloc(0));
        socket.end();
      } catch {
        socket.destroy();
      }
    }
    this.clients.clear();
    this.sockets.clear();
    this.keyCounts.clear();
  }
}

module.exports = {
  RealtimeHub,
  encodeWebSocketFrame,
  rejectUpgrade,
};

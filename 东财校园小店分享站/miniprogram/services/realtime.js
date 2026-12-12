"use strict";

const { WS_URL } = require("../config");
const api = require("./api");

const listeners = new Map();
let socketTask = null;
let desiredRunning = false;
let reconnectTimer = null;
let connectTimeout = null;
let reconnectAttempt = 0;

function emit(event, payload) {
  const eventListeners = listeners.get(event) || [];
  for (const listener of eventListeners) {
    try {
      listener(payload);
    } catch (error) {
      console.error("realtime listener failed", error);
    }
  }
}

function on(event, listener) {
  if (!listeners.has(event)) listeners.set(event, []);
  listeners.get(event).push(listener);
  return () => off(event, listener);
}

function off(event, listener) {
  listeners.set(
    event,
    (listeners.get(event) || []).filter((item) => item !== listener),
  );
}

function clearTimers() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  if (connectTimeout) clearTimeout(connectTimeout);
  reconnectTimer = null;
  connectTimeout = null;
}

function scheduleReconnect() {
  if (!desiredRunning || reconnectTimer) return;
  const delay = Math.min(15000, 1000 * 2 ** reconnectAttempt);
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

function detachCurrentSocket() {
  const current = socketTask;
  socketTask = null;
  if (connectTimeout) clearTimeout(connectTimeout);
  connectTimeout = null;
  if (current) {
    try {
      current.close({ code: 1000, reason: "client reconnect" });
    } catch {
      // The socket may already be closed.
    }
  }
}

function connect() {
  if (!desiredRunning || socketTask) return;

  const token = api.getAccessToken();
  const header = {
    "X-Client-Type": "miniprogram",
  };
  if (token) header.Authorization = `Bearer ${token}`;

  let current;
  try {
    current = wx.connectSocket({
      url: WS_URL,
      header,
      tcpNoDelay: true,
      timeout: 15000,
    });
    socketTask = current;
  } catch {
    socketTask = null;
    scheduleReconnect();
    return;
  }

  const isCurrent = () => socketTask === current;
  connectTimeout = setTimeout(() => {
    if (!isCurrent()) return;
    detachCurrentSocket();
    emit("connection-status", { status: "reconnecting" });
    scheduleReconnect();
  }, 15000);

  current.onOpen(() => {
    if (!isCurrent()) return;
    if (connectTimeout) clearTimeout(connectTimeout);
    connectTimeout = null;
    reconnectAttempt = 0;
    emit("connection-status", { status: "live" });
  });

  current.onMessage((event) => {
    if (!isCurrent()) return;
    let message;
    try {
      message = JSON.parse(event.data);
    } catch {
      return;
    }
    if (!message || !message.event) return;
    emit(message.event, message.data || {});
  });

  current.onClose(() => {
    if (!isCurrent()) return;
    socketTask = null;
    if (connectTimeout) clearTimeout(connectTimeout);
    connectTimeout = null;
    emit("connection-status", { status: "reconnecting" });
    scheduleReconnect();
  });

  current.onError(() => {
    if (!isCurrent()) return;
    socketTask = null;
    if (connectTimeout) clearTimeout(connectTimeout);
    connectTimeout = null;
    emit("connection-status", { status: "reconnecting" });
    scheduleReconnect();
  });
}

function start() {
  desiredRunning = true;
  connect();
}

function pause() {
  desiredRunning = false;
  reconnectAttempt = 0;
  clearTimers();
  detachCurrentSocket();
  emit("connection-status", { status: "paused" });
}

function restart() {
  if (!desiredRunning) return;
  detachCurrentSocket();
  clearTimers();
  reconnectAttempt = 0;
  connect();
}

module.exports = {
  off,
  on,
  pause,
  restart,
  start,
};

"use strict";

const { API_BASE_URL } = require("../config");

const STORAGE_KEY = `dc_mp_session@${API_BASE_URL}`;
let memorySession = null;
let authInvalidListeners = [];

function notifyAuthInvalid() {
  for (const listener of authInvalidListeners) {
    try {
      listener();
    } catch {
      // A page listener must not break session cleanup.
    }
  }
}

function readStoredSession() {
  try {
    return wx.getStorageSync(STORAGE_KEY) || null;
  } catch {
    return null;
  }
}

function isExpired(session) {
  if (!session.expiresAt) return true;
  const expiresAt =
    typeof session.expiresAt === "number"
      ? session.expiresAt
      : Date.parse(session.expiresAt);
  return !Number.isFinite(expiresAt) || expiresAt <= Date.now();
}

function getSession() {
  const session = memorySession || readStoredSession();
  if (!session || !session.accessToken) return null;
  if (isExpired(session)) {
    clearSession();
    return null;
  }
  memorySession = session;
  return session;
}

function saveSession(payload, remember) {
  if (!payload || typeof payload.accessToken !== "string" || !payload.accessToken) {
    throw new Error("登录凭证无效，请重新登录");
  }
  const session = {
    accessToken: payload.accessToken,
    expiresAt: payload.expiresAt || payload.sessionExpiresAt,
    user: payload.user,
    remembered: Boolean(remember),
  };
  memorySession = session;
  if (remember) {
    try {
      wx.setStorageSync(STORAGE_KEY, session);
    } catch {
      // The current in-memory session still works if storage is unavailable.
    }
  } else {
    try {
      wx.removeStorageSync(STORAGE_KEY);
    } catch {
      // Ignore storage failures while keeping the in-memory session.
    }
  }
}

function clearSession() {
  memorySession = null;
  try {
    wx.removeStorageSync(STORAGE_KEY);
  } catch {
    // Storage may be unavailable in restricted runtimes.
  }
}

function getAccessToken() {
  const session = getSession();
  return session ? session.accessToken : "";
}

function request(path, options = {}) {
  const method = options.method || "GET";
  const includeAuth = options.auth !== false;
  const token = includeAuth ? getAccessToken() : "";
  const headers = {
    Accept: "application/json",
    "X-Client-Type": "miniprogram",
    ...(options.headers || {}),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  return new Promise((resolve, reject) => {
    wx.request({
      url: `${API_BASE_URL.replace(/\/+$/, "")}${path}`,
      method,
      data: options.body,
      header: headers,
      timeout: 30000,
      dataType: "json",
      success(response) {
        const payload = response.data || null;
        if (response.statusCode >= 200 && response.statusCode < 300) {
          resolve(payload);
          return;
        }

        const error = new Error(
          (payload && payload.error && payload.error.message) ||
            `请求失败（${response.statusCode}）`,
        );
        error.status = response.statusCode;
        error.code =
          (payload && payload.error && payload.error.code) ||
          "REQUEST_FAILED";
        if (error.code === "AUTH_REQUIRED" || error.code === "SESSION_EXPIRED") {
          clearSession();
          notifyAuthInvalid();
        }
        reject(error);
      },
      fail(error) {
        const wrapped = new Error(
          error && error.errMsg && error.errMsg.includes("timeout")
            ? "请求超时，请稍后再试"
            : "网络连接失败，请检查网络与接口域名",
        );
        wrapped.code = "NETWORK_ERROR";
        reject(wrapped);
      },
    });
  });
}

async function restoreSession() {
  const session = getSession();
  if (!session) return null;
  const data = await request("/api/auth/me");
  if (!data || !data.user) {
    const hadSession = Boolean(memorySession || readStoredSession());
    clearSession();
    if (hadSession) notifyAuthInvalid();
    return null;
  }
  memorySession = {
    ...session,
    user: data.user,
  };
  if (session.remembered) {
    try {
      wx.setStorageSync(STORAGE_KEY, memorySession);
    } catch {
      // Ignore storage refresh failures.
    }
  }
  return {
    user: data.user,
    expiresAt: data.sessionExpiresAt,
  };
}

function login(credentials) {
  return request("/api/auth/login", {
    method: "POST",
    auth: false,
    body: credentials,
  });
}

function register(credentials) {
  return request("/api/auth/register", {
    method: "POST",
    auth: false,
    body: credentials,
  });
}

async function logout() {
  if (!getAccessToken()) return;
  await request("/api/auth/logout", { method: "POST", body: {} });
}

function getFeed(cursor) {
  const query = cursor
    ? `?limit=10&cursor=${encodeURIComponent(cursor)}`
    : "?limit=10";
  return request(`/api/posts${query}`);
}

function getPost(postId) {
  return request(`/api/posts/${postId}`);
}

function createPost(post) {
  return request("/api/posts", {
    method: "POST",
    body: post,
  });
}

function setLike(postId, liked) {
  return request(`/api/posts/${postId}/like`, {
    method: "POST",
    body: { liked },
  });
}

function getComments(postId, beforeId) {
  const query = beforeId
    ? `?limit=100&beforeId=${encodeURIComponent(beforeId)}`
    : "?limit=100";
  return request(`/api/posts/${postId}/comments${query}`);
}

function createComment(postId, body, clientId) {
  return request(`/api/posts/${postId}/comments`, {
    method: "POST",
    body: { body, clientId },
  });
}

function onAuthInvalid(listener) {
  authInvalidListeners.push(listener);
  return () => {
    authInvalidListeners = authInvalidListeners.filter(
      (item) => item !== listener,
    );
  };
}

module.exports = {
  clearSession,
  createComment,
  createPost,
  getAccessToken,
  getComments,
  getFeed,
  getPost,
  login,
  logout,
  onAuthInvalid,
  register,
  restoreSession,
  saveSession,
  setLike,
};

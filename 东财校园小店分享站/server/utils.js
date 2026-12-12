"use strict";

const crypto = require("node:crypto");

class HttpError extends Error {
  constructor(status, message, code = "REQUEST_ERROR", details = undefined) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sendJson(res, status, payload, extraHeaders = {}) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
    ...extraHeaders,
  });
  res.end(body);
}

function sendError(res, error) {
  const status = error instanceof HttpError ? error.status : 500;
  const payload = {
    error: {
      code: error.code || "INTERNAL_ERROR",
      message:
        status >= 500 && !(error instanceof HttpError)
          ? "服务暂时不可用，请稍后再试"
          : error.message,
    },
  };
  if (error.details) payload.error.details = error.details;
  sendJson(res, status, payload);
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const cookies = {};
  if (!header) return cookies;

  for (const pair of header.split(";")) {
    const separator = pair.indexOf("=");
    if (separator < 1) continue;
    const key = pair.slice(0, separator).trim();
    const value = pair.slice(separator + 1).trim();
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      cookies[key] = value;
    }
  }
  return cookies;
}

function serializeCookie(name, value, options = {}) {
  const pieces = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) {
    pieces.push(`Max-Age=${Math.max(0, Math.floor(options.maxAge))}`);
  }
  if (options.expires) pieces.push(`Expires=${options.expires.toUTCString()}`);
  pieces.push(`Path=${options.path || "/"}`);
  if (options.httpOnly) pieces.push("HttpOnly");
  if (options.secure) pieces.push("Secure");
  pieces.push(`SameSite=${options.sameSite || "Strict"}`);
  return pieces.join("; ");
}

function appendCookie(res, cookie) {
  const current = res.getHeader("Set-Cookie");
  if (!current) {
    res.setHeader("Set-Cookie", cookie);
  } else if (Array.isArray(current)) {
    res.setHeader("Set-Cookie", [...current, cookie]);
  } else {
    res.setHeader("Set-Cookie", [current, cookie]);
  }
}

function clearCookie(res, name, secure) {
  appendCookie(
    res,
    serializeCookie(name, "", {
      maxAge: 0,
      expires: new Date(0),
      httpOnly: true,
      secure,
      sameSite: "Strict",
    }),
  );
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const declaredLength = Number.parseInt(
      String(req.headers["content-length"] || "0"),
      10,
    );
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      reject(new HttpError(413, "请求内容过大", "PAYLOAD_TOO_LARGE"));
      req.resume();
      return;
    }

    const chunks = [];
    let size = 0;
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > maxBytes) {
        fail(new HttpError(413, "请求内容过大", "PAYLOAD_TOO_LARGE"));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => fail(error));
    req.on("aborted", () =>
      fail(new HttpError(400, "请求已中断", "REQUEST_ABORTED")),
    );
  });
}

async function readJson(req, maxBytes) {
  const contentType = String(req.headers["content-type"] || "");
  if (!contentType.toLowerCase().includes("application/json")) {
    throw new HttpError(415, "仅支持 JSON 请求", "UNSUPPORTED_MEDIA_TYPE");
  }

  const raw = await readBody(req, maxBytes);
  if (!raw.length) return {};
  try {
    const parsed = JSON.parse(raw.toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    return parsed;
  } catch {
    throw new HttpError(400, "请求格式不正确", "INVALID_JSON");
  }
}

function clientIp(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers["x-forwarded-for"] || "")
      .split(",")[0]
      .trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress || "unknown";
}

function requestProtocol(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim();
    if (forwarded === "https" || forwarded === "http") return forwarded;
  }
  return req.socket.encrypted ? "https" : "http";
}

function isAllowedOrigin(req, config) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (config.appOrigins.includes(origin)) return true;

  try {
    const parsed = new URL(origin);
    const host = req.headers.host;
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      Boolean(host) &&
      parsed.host === host
    );
  } catch {
    return false;
  }
}

function assertSafeMutation(req, config) {
  if (!isAllowedOrigin(req, config)) {
    throw new HttpError(403, "请求来源不受信任", "ORIGIN_REJECTED");
  }
  const fetchSite = String(req.headers["sec-fetch-site"] || "");
  if (fetchSite === "cross-site") {
    throw new HttpError(403, "拒绝跨站写入请求", "CROSS_SITE_REJECTED");
  }
  const fetchMode = String(req.headers["sec-fetch-mode"] || "");
  if (fetchMode === "navigate") {
    throw new HttpError(403, "写入接口不接受页面表单导航", "NAVIGATION_REJECTED");
  }
}

function applySecurityHeaders(res, config) {
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
      "form-action 'self'",
      "object-src 'none'",
      "img-src 'self' data: blob:",
      "font-src 'self'",
      "style-src 'self'",
      "script-src 'self'",
      "connect-src 'self'",
      "manifest-src 'self'",
    ].join("; "),
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=(), payment=()",
  );
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  if (config.isProduction) {
    res.setHeader(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }
}

function timingSafeEqualText(left, right) {
  const a = Buffer.from(String(left || ""));
  const b = Buffer.from(String(right || ""));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function encodeCursor(createdAt, id) {
  return Buffer.from(`${createdAt}:${id}`).toString("base64url");
}

function decodeCursor(cursor) {
  if (!cursor) return null;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const match = decoded.match(/^(\d{10,16}):(\d+)$/);
    if (!match) return null;
    return { createdAt: Number(match[1]), id: Number(match[2]) };
  } catch {
    return null;
  }
}

function clampInteger(value, fallback, min, max) {
  const parsed = Number.parseInt(String(value || ""), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function iso(epochMs) {
  return new Date(epochMs).toISOString();
}

module.exports = {
  HttpError,
  appendCookie,
  applySecurityHeaders,
  assertSafeMutation,
  clampInteger,
  clearCookie,
  clientIp,
  decodeCursor,
  encodeCursor,
  isAllowedOrigin,
  iso,
  parseCookies,
  readBody,
  readJson,
  requestProtocol,
  sendError,
  sendJson,
  serializeCookie,
  timingSafeEqualText,
};

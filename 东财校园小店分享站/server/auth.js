"use strict";

const {
  appendCookie,
  clearCookie,
  HttpError,
  parseCookies,
  serializeCookie,
  timingSafeEqualText,
} = require("./utils");
const {
  createOpaqueToken,
  hashOpaqueToken,
  publicUser,
} = require("./security");

function getBearerToken(req) {
  const authorization = String(req.headers.authorization || "");
  const match = authorization.match(/^Bearer\s+([A-Za-z0-9_-]{32,256})$/i);
  return match ? match[1] : null;
}

function requestAuthToken(req, config) {
  const bearerToken = getBearerToken(req);
  if (bearerToken) {
    return {
      token: bearerToken,
      viaBearer: true,
    };
  }
  return {
    token: parseCookies(req)[config.sessionCookie] || null,
    viaBearer: false,
  };
}

function isMiniProgramRequest(req) {
  return String(req.headers["x-client-type"] || "").toLowerCase() === "miniprogram";
}

function getAuthContext(req, db, config) {
  const credentials = requestAuthToken(req, config);
  if (!credentials.token) return null;

  const tokenHash = hashOpaqueToken(credentials.token);
  const row = db.get(
    `
      SELECT
        s.token_hash,
        s.csrf_token,
        s.expires_at,
        u.id,
        u.username,
        u.avatar_seed
      FROM sessions s
      JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `,
    [tokenHash],
  );

  if (!row) return null;
  if (Number(row.expires_at) <= Date.now()) {
    db.run("DELETE FROM sessions WHERE token_hash = ?", [tokenHash]);
    return null;
  }

  return {
    tokenHash,
    csrfToken: row.csrf_token,
    sessionExpiresAt: Number(row.expires_at),
    viaBearer: credentials.viaBearer,
    user: publicUser(row),
  };
}

function issueSession({ req, res, db, config, userId, remember }) {
  const previousToken = requestAuthToken(req, config).token;
  if (previousToken) {
    db.run("DELETE FROM sessions WHERE token_hash = ?", [
      hashOpaqueToken(previousToken),
    ]);
  }

  const token = createOpaqueToken();
  const tokenHash = hashOpaqueToken(token);
  const csrfToken = createOpaqueToken(24);
  const now = Date.now();
  const ttl = remember ? config.rememberTtlMs : config.sessionTtlMs;
  const expiresAt = now + ttl;

  db.run(
    `
      INSERT INTO sessions (
        token_hash, user_id, csrf_token, expires_at, created_at,
        last_seen_at, ip_address, user_agent
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `,
    [
      tokenHash,
      userId,
      csrfToken,
      expiresAt,
      now,
      now,
      String(req.socket.remoteAddress || "").slice(0, 100),
      String(req.headers["user-agent"] || "").slice(0, 300),
    ],
  );

  const cookieOptions = {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: "Strict",
  };
  if (remember) cookieOptions.maxAge = Math.floor(ttl / 1000);
  appendCookie(
    res,
    serializeCookie(config.sessionCookie, token, cookieOptions),
  );

  return {
    token,
    tokenHash,
    csrfToken,
    sessionExpiresAt: expiresAt,
  };
}

function requireUser(req, db, config) {
  const auth = getAuthContext(req, db, config);
  if (!auth) {
    throw new HttpError(401, "请先登录", "AUTH_REQUIRED");
  }
  return auth;
}

function requireCsrf(req, auth) {
  if (auth.viaBearer) return;
  const provided = req.headers["x-csrf-token"];
  if (!provided || !timingSafeEqualText(provided, auth.csrfToken)) {
    throw new HttpError(
      403,
      "安全校验已失效，请刷新页面后重试",
      "CSRF_REJECTED",
    );
  }
}

function destroyCurrentSession(req, res, db, config) {
  const credentials = requestAuthToken(req, config);
  if (credentials.token) {
    db.run("DELETE FROM sessions WHERE token_hash = ?", [
      hashOpaqueToken(credentials.token),
    ]);
  }
  if (!credentials.viaBearer) {
    clearCookie(res, config.sessionCookie, config.cookieSecure);
  }
  return credentials.token ? hashOpaqueToken(credentials.token) : null;
}

module.exports = {
  destroyCurrentSession,
  getAuthContext,
  getBearerToken,
  issueSession,
  isMiniProgramRequest,
  requireCsrf,
  requireUser,
  requestAuthToken,
};

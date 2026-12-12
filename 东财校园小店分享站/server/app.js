"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const http = require("node:http");
const path = require("node:path");

const defaultConfig = require("./config");
const { initializeDatabase } = require("./database");
const {
  destroyCurrentSession,
  getAuthContext,
  getBearerToken,
  issueSession,
  isMiniProgramRequest,
  requireCsrf,
  requireUser,
} = require("./auth");
const { hashPassword, publicUser, verifyPassword } = require("./security");
const {
  validateClientId,
  validateComment,
  validatePassword,
  validatePostBody,
  validateStudentId,
  validateTitle,
  validateUsername,
} = require("./validation");
const {
  HttpError,
  applySecurityHeaders,
  assertSafeMutation,
  clampInteger,
  clearCookie,
  clientIp,
  decodeCursor,
  encodeCursor,
  iso,
  parseCookies,
  readJson,
  sendError,
  sendJson,
} = require("./utils");
const { cleanupSavedImages, saveUploadedImages } = require("./media");
const { RealtimeHub, rejectUpgrade } = require("./realtime");
const { SlidingWindowRateLimiter, enforceRateLimit } = require("./rate-limit");
const { TtlLruCache } = require("./cache");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

function serializeComment(row) {
  return {
    id: Number(row.id),
    postId: Number(row.post_id),
    body: row.body,
    createdAt: iso(Number(row.created_at)),
    author: publicUser({
      id: row.user_id,
      username: row.username,
      avatar_seed: row.avatar_seed,
    }),
  };
}

function serializeImage(row) {
  return {
    id: Number(row.id),
    url: row.image_path,
    thumbnailUrl: row.thumbnail_path,
    width: Number(row.width),
    height: Number(row.height),
  };
}

function serializePost(row, { images = [], comments = [], likedByMe = false }) {
  return {
    id: Number(row.id),
    title: row.title,
    body: row.body,
    createdAt: iso(Number(row.created_at)),
    likeCount: Number(row.like_count),
    commentCount: Number(row.comment_count),
    likedByMe: Boolean(likedByMe),
    author: publicUser({
      id: row.user_id,
      username: row.username,
      avatar_seed: row.avatar_seed,
    }),
    images: images.map(serializeImage),
    commentsPreview: comments.map(serializeComment),
  };
}

function placeholders(count) {
  return Array.from({ length: count }, () => "?").join(",");
}

function rateLimitKey(req, config, suffix) {
  return `${clientIp(req, config.trustProxy)}:${suffix}`;
}

function parsePostId(raw) {
  const id = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new HttpError(400, "帖子编号不正确", "INVALID_POST_ID");
  }
  return id;
}

function authResponse(req, user, session) {
  const payload = {
    user,
    csrfToken: session.csrfToken,
    sessionExpiresAt: iso(session.sessionExpiresAt),
  };
  if (isMiniProgramRequest(req)) {
    payload.accessToken = session.token;
    payload.tokenType = "Bearer";
    payload.expiresAt = iso(session.sessionExpiresAt);
  }
  return payload;
}

function loadPost(db, postId, userId = null) {
  const row = db.get(
    `
      SELECT
        p.id, p.title, p.body, p.created_at, p.updated_at,
        p.like_count, p.comment_count,
        u.id AS user_id, u.username, u.avatar_seed
      FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE p.id = ? AND p.is_public = 1
    `,
    [postId],
  );
  if (!row) return null;

  const images = db.all(
    `
      SELECT id, image_path, thumbnail_path, width, height
      FROM post_images
      WHERE post_id = ?
      ORDER BY position ASC, id ASC
    `,
    [postId],
  );
  const comments = db.all(
    `
      SELECT *
      FROM (
        SELECT
          c.id, c.post_id, c.user_id, c.body, c.created_at,
          u.username, u.avatar_seed,
          ROW_NUMBER() OVER (ORDER BY c.id DESC) AS row_number
        FROM comments c
        JOIN users u ON u.id = c.user_id
        WHERE c.post_id = ?
      )
      WHERE row_number <= 3
      ORDER BY id ASC
    `,
    [postId],
  );
  const likedByMe = userId
    ? Boolean(
        db.get("SELECT 1 AS liked FROM likes WHERE post_id = ? AND user_id = ?", [
          postId,
          userId,
        ]),
      )
    : false;

  return serializePost(row, { images, comments, likedByMe });
}

async function serveStatic(req, res, pathname, config) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    throw new HttpError(405, "不支持的请求方法", "METHOD_NOT_ALLOWED");
  }

  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(400, "路径格式不正确", "INVALID_PATH");
  }

  const isUpload = decodedPath.startsWith("/uploads/");
  const baseDir = isUpload ? config.uploadDir : config.publicDir;
  const relativePath =
    decodedPath === "/"
      ? "index.html"
      : decodedPath.replace(isUpload ? /^\/uploads\// : /^\//, "");
  const absolutePath = path.resolve(baseDir, relativePath);
  if (
    absolutePath !== baseDir &&
    !absolutePath.startsWith(`${baseDir}${path.sep}`)
  ) {
    throw new HttpError(404, "页面不存在", "NOT_FOUND");
  }

  let stat;
  try {
    stat = await fsp.stat(absolutePath);
  } catch {
    throw new HttpError(404, "页面不存在", "NOT_FOUND");
  }
  if (!stat.isFile()) {
    throw new HttpError(404, "页面不存在", "NOT_FOUND");
  }

  const extension = path.extname(absolutePath).toLowerCase();
  const contentType = MIME_TYPES[extension] || "application/octet-stream";
  const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const cacheControl = isUpload
    ? "public, max-age=31536000, immutable"
    : extension === ".html"
      ? "no-cache"
      : "public, max-age=3600";
  const headers = {
    "Content-Type": contentType,
    "Content-Length": stat.size,
    "Cache-Control": cacheControl,
    ETag: etag,
    "Last-Modified": stat.mtime.toUTCString(),
  };
  if (req.headers["if-none-match"] === etag) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  res.writeHead(200, headers);
  if (req.method === "HEAD") {
    res.end();
    return;
  }

  await new Promise((resolve, reject) => {
    const stream = fs.createReadStream(absolutePath);
    stream.on("error", reject);
    stream.on("end", resolve);
    stream.pipe(res);
  });
}

async function createApplication(config = defaultConfig) {
  const db = await initializeDatabase(config);
  const realtime = new RealtimeHub();
  const limiter = new SlidingWindowRateLimiter();
  const feedCache = new TtlLruCache({ ttlMs: 8_000, maxEntries: 120 });

  const invalidateFeed = () => feedCache.clear();

  async function handleAuth(req, res, pathname) {
    if (pathname === "/api/auth/me" && req.method === "GET") {
      let auth = getAuthContext(req, db, config);
      if (!auth && parseCookies(req)[config.sessionCookie]) {
        clearCookie(res, config.sessionCookie, config.cookieSecure);
      }
      sendJson(res, 200, {
        user: auth ? auth.user : null,
        csrfToken: auth ? auth.csrfToken : null,
        sessionExpiresAt: auth ? iso(auth.sessionExpiresAt) : null,
      });
      return true;
    }

    if (pathname === "/api/auth/register" && req.method === "POST") {
      enforceRateLimit(
        limiter,
        rateLimitKey(req, config, "register"),
        5,
        60 * 60 * 1000,
      );
      const body = await readJson(req, 64 * 1024);
      const username = validateUsername(body.username);
      const studentId = validateStudentId(body.studentId);
      const password = validatePassword(body.password);

      const duplicate = db.get(
        "SELECT id FROM users WHERE student_id = ? COLLATE NOCASE",
        [studentId],
      );
      if (duplicate) {
        throw new HttpError(409, "这个冬菜号已经注册", "STUDENT_ID_EXISTS");
      }

      const passwordHash = await hashPassword(password);
      const now = Date.now();
      let userId;
      try {
        const result = db.run(
          `
            INSERT INTO users
              (username, student_id, password_hash, avatar_seed, created_at)
            VALUES (?, ?, ?, ?, ?)
          `,
          [username, studentId, passwordHash, crypto.randomUUID(), now],
        );
        userId = Number(result.lastInsertRowid);
      } catch (error) {
        if (String(error.message).includes("UNIQUE")) {
          throw new HttpError(409, "这个冬菜号已经注册", "STUDENT_ID_EXISTS");
        }
        throw error;
      }

      const remember = body.remember !== false;
      const session = issueSession({
        req,
        res,
        db,
        config,
        userId,
        remember,
      });
      const userRow = db.get(
        "SELECT id, username, avatar_seed FROM users WHERE id = ?",
        [userId],
      );
      sendJson(
        res,
        201,
        authResponse(req, publicUser(userRow), session),
      );
      return true;
    }

    if (pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readJson(req, 64 * 1024);
      const studentId = validateStudentId(body.studentId);
      enforceRateLimit(
        limiter,
        rateLimitKey(req, config, `login:${studentId}`),
        8,
        15 * 60 * 1000,
      );
      enforceRateLimit(
        limiter,
        rateLimitKey(req, config, "login-ip"),
        30,
        15 * 60 * 1000,
      );

      const password = String(body.password || "");
      const userRow = db.get(
        `
          SELECT id, username, student_id, password_hash, avatar_seed
          FROM users
          WHERE student_id = ? COLLATE NOCASE
        `,
        [studentId],
      );
      const valid =
        userRow && (await verifyPassword(password, userRow.password_hash));
      if (!valid) {
        throw new HttpError(
          401,
          "冬菜号或密码不正确",
          "INVALID_CREDENTIALS",
        );
      }

      const remember = body.remember === true;
      const session = issueSession({
        req,
        res,
        db,
        config,
        userId: Number(userRow.id),
        remember,
      });
      sendJson(
        res,
        200,
        authResponse(req, publicUser(userRow), session),
      );
      return true;
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      const auth = requireUser(req, db, config);
      requireCsrf(req, auth);
      const tokenHash = destroyCurrentSession(req, res, db, config);
      if (tokenHash) realtime.disconnectSession(tokenHash);
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (pathname.startsWith("/api/auth/")) return false;
    return false;
  }

  function loadFeedPage({ limit, cursor, userId }) {
    const cacheKey = `feed:${limit}:${cursor || "latest"}`;
    let cached = feedCache.get(cacheKey);

    if (!cached) {
      const decodedCursor = decodeCursor(cursor);
      let sql = `
        SELECT
          p.id, p.title, p.body, p.created_at, p.like_count, p.comment_count,
          u.id AS user_id, u.username, u.avatar_seed
        FROM posts p
        JOIN users u ON u.id = p.user_id
        WHERE p.is_public = 1
      `;
      const params = [];
      if (decodedCursor) {
        sql +=
          " AND (p.created_at < ? OR (p.created_at = ? AND p.id < ?))";
        params.push(
          decodedCursor.createdAt,
          decodedCursor.createdAt,
          decodedCursor.id,
        );
      }
      sql += " ORDER BY p.created_at DESC, p.id DESC LIMIT ?";
      params.push(limit + 1);

      let rows = db.all(sql, params);
      const hasMore = rows.length > limit;
      rows = rows.slice(0, limit);
      const ids = rows.map((row) => Number(row.id));
      const imagesByPost = new Map();
      const commentsByPost = new Map();

      if (ids.length) {
        const marks = placeholders(ids.length);
        const imageRows = db.all(
          `
            SELECT id, post_id, image_path, thumbnail_path, width, height
            FROM post_images
            WHERE post_id IN (${marks})
            ORDER BY post_id ASC, position ASC, id ASC
          `,
          ids,
        );
        for (const image of imageRows) {
          const postId = Number(image.post_id);
          if (!imagesByPost.has(postId)) imagesByPost.set(postId, []);
          imagesByPost.get(postId).push(image);
        }

        const commentRows = db.all(
          `
            SELECT *
            FROM (
              SELECT
                c.id, c.post_id, c.user_id, c.body, c.created_at,
                u.username, u.avatar_seed,
                ROW_NUMBER() OVER (
                  PARTITION BY c.post_id ORDER BY c.id DESC
                ) AS row_number
              FROM comments c
              JOIN users u ON u.id = c.user_id
              WHERE c.post_id IN (${marks})
            )
            WHERE row_number <= 3
            ORDER BY post_id ASC, id ASC
          `,
          ids,
        );
        for (const comment of commentRows) {
          const postId = Number(comment.post_id);
          if (!commentsByPost.has(postId)) commentsByPost.set(postId, []);
          commentsByPost.get(postId).push(comment);
        }
      }

      const posts = rows.map((row) => {
        const id = Number(row.id);
        return serializePost(row, {
          images: imagesByPost.get(id) || [],
          comments: commentsByPost.get(id) || [],
          likedByMe: false,
        });
      });
      const last = rows.at(-1);
      cached = {
        posts,
        hasMore,
        nextCursor:
          hasMore && last
            ? encodeCursor(Number(last.created_at), Number(last.id))
            : null,
      };
      feedCache.set(cacheKey, cached);
    }

    if (!userId || !cached.posts.length) return cached;
    const ids = cached.posts.map((post) => post.id);
    const likedRows = db.all(
      `
        SELECT post_id
        FROM likes
        WHERE user_id = ? AND post_id IN (${placeholders(ids.length)})
      `,
      [userId, ...ids],
    );
    const liked = new Set(likedRows.map((row) => Number(row.post_id)));
    return {
      ...cached,
      posts: cached.posts.map((post) => ({
        ...post,
        likedByMe: liked.has(post.id),
      })),
    };
  }

  async function handlePostsCollection(req, res, url, auth) {
    if (req.method === "GET") {
      const limit = clampInteger(
        url.searchParams.get("limit"),
        config.feedPageSize,
        1,
        config.feedPageMax,
      );
      const cursor = url.searchParams.get("cursor");
      sendJson(
        res,
        200,
        loadFeedPage({
          limit,
          cursor,
          userId: auth ? auth.user.id : null,
        }),
      );
      return;
    }

    if (req.method !== "POST") {
      throw new HttpError(405, "不支持的请求方法", "METHOD_NOT_ALLOWED");
    }

    const currentAuth = requireUser(req, db, config);
    requireCsrf(req, currentAuth);
    enforceRateLimit(
      limiter,
      rateLimitKey(req, config, `post:${currentAuth.user.id}`),
      6,
      10 * 60 * 1000,
    );
    const body = await readJson(req, config.maxJsonBytes);
    const clientId =
      validateClientId(body.clientId) || `server-${crypto.randomUUID()}`;

    const previous = db.get(
      "SELECT id FROM posts WHERE user_id = ? AND client_id = ?",
      [currentAuth.user.id, clientId],
    );
    if (previous) {
      sendJson(res, 200, {
        post: loadPost(db, Number(previous.id), currentAuth.user.id),
        deduplicated: true,
      });
      return;
    }

    const title = validateTitle(body.title);
    const postBody = validatePostBody(body.body);
    const imagePayloads = body.images === undefined ? [] : body.images;
    if (!Array.isArray(imagePayloads)) {
      throw new HttpError(400, "图片列表格式不正确", "INVALID_IMAGES");
    }
    if (!title && !postBody && imagePayloads.length === 0) {
      throw new HttpError(400, "写点什么或添加一张图片吧", "EMPTY_POST");
    }

    let savedImages = [];
    try {
      savedImages = await saveUploadedImages(imagePayloads, config);
      const now = Date.now();
      const postId = db.transaction((writer) => {
        const result = writer
          .prepare(
            `
              INSERT INTO posts (
                user_id, client_id, title, body, is_public,
                created_at, updated_at
              )
              VALUES (?, ?, ?, ?, 1, ?, ?)
            `,
          )
          .run(
            currentAuth.user.id,
            clientId,
            title,
            postBody,
            now,
            now,
          );
        const newPostId = Number(result.lastInsertRowid);
        const imageStatement = writer.prepare(
          `
            INSERT INTO post_images (
              post_id, image_path, thumbnail_path, width, height,
              position, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `,
        );
        savedImages.forEach((image, position) => {
          imageStatement.run(
            newPostId,
            image.imagePath,
            image.thumbnailPath,
            image.width,
            image.height,
            position,
            now,
          );
        });
        return newPostId;
      });

      const post = loadPost(db, postId, currentAuth.user.id);
      invalidateFeed();
      realtime.broadcast("post-created", { post });
      sendJson(res, 201, { post });
    } catch (error) {
      await cleanupSavedImages(savedImages);
      throw error;
    }
  }

  function ensurePublicPost(postId) {
    const post = db.get("SELECT id FROM posts WHERE id = ? AND is_public = 1", [
      postId,
    ]);
    if (!post) throw new HttpError(404, "帖子不存在", "POST_NOT_FOUND");
    return post;
  }

  async function handleLike(req, res, postId, auth) {
    if (req.method !== "POST") {
      throw new HttpError(405, "不支持的请求方法", "METHOD_NOT_ALLOWED");
    }
    const currentAuth = requireUser(req, db, config);
    requireCsrf(req, currentAuth);
    ensurePublicPost(postId);
    enforceRateLimit(
      limiter,
      rateLimitKey(req, config, `like:${currentAuth.user.id}`),
      40,
      60 * 1000,
    );
    const body = await readJson(req, 8 * 1024);
    if (typeof body.liked !== "boolean") {
      throw new HttpError(400, "点赞状态不正确", "INVALID_LIKE_STATE");
    }

    const result = db.transaction((writer) => {
      const existing = writer
        .prepare("SELECT 1 AS liked FROM likes WHERE post_id = ? AND user_id = ?")
        .get(postId, currentAuth.user.id);
      let changed = false;

      if (body.liked && !existing) {
        writer
          .prepare(
            "INSERT INTO likes (post_id, user_id, created_at) VALUES (?, ?, ?)",
          )
          .run(postId, currentAuth.user.id, Date.now());
        writer
          .prepare("UPDATE posts SET like_count = like_count + 1 WHERE id = ?")
          .run(postId);
        changed = true;
      } else if (!body.liked && existing) {
        writer
          .prepare("DELETE FROM likes WHERE post_id = ? AND user_id = ?")
          .run(postId, currentAuth.user.id);
        writer
          .prepare(
            "UPDATE posts SET like_count = MAX(like_count - 1, 0) WHERE id = ?",
          )
          .run(postId);
        changed = true;
      }

      const row = writer
        .prepare("SELECT like_count FROM posts WHERE id = ?")
        .get(postId);
      return { changed, likeCount: Number(row.like_count) };
    });

    if (result.changed) {
      invalidateFeed();
      realtime.broadcast("post-liked", {
        postId,
        userId: currentAuth.user.id,
        liked: body.liked,
        likeCount: result.likeCount,
      });
    }
    sendJson(res, 200, {
      liked: body.liked,
      likeCount: result.likeCount,
      changed: result.changed,
    });
  }

  async function handleComments(req, res, url, postId, auth) {
    ensurePublicPost(postId);
    if (req.method === "GET") {
      const limit = clampInteger(
        url.searchParams.get("limit"),
        config.commentPageSize,
        1,
        config.commentPageSize,
      );
      const beforeRaw = url.searchParams.get("beforeId");
      const beforeId = beforeRaw ? Number.parseInt(beforeRaw, 10) : null;
      if (beforeRaw && (!Number.isSafeInteger(beforeId) || beforeId < 1)) {
        throw new HttpError(400, "评论游标不正确", "INVALID_COMMENT_CURSOR");
      }

      let sql = `
        SELECT
          c.id, c.post_id, c.user_id, c.body, c.created_at,
          u.username, u.avatar_seed
        FROM comments c
        JOIN users u ON u.id = c.user_id
        WHERE c.post_id = ?
      `;
      const params = [postId];
      if (beforeId) {
        sql += " AND c.id < ?";
        params.push(beforeId);
      }
      sql += " ORDER BY c.id DESC LIMIT ?";
      params.push(limit + 1);
      let rows = db.all(sql, params);
      const hasMore = rows.length > limit;
      rows = rows.slice(0, limit).reverse();

      sendJson(res, 200, {
        comments: rows.map(serializeComment),
        hasMore,
        nextBeforeId: hasMore && rows.length ? rows[0].id : null,
      });
      return;
    }

    if (req.method !== "POST") {
      throw new HttpError(405, "不支持的请求方法", "METHOD_NOT_ALLOWED");
    }

    const currentAuth = requireUser(req, db, config);
    requireCsrf(req, currentAuth);
    enforceRateLimit(
      limiter,
      rateLimitKey(req, config, `comment:${currentAuth.user.id}`),
      12,
      60 * 1000,
    );
    const body = await readJson(req, 32 * 1024);
    const commentBody = validateComment(body.body);
    const clientId =
      validateClientId(body.clientId) || `server-${crypto.randomUUID()}`;

    const previous = db.get(
      `
        SELECT
          c.id, c.post_id, c.user_id, c.body, c.created_at,
          u.username, u.avatar_seed
        FROM comments c
        JOIN users u ON u.id = c.user_id
        WHERE c.user_id = ? AND c.client_id = ?
      `,
      [currentAuth.user.id, clientId],
    );
    if (previous) {
      sendJson(res, 200, {
        comment: serializeComment(previous),
        commentCount: Number(
          db.get("SELECT comment_count FROM posts WHERE id = ?", [postId])
            .comment_count,
        ),
        deduplicated: true,
      });
      return;
    }

    const now = Date.now();
    const comment = db.transaction((writer) => {
      const result = writer
        .prepare(
          `
            INSERT INTO comments
              (post_id, user_id, client_id, body, created_at)
            VALUES (?, ?, ?, ?, ?)
          `,
        )
        .run(postId, currentAuth.user.id, clientId, commentBody, now);
      writer
        .prepare("UPDATE posts SET comment_count = comment_count + 1 WHERE id = ?")
        .run(postId);
      const row = writer
        .prepare(
          `
            SELECT
              c.id, c.post_id, c.user_id, c.body, c.created_at,
              u.username, u.avatar_seed
            FROM comments c
            JOIN users u ON u.id = c.user_id
            WHERE c.id = ?
          `,
        )
        .get(Number(result.lastInsertRowid));
      const post = writer
        .prepare("SELECT comment_count FROM posts WHERE id = ?")
        .get(postId);
      return {
        comment: serializeComment(row),
        commentCount: Number(post.comment_count),
      };
    });

    invalidateFeed();
    realtime.broadcast("comment-created", {
      postId,
      comment: comment.comment,
      commentCount: comment.commentCount,
    });
    sendJson(res, 201, comment);
  }

  async function handleApi(req, res, url, auth) {
    const { pathname } = url;
    if (pathname === "/api/health" && req.method === "GET") {
      db.get("SELECT 1 AS ok");
      sendJson(res, 200, {
        ok: true,
        onlineCount: realtime.onlineCount(),
        time: new Date().toISOString(),
      });
      return true;
    }

    if (pathname === "/api/events" && req.method === "GET") {
      realtime.connect(req, res, auth);
      return true;
    }

    if (await handleAuth(req, res, pathname)) return true;

    if (pathname === "/api/posts") {
      await handlePostsCollection(req, res, url, auth);
      return true;
    }

    const likeMatch = pathname.match(/^\/api\/posts\/(\d+)\/like$/);
    if (likeMatch) {
      await handleLike(req, res, parsePostId(likeMatch[1]), auth);
      return true;
    }

    const commentsMatch = pathname.match(/^\/api\/posts\/(\d+)\/comments$/);
    if (commentsMatch) {
      await handleComments(req, res, url, parsePostId(commentsMatch[1]), auth);
      return true;
    }

    const postDetailMatch = pathname.match(/^\/api\/posts\/(\d+)$/);
    if (postDetailMatch && req.method === "GET") {
      const post = loadPost(
        db,
        parsePostId(postDetailMatch[1]),
        auth ? auth.user.id : null,
      );
      if (!post) throw new HttpError(404, "帖子不存在", "POST_NOT_FOUND");
      sendJson(res, 200, { post });
      return true;
    }

    if (pathname.startsWith("/api/")) {
      throw new HttpError(404, "接口不存在", "NOT_FOUND");
    }
    return false;
  }

  const server = http.createServer((req, res) => {
    applySecurityHeaders(res, config);
    const handle = async () => {
      const url = new URL(
        req.url || "/",
        `${req.socket.encrypted ? "https" : "http"}://${req.headers.host || "localhost"}`,
      );
      const unsafe =
        req.method === "POST" ||
        req.method === "PUT" ||
        req.method === "PATCH" ||
        req.method === "DELETE";
      if (unsafe && !getBearerToken(req)) assertSafeMutation(req, config);

      const auth = getAuthContext(req, db, config);
      if (url.pathname.startsWith("/api/")) {
        const handled = await handleApi(req, res, url, auth);
        if (!handled) throw new HttpError(404, "接口不存在", "NOT_FOUND");
        return;
      }
      await serveStatic(req, res, url.pathname, config);
    };

    handle().catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (!(error instanceof HttpError) && !config.isTest) {
        console.error(error);
      }
      sendError(res, error);
    });
  });

  server.on("upgrade", (req, socket) => {
    try {
      const url = new URL(
        req.url || "/",
        `${req.socket.encrypted ? "https" : "http"}://${req.headers.host || "localhost"}`,
      );
      if (url.pathname !== "/api/ws") {
        rejectUpgrade(socket, 404, "Not Found");
        return;
      }
      const auth = getAuthContext(req, db, config);
      realtime.connectWebSocket(req, socket, auth);
    } catch {
      rejectUpgrade(socket, 400, "Bad Request");
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 65_000;
  server.on("clientError", (error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  const cleanupTimer = setInterval(() => {
    db.cleanupExpiredSessions();
  }, 60 * 60 * 1000);
  cleanupTimer.unref();

  async function close() {
    clearInterval(cleanupTimer);
    limiter.cleanup();
    realtime.close();
    if (server.listening) {
      await new Promise((resolve) => server.close(resolve));
    }
    db.close();
  }

  return {
    close,
    config,
    db,
    realtime,
    server,
  };
}

module.exports = {
  createApplication,
  loadPost,
};

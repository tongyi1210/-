"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const zlib = require("node:zlib");

const baseConfig = require("../server/config");
const { createApplication } = require("../server/app");

class ApiClient {
  constructor(baseUrl) {
    this.baseUrl = baseUrl;
    this.cookies = new Map();
    this.csrfToken = null;
    this.accessToken = null;
  }

  cookieHeader() {
    return Array.from(this.cookies, ([name, value]) => `${name}=${value}`).join(
      "; ",
    );
  }

  absorbCookies(response) {
    const setCookies =
      typeof response.headers.getSetCookie === "function"
        ? response.headers.getSetCookie()
        : [response.headers.get("set-cookie")].filter(Boolean);

    for (const rawCookie of setCookies) {
      const pair = rawCookie.split(";", 1)[0];
      const separator = pair.indexOf("=");
      if (separator < 1) continue;
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (!value || /max-age=0/i.test(rawCookie)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return setCookies;
  }

  async request(
    pathname,
    { method = "GET", body, headers = {}, csrf = true } = {},
  ) {
    const requestHeaders = { ...headers };
    const cookie = this.cookieHeader();
    if (cookie) requestHeaders.cookie = cookie;
    if (this.accessToken) {
      requestHeaders.authorization = `Bearer ${this.accessToken}`;
    }
    if (body !== undefined) requestHeaders["content-type"] = "application/json";
    if (
      csrf &&
      this.csrfToken &&
      method !== "GET" &&
      method !== "HEAD" &&
      !requestHeaders["x-csrf-token"]
    ) {
      requestHeaders["x-csrf-token"] = this.csrfToken;
    }

    const response = await fetch(`${this.baseUrl}${pathname}`, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookies = this.absorbCookies(response);
    const text = await response.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    return { data, response, setCookies, text };
  }
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuffer = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, checksum]);
}

function createPng(width = 48, height = 48) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;

  const rowSize = width * 4 + 1;
  const pixels = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * rowSize;
    pixels[row] = 0;
    for (let x = 0; x < width; x += 1) {
      const offset = row + 1 + x * 4;
      pixels[offset] = 35 + Math.floor((x / width) * 30);
      pixels[offset + 1] = 95 + Math.floor((y / height) * 35);
      pixels[offset + 2] = 76;
      pixels[offset + 3] = 255;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", zlib.deflateSync(pixels)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function pngDataUrl(buffer) {
  return `data:image/png;base64,${buffer.toString("base64")}`;
}

async function waitFor(predicate, timeoutMs = 2500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const result = await predicate();
    if (result) return result;
    await new Promise((resolve) => setTimeout(resolve, 30));
  }
  throw new Error("Timed out waiting for condition");
}

async function openEventStream(baseUrl) {
  const controller = new AbortController();
  const response = await fetch(`${baseUrl}/api/events`, {
    signal: controller.signal,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  async function nextEvent(eventName, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary >= 0) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (block.startsWith(":")) continue;
        const event =
          block
            .split("\n")
            .find((line) => line.startsWith("event: "))
            ?.slice(7) || "message";
        const data = block
          .split("\n")
          .filter((line) => line.startsWith("data: "))
          .map((line) => line.slice(6))
          .join("\n");
        if (event === eventName) return JSON.parse(data);
        continue;
      }

      const remaining = Math.max(1, deadline - Date.now());
      const result = await Promise.race([
        reader.read(),
        new Promise((resolve) =>
          setTimeout(() => resolve({ timeout: true }), remaining),
        ),
      ]);
      if (result.timeout) break;
      if (result.done) throw new Error("Event stream ended unexpectedly");
      buffer += decoder.decode(result.value, { stream: true });
    }
    throw new Error(`Timed out waiting for SSE event: ${eventName}`);
  }

  async function close() {
    controller.abort();
    await reader.cancel().catch(() => {});
  }

  return { nextEvent, close };
}

function openWebSocketStream(url) {
  const socket = new WebSocket(url);
  const queue = [];
  let notify = null;

  socket.addEventListener("message", (event) => {
    let message;
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    queue.push(message);
    if (notify) {
      notify();
      notify = null;
    }
  });

  async function nextEvent(eventName, timeoutMs = 3000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const index = queue.findIndex((message) => message.event === eventName);
      if (index >= 0) {
        const [message] = queue.splice(index, 1);
        return message.data;
      }
      const remaining = Math.max(1, deadline - Date.now());
      await Promise.race([
        new Promise((resolve) => {
          notify = resolve;
        }),
        new Promise((resolve) => setTimeout(resolve, remaining)),
      ]);
    }
    throw new Error(`Timed out waiting for WebSocket event: ${eventName}`);
  }

  async function ready() {
    if (socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
  }

  async function close() {
    if (socket.readyState >= WebSocket.CLOSING) return;
    socket.close();
    await waitFor(() => socket.readyState === WebSocket.CLOSED);
  }

  return { close, nextEvent, ready, socket };
}

test("campus sharing API end-to-end", async (t) => {
  const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), "dongcai-test-"));
  const config = {
    ...baseConfig,
    nodeEnv: "test",
    isTest: true,
    seedDemo: false,
    dataDir: tempDir,
    databasePath: path.join(tempDir, "campus.test.db"),
    uploadDir: path.join(tempDir, "uploads"),
    host: "127.0.0.1",
    port: 0,
    trustProxy: false,
    cookieSecure: false,
    appOrigins: [],
    maxJsonBytes: 32 * 1024 * 1024,
  };

  await fs.mkdir(config.uploadDir, { recursive: true });
  const application = await createApplication(config);
  await new Promise((resolve) => application.server.listen(0, "127.0.0.1", resolve));
  const address = application.server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const alice = new ApiClient(baseUrl);
  const bob = new ApiClient(baseUrl);
  const guest = new ApiClient(baseUrl);

  t.after(async () => {
    await application.close();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  await t.test("serves health and public feed", async () => {
    const health = await guest.request("/api/health");
    assert.equal(health.response.status, 200);
    assert.equal(health.data.ok, true);
    assert.equal(health.data.onlineCount, 0);

    const feed = await guest.request("/api/posts?limit=10");
    assert.equal(feed.response.status, 200);
    assert.deepEqual(feed.data.posts, []);
    assert.equal(feed.data.hasMore, false);
  });

  await t.test("registers, remembers, logs in and logs out safely", async () => {
    const registered = await alice.request("/api/auth/register", {
      method: "POST",
      body: {
        username: "林小满",
        studentId: "20260001",
        password: "Campus@2026",
        remember: true,
      },
    });
    assert.equal(registered.response.status, 201);
    assert.equal(registered.data.user.username, "林小满");
    assert.ok(registered.data.csrfToken);
    assert.match(registered.setCookies.join(";"), /Max-Age=2592000/);
    assert.match(registered.setCookies.join(";"), /HttpOnly/);
    alice.csrfToken = registered.data.csrfToken;

    const me = await alice.request("/api/auth/me");
    assert.equal(me.data.user.studentId, undefined);
    assert.equal(me.data.user.username, "林小满");
    assert.equal(me.data.csrfToken, alice.csrfToken);

    const duplicate = await guest.request("/api/auth/register", {
      method: "POST",
      body: {
        username: "另一个名字",
        studentId: "20260001",
        password: "Campus@2026",
      },
    });
    assert.equal(duplicate.response.status, 409);
    assert.equal(duplicate.data.error.code, "STUDENT_ID_EXISTS");

    const noCsrf = await alice.request("/api/auth/logout", {
      method: "POST",
      csrf: false,
    });
    assert.equal(noCsrf.response.status, 403);
    assert.equal(noCsrf.data.error.code, "CSRF_REJECTED");

    const wrongPassword = await guest.request("/api/auth/login", {
      method: "POST",
      body: { studentId: "20260001", password: "wrong-password-1" },
    });
    assert.equal(wrongPassword.response.status, 401);

    const loggedOut = await alice.request("/api/auth/logout", {
      method: "POST",
    });
    assert.equal(loggedOut.response.status, 200);
    const anonymous = await alice.request("/api/auth/me");
    assert.equal(anonymous.data.user, null);

    const sessionLogin = await alice.request("/api/auth/login", {
      method: "POST",
      body: {
        studentId: "20260001",
        password: "Campus@2026",
        remember: false,
      },
    });
    assert.equal(sessionLogin.response.status, 200);
    assert.doesNotMatch(sessionLogin.setCookies.join(";"), /Max-Age=/);
    alice.csrfToken = sessionLogin.data.csrfToken;

    const rememberedLogin = await alice.request("/api/auth/login", {
      method: "POST",
      body: {
        studentId: "20260001",
        password: "Campus@2026",
        remember: true,
      },
    });
    assert.equal(rememberedLogin.response.status, 200);
    assert.match(rememberedLogin.setCookies.join(";"), /Max-Age=2592000/);
    alice.csrfToken = rememberedLogin.data.csrfToken;
  });

  await t.test("enforces authentication and CSRF on writes", async () => {
    const anonymousPost = await guest.request("/api/posts", {
      method: "POST",
      body: { title: "guest", body: "not allowed", clientId: "guest-post-01" },
    });
    assert.equal(anonymousPost.response.status, 401);

    const badCsrf = await alice.request("/api/posts", {
      method: "POST",
      headers: { "x-csrf-token": "invalid-token" },
      body: {
        title: "blocked",
        body: "not allowed",
        clientId: "csrf-post-01",
      },
    });
    assert.equal(badCsrf.response.status, 403);

    const badOrigin = await alice.request("/api/posts", {
      method: "POST",
      headers: { origin: "https://attacker.example" },
      body: {
        title: "blocked",
        body: "not allowed",
        clientId: "origin-post-01",
      },
    });
    assert.equal(badOrigin.response.status, 403);
  });

  await t.test("supports mini program bearer authentication", async () => {
    const login = await guest.request("/api/auth/login", {
      method: "POST",
      headers: { "x-client-type": "miniprogram" },
      body: {
        studentId: "20260001",
        password: "Campus@2026",
        remember: true,
      },
    });
    assert.equal(login.response.status, 200);
    assert.match(login.data.accessToken, /^[A-Za-z0-9_-]{32,}$/);
    assert.equal(login.data.tokenType, "Bearer");

    const mini = new ApiClient(baseUrl);
    mini.accessToken = login.data.accessToken;
    const me = await mini.request("/api/auth/me");
    assert.equal(me.response.status, 200);
    assert.equal(me.data.user.username, "林小满");

    const created = await mini.request("/api/posts", {
      method: "POST",
      csrf: false,
      headers: { origin: "https://servicewechat.com" },
      body: {
        title: "来自小程序",
        body: "Bearer 请求无需 CSRF Token，并允许微信客户端来源。",
        clientId: "mini-bearer-post-01",
      },
    });
    assert.equal(created.response.status, 201);
    assert.equal(created.data.post.title, "来自小程序");

    const logout = await mini.request("/api/auth/logout", {
      method: "POST",
      csrf: false,
    });
    assert.equal(logout.response.status, 200);
    const anonymous = await mini.request("/api/auth/me");
    assert.equal(anonymous.response.status, 200);
    assert.equal(anonymous.data.user, null);
  });

  let firstPost;
  let imagePost;
  let realtimePost;

  await t.test("creates idempotent posts and serves cursor pagination", async () => {
    firstPost = await alice.request("/api/posts", {
      method: "POST",
      body: {
        title: "深夜的校园",
        body: "文字会按原样展示：<script>alert(1)</script>",
        clientId: "alice-post-0001",
      },
    });
    assert.equal(firstPost.response.status, 201);
    assert.equal(
      firstPost.data.post.body,
      "文字会按原样展示：<script>alert(1)</script>",
    );

    const duplicate = await alice.request("/api/posts", {
      method: "POST",
      body: {
        title: "重复标题",
        body: "这次写入应被幂等去重",
        clientId: "alice-post-0001",
      },
    });
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.data.deduplicated, true);
    assert.equal(duplicate.data.post.id, firstPost.data.post.id);

    const png = createPng();
    imagePost = await alice.request("/api/posts", {
      method: "POST",
      body: {
        title: "",
        body: "一张经过服务端内容校验的图片。",
        clientId: "alice-image-0001",
        images: [
          {
            full: pngDataUrl(png),
            thumbnail: pngDataUrl(png),
          },
        ],
      },
    });
    assert.equal(imagePost.response.status, 201);
    assert.equal(imagePost.data.post.images.length, 1);
    assert.match(imagePost.data.post.images[0].url, /^\/uploads\/.+\.png$/);

    const firstPage = await alice.request("/api/posts?limit=1");
    assert.equal(firstPage.response.status, 200);
    assert.equal(firstPage.data.posts.length, 1);
    assert.equal(firstPage.data.hasMore, true);
    assert.ok(firstPage.data.nextCursor);

    const secondPage = await alice.request(
      `/api/posts?limit=1&cursor=${encodeURIComponent(firstPage.data.nextCursor)}`,
    );
    assert.equal(secondPage.response.status, 200);
    assert.equal(secondPage.data.posts.length, 1);
    assert.notEqual(secondPage.data.posts[0].id, firstPage.data.posts[0].id);

  });

  await t.test("rejects spoofed and malformed images", async () => {
    const spoofed = await alice.request("/api/posts", {
      method: "POST",
      body: {
        title: "",
        body: "伪造图片",
        clientId: "alice-fake-image",
        images: [
          {
            full: pngDataUrl(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16])),
            thumbnail: pngDataUrl(createPng()),
          },
        ],
      },
    });
    assert.equal(spoofed.response.status, 400);
    assert.equal(spoofed.data.error.code, "INVALID_IMAGE_CONTENT");
  });

  await t.test("deduplicates likes and comments", async () => {
    const postId = imagePost.data.post.id;
    const liked = await alice.request(`/api/posts/${postId}/like`, {
      method: "POST",
      body: { liked: true },
    });
    assert.equal(liked.response.status, 200);
    assert.equal(liked.data.changed, true);
    assert.equal(liked.data.likeCount, 1);

    const duplicateLike = await alice.request(`/api/posts/${postId}/like`, {
      method: "POST",
      body: { liked: true },
    });
    assert.equal(duplicateLike.data.changed, false);
    assert.equal(duplicateLike.data.likeCount, 1);

    const firstComment = await alice.request(`/api/posts/${postId}/comments`, {
      method: "POST",
      body: {
        body: "第一条评论",
        clientId: "alice-comment-001",
      },
    });
    assert.equal(firstComment.response.status, 201);
    assert.equal(firstComment.data.commentCount, 1);

    const duplicateComment = await alice.request(
      `/api/posts/${postId}/comments`,
      {
        method: "POST",
        body: {
          body: "不会被重复写入",
          clientId: "alice-comment-001",
        },
      },
    );
    assert.equal(duplicateComment.response.status, 200);
    assert.equal(duplicateComment.data.deduplicated, true);
    assert.equal(duplicateComment.data.comment.id, firstComment.data.comment.id);
    assert.equal(duplicateComment.data.commentCount, 1);

    const secondComment = await alice.request(
      `/api/posts/${postId}/comments`,
      {
        method: "POST",
        body: {
          body: "第二条评论",
          clientId: "alice-comment-002",
        },
      },
    );
    assert.equal(secondComment.data.commentCount, 2);

    const comments = await guest.request(
      `/api/posts/${postId}/comments?limit=100`,
    );
    assert.equal(comments.response.status, 200);
    assert.deepEqual(
      comments.data.comments.map((comment) => comment.body),
      ["第一条评论", "第二条评论"],
    );

    const unliked = await alice.request(`/api/posts/${postId}/like`, {
      method: "POST",
      body: { liked: false },
    });
    assert.equal(unliked.data.changed, true);
    assert.equal(unliked.data.likeCount, 0);
  });

  await t.test("syncs events and online presence with SSE", async () => {
    const stream = await openEventStream(baseUrl);
    const connected = await stream.nextEvent("connected");
    assert.equal(connected.onlineCount, 1);

    await waitFor(async () => {
      const health = await guest.request("/api/health");
      return health.data.onlineCount === 1;
    });

    realtimePost = await alice.request("/api/posts", {
      method: "POST",
      body: {
        title: "用于实时同步的新帖",
        body: "SSE 客户端应该立即收到这条内容。",
        clientId: "alice-realtime-01",
      },
    });
    assert.equal(realtimePost.response.status, 201);
    const postEvent = await stream.nextEvent("post-created");
    assert.equal(postEvent.post.id, realtimePost.data.post.id);
    assert.equal(postEvent.post.title, "用于实时同步的新帖");

    const postId = imagePost.data.post.id;
    const liked = await bob.request(`/api/posts/${postId}/like`, {
      method: "POST",
      body: { liked: true },
    });
    assert.equal(liked.response.status, 401);

    const bobRegistration = await bob.request("/api/auth/register", {
      method: "POST",
      body: {
        username: "夜航船",
        studentId: "20260002",
        password: "Campus@2026",
        remember: false,
      },
    });
    assert.equal(bobRegistration.response.status, 201);
    bob.csrfToken = bobRegistration.data.csrfToken;

    const bobLike = await bob.request(`/api/posts/${postId}/like`, {
      method: "POST",
      body: { liked: true },
    });
    assert.equal(bobLike.response.status, 200);
    const likeEvent = await stream.nextEvent("post-liked");
    assert.equal(likeEvent.postId, postId);
    assert.equal(likeEvent.likeCount, 1);

    const bobComment = await bob.request(`/api/posts/${postId}/comments`, {
      method: "POST",
      body: {
        body: "来自另一位在线同学的评论",
        clientId: "bob-comment-0001",
      },
    });
    assert.equal(bobComment.response.status, 201);
    const commentEvent = await stream.nextEvent("comment-created");
    assert.equal(commentEvent.postId, postId);
    assert.equal(commentEvent.comment.body, "来自另一位在线同学的评论");

    await stream.close();
    await waitFor(async () => {
      const health = await guest.request("/api/health");
      return health.data.onlineCount === 0;
    });
  });

  await t.test("syncs events and presence with WebSocket", async () => {
    const stream = openWebSocketStream(
      `${baseUrl.replace(/^http/, "ws")}/api/ws`,
    );
    await stream.ready();
    const connected = await stream.nextEvent("connected");
    assert.equal(connected.onlineCount, 1);

    await waitFor(async () => {
      const health = await guest.request("/api/health");
      return health.data.onlineCount === 1;
    });

    const post = await bob.request("/api/posts", {
      method: "POST",
      body: {
        title: "WebSocket 实时消息",
        body: "小程序 WebSocket 应收到这条新帖。",
        clientId: "alice-websocket-post-01",
      },
    });
    assert.equal(post.response.status, 201);
    const event = await stream.nextEvent("post-created");
    assert.equal(event.post.id, post.data.post.id);

    await stream.close();
    await waitFor(async () => {
      const health = await guest.request("/api/health");
      return health.data.onlineCount === 0;
    });
  });
});

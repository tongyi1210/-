"use strict";

const byId = (id) => document.getElementById(id);
const SVG_NS = "http://www.w3.org/2000/svg";

const state = {
  user: null,
  csrfToken: null,
  posts: new Map(),
  order: [],
  cursor: null,
  hasMore: true,
  loading: false,
  loadedOnce: false,
  authMode: "login",
  composerImages: [],
  processingImages: 0,
  publishing: false,
  eventSource: null,
};

const feed = byId("feed");
const feedStatus = byId("feedStatus");
const feedStatusText = byId("feedStatusText");
const feedRetry = byId("feedRetry");
const feedSentinel = byId("feedSentinel");
const loginButton = byId("loginButton");
const userMenu = byId("userMenu");
const userMenuButton = byId("userMenuButton");
const userDropdown = byId("userDropdown");
const logoutButton = byId("logoutButton");
const authDialog = byId("authDialog");
const composerDialog = byId("composerDialog");
const lightbox = byId("lightbox");
const lightboxImage = byId("lightboxImage");
const composerForm = byId("composerForm");
const postTitleInput = byId("postTitle");
const postBodyInput = byId("postBody");
const bodyCounter = byId("bodyCounter");
const composerImages = byId("composerImages");
const composerError = byId("composerError");
const imageInput = byId("imageInput");
const addImageButton = byId("addImageButton");
const imageLimit = byId("imageLimit");
const publishButton = byId("publishButton");
const toastRegion = byId("toastRegion");
const backToTop = byId("backToTop");

const loginForm = byId("loginForm");
const registerForm = byId("registerForm");
const loginError = byId("loginError");
const registerError = byId("registerError");
const authTitle = byId("authTitle");
const authSubtitle = byId("authSubtitle");

let scrollFrame = 0;

function createIcon(name, className = "icon") {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", className);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(SVG_NS, "use");
  use.setAttribute("href", `#icon-${name}`);
  svg.append(use);
  return svg;
}

function createAvatar(user, className = "avatar") {
  const avatar = document.createElement("span");
  avatar.className = className;
  avatar.textContent = user.avatar?.initial || Array.from(user.username || "冬")[0];
  avatar.style.setProperty("--avatar-hue", String(user.avatar?.hue ?? 160));
  avatar.setAttribute("aria-label", `${user.username}的头像`);
  return avatar;
}

function relativeTime(value) {
  const date = new Date(value);
  const diff = Math.max(0, Date.now() - date.getTime());
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return `昨天 ${formatClock(date)}`;
  if (date.getFullYear() === new Date().getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${formatClock(date)}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function formatClock(date) {
  return `${String(date.getHours()).padStart(2, "0")}:${String(
    date.getMinutes(),
  ).padStart(2, "0")}`;
}

function updateRelativeTimes(root = document) {
  for (const element of root.querySelectorAll("time[data-time]")) {
    element.textContent = relativeTime(element.dataset.time);
  }
}

function setDateTime(element, isoTime) {
  element.dataset.time = isoTime;
  element.dateTime = isoTime;
  element.textContent = relativeTime(isoTime);
}

function createClientId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  const random = new Uint8Array(16);
  globalThis.crypto.getRandomValues(random);
  return Array.from(random, (value) => value.toString(16).padStart(2, "0")).join(
    "",
  );
}

function showToast(message, type = "info", duration = 3400) {
  const toast = document.createElement("div");
  toast.className = `toast is-${type}`;
  toast.append(
    createIcon(type === "error" ? "alert" : "spark", "icon"),
    document.createTextNode(message),
  );
  toastRegion.append(toast);
  window.setTimeout(() => {
    toast.classList.add("is-leaving");
    window.setTimeout(() => toast.remove(), 190);
  }, duration);
}

async function api(path, options = {}) {
  const method = options.method || "GET";
  const headers = {
    Accept: "application/json",
    ...(options.headers || {}),
  };
  const request = {
    method,
    headers,
    credentials: "same-origin",
  };

  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    request.body = JSON.stringify(options.body);
  }
  if (method !== "GET" && method !== "HEAD" && state.csrfToken) {
    headers["X-CSRF-Token"] = state.csrfToken;
  }

  const response = await fetch(path, request);
  let payload = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const error = new Error(
      payload?.error?.message || `请求失败（${response.status}）`,
    );
    error.status = response.status;
    error.code = payload?.error?.code || "REQUEST_FAILED";
    error.details = payload?.error?.details;
    throw error;
  }
  return payload;
}

function setButtonLoading(button, loading) {
  if (!button) return;
  button.classList.toggle("is-loading", loading);
  button.disabled = loading;
}

function showFormError(element, message) {
  element.textContent = message;
  element.hidden = false;
}

function clearFormError(element) {
  element.textContent = "";
  element.hidden = true;
}

function updateOnlineCount(count) {
  const safeCount = Number.isFinite(count) ? count : 0;
  for (const element of document.querySelectorAll("[data-online-count]")) {
    element.textContent = String(safeCount);
  }
  const onlinePill = document.querySelector(".online-pill");
  if (onlinePill) onlinePill.dataset.count = String(safeCount);
}

function setLiveState(mode) {
  const liveState = byId("liveState");
  const liveText = byId("liveText");
  liveState.classList.toggle("is-live", mode === "live");
  liveText.textContent = mode === "live" ? "实时同步" : "正在重连";
}

function applyAvatar(element, user) {
  if (!element) return;
  element.textContent = user.avatar.initial;
  element.style.setProperty("--avatar-hue", String(user.avatar.hue));
  element.setAttribute("aria-label", `${user.username}的头像`);
}

function setAuthState(user, csrfToken) {
  state.user = user;
  state.csrfToken = csrfToken;
  loginButton.hidden = Boolean(user);
  userMenu.hidden = !user;

  if (user) {
    byId("headerUsername").textContent = user.username;
    byId("dropdownUsername").textContent = user.username;
    applyAvatar(byId("headerAvatar"), user);
    applyAvatar(byId("dropdownAvatar"), user);
    applyAvatar(byId("composerAvatar"), user);
    byId("composerUsername").textContent = user.username;
  } else {
    closeUserMenu();
  }
}

function closeUserMenu() {
  userDropdown.hidden = true;
  userMenuButton.setAttribute("aria-expanded", "false");
}

function toggleUserMenu() {
  const willOpen = userDropdown.hidden;
  userDropdown.hidden = !willOpen;
  userMenuButton.setAttribute("aria-expanded", String(willOpen));
}

function openAuth(view = "login") {
  clearFormError(loginError);
  clearFormError(registerError);
  switchAuthView(view);
  if (!authDialog.open) authDialog.showModal();
  window.setTimeout(() => {
    const input =
      view === "register"
        ? byId("registerUsername")
        : byId("loginStudentId");
    input.focus();
  }, 60);
}

function switchAuthView(view) {
  state.authMode = view;
  const login = view === "login";
  loginForm.hidden = !login;
  registerForm.hidden = login;
  byId("loginTab").classList.toggle("is-active", login);
  byId("registerTab").classList.toggle("is-active", !login);
  byId("loginTab").setAttribute("aria-selected", String(login));
  byId("registerTab").setAttribute("aria-selected", String(!login));
  authTitle.textContent = login ? "回到冬菜集" : "加入冬菜集";
  authSubtitle.textContent = login
    ? "登录后，继续参与校园里的此刻。"
    : "用一个名字，留下你在校园里的声音。";
  clearFormError(loginError);
  clearFormError(registerError);
}

function closeDialog(dialog) {
  if (dialog?.open) dialog.close();
}

function openComposer() {
  if (!state.user) {
    openAuth("login");
    showToast("登录后就可以发布分享", "info");
    return;
  }
  applyAvatar(byId("composerAvatar"), state.user);
  byId("composerUsername").textContent = state.user.username;
  clearFormError(composerError);
  updateBodyCounter();
  renderComposerImages();
  if (!composerDialog.open) composerDialog.showModal();
  window.setTimeout(() => postBodyInput.focus(), 80);
}

function updateBodyCounter() {
  bodyCounter.textContent = `${Array.from(postBodyInput.value).length} / 8000`;
  postBodyInput.style.height = "auto";
  postBodyInput.style.height = `${Math.min(
    Math.max(postBodyInput.scrollHeight, 150),
    360,
  )}px`;
}

function createCommentElement(comment) {
  const item = document.createElement("div");
  item.className = "comment-item";
  item.dataset.commentId = String(comment.id);
  item.append(createAvatar(comment.author, "avatar"));

  const content = document.createElement("div");
  content.className = "comment-content";
  const meta = document.createElement("div");
  meta.className = "comment-meta";
  const author = document.createElement("strong");
  author.textContent = comment.author.username;
  const time = document.createElement("time");
  setDateTime(time, comment.createdAt);
  meta.append(author, time);

  const body = document.createElement("p");
  body.className = "comment-body";
  body.textContent = comment.body;
  content.append(meta, body);
  item.append(content);
  return item;
}

function renderComments(container, comments) {
  container.replaceChildren();
  for (const comment of comments) {
    container.append(createCommentElement(comment));
  }
}

function createShowCommentsButton(post, card) {
  const button = document.createElement("button");
  button.className = "show-comments-button";
  button.type = "button";
  button.textContent = `查看全部 ${post.commentCount} 条评论`;
  button.addEventListener("click", () => {
    card.querySelector(".comments-region").hidden = false;
    card.querySelector(".comment-button").setAttribute("aria-expanded", "true");
    loadFullComments(post, card);
  });
  return button;
}

function renderPreviewComments(post, card) {
  const region = card.querySelector(".comments-region");
  if (post._expanded) return;
  const list = card.querySelector(".comments-list");
  list.replaceChildren();
  const previews = post.commentsPreview || [];
  region.hidden = previews.length === 0 && post.commentCount === 0;

  for (const comment of previews) {
    list.append(createCommentElement(comment));
  }
  if (post.commentCount > previews.length) {
    list.append(createShowCommentsButton(post, card));
  }
}

function openLightbox(url, alt) {
  lightboxImage.src = url;
  lightboxImage.alt = alt;
  if (!lightbox.open) lightbox.showModal();
}

function renderPostImages(post, container) {
  container.replaceChildren();
  if (!post.images?.length) {
    container.hidden = true;
    return;
  }
  container.hidden = false;
  container.className = `post-images ${
    post.images.length === 1 ? "is-single" : "is-multiple"
  }`;

  post.images.forEach((image, index) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "image-frame";
    button.setAttribute(
      "aria-label",
      `查看${post.author.username}分享的第 ${index + 1} 张图片`,
    );
    if (post.images.length === 1 && image.width && image.height) {
      const ratio = Math.min(1.9, Math.max(0.82, image.width / image.height));
      button.style.aspectRatio = String(ratio);
    }

    const img = document.createElement("img");
    img.src = image.thumbnailUrl;
    img.alt = "";
    img.loading = "lazy";
    img.decoding = "async";
    img.addEventListener("load", () => button.classList.add("is-loaded"));
    img.addEventListener("error", () => button.classList.add("is-error"));
    button.addEventListener("click", () =>
      openLightbox(image.url, `${post.author.username}分享的图片`),
    );
    button.append(img);
    container.append(button);
  });
}

function createPostCard(post) {
  const article = document.createElement("article");
  article.className = "post-card";
  article.dataset.postId = String(post.id);
  article.innerHTML = `
    <header class="post-header">
      <div class="post-author">
        <span class="avatar"></span>
        <div class="post-author-copy">
          <span class="post-author-name"></span>
          <time class="post-time" data-time=""></time>
        </div>
      </div>
    </header>
    <div class="post-copy">
      <h3 class="post-title"></h3>
      <p class="post-body"></p>
    </div>
    <div class="post-images"></div>
    <footer class="post-actions">
      <button class="action-button like-button" type="button" aria-pressed="false" aria-label="点赞">
        <svg class="icon" aria-hidden="true"><use href="#icon-heart"></use></svg>
        <span class="like-count">0</span>
      </button>
      <button class="action-button comment-button" type="button" aria-expanded="false" aria-label="查看评论">
        <svg class="icon" aria-hidden="true"><use href="#icon-message"></use></svg>
        <span class="comment-count">0</span>
      </button>
    </footer>
    <section class="comments-region" hidden>
      <div class="comments-list"></div>
      <button class="earlier-comments" type="button" hidden>查看更早评论</button>
      <button class="comment-login-prompt" type="button" hidden>登录后参与讨论</button>
      <form class="comment-form">
        <input class="comment-input" type="text" maxlength="500" placeholder="写下你的回应…" aria-label="评论内容">
        <button class="comment-submit" type="submit" aria-label="发送评论">
          <svg class="icon" aria-hidden="true"><use href="#icon-send"></use></svg>
        </button>
      </form>
    </section>
  `;

  const avatar = article.querySelector(".post-author .avatar");
  avatar.textContent = post.author.avatar.initial;
  avatar.style.setProperty("--avatar-hue", String(post.author.avatar.hue));
  avatar.setAttribute("aria-label", `${post.author.username}的头像`);
  article.querySelector(".post-author-name").textContent = post.author.username;
  setDateTime(article.querySelector(".post-time"), post.createdAt);

  const title = article.querySelector(".post-title");
  title.textContent = post.title;
  title.hidden = !post.title;
  const body = article.querySelector(".post-body");
  body.textContent = post.body;
  body.hidden = !post.body;
  article.querySelector(".post-copy").hidden = !post.title && !post.body;

  renderPostImages(post, article.querySelector(".post-images"));
  syncCard(post, article);

  const likeButton = article.querySelector(".like-button");
  likeButton.addEventListener("click", () => handleLike(post, likeButton));

  const commentButton = article.querySelector(".comment-button");
  commentButton.addEventListener("click", () => {
    const region = article.querySelector(".comments-region");
    const willOpen = region.hidden;
    region.hidden = !willOpen;
    commentButton.setAttribute("aria-expanded", String(willOpen));
    post._expanded = willOpen;
    if (willOpen) loadFullComments(post, article);
  });

  const loginPrompt = article.querySelector(".comment-login-prompt");
  loginPrompt.addEventListener("click", () => openAuth("login"));

  const earlierComments = article.querySelector(".earlier-comments");
  earlierComments.addEventListener("click", () =>
    loadEarlierComments(post, article),
  );

  const commentForm = article.querySelector(".comment-form");
  commentForm.addEventListener("submit", (event) =>
    submitComment(event, post, article),
  );

  renderPreviewComments(post, article);
  return article;
}

function syncCommentForm(post, card) {
  const form = card.querySelector(".comment-form");
  const prompt = card.querySelector(".comment-login-prompt");
  form.hidden = !state.user;
  prompt.hidden = Boolean(state.user);
}

function syncCard(post, card = document.querySelector(`[data-post-id="${post.id}"]`)) {
  if (!card) return;
  const likeButton = card.querySelector(".like-button");
  likeButton.classList.toggle("is-liked", Boolean(post.likedByMe));
  likeButton.setAttribute("aria-pressed", String(Boolean(post.likedByMe)));
  likeButton.querySelector(".like-count").textContent = String(post.likeCount);
  likeButton.setAttribute(
    "aria-label",
    post.likedByMe ? "取消点赞" : "点赞",
  );
  card.querySelector(".comment-count").textContent = String(post.commentCount);
  syncCommentForm(post, card);

  if (!post._expanded) {
    renderPreviewComments(post, card);
  } else {
    const earlier = card.querySelector(".earlier-comments");
    earlier.hidden = !post._commentsHasMore;
  }
}

async function handleLike(post, button) {
  if (!state.user) {
    openAuth("login");
    return;
  }
  if (button.disabled) return;

  const desired = !post.likedByMe;
  button.disabled = true;
  try {
    const data = await api(`/api/posts/${post.id}/like`, {
      method: "POST",
      body: { liked: desired },
    });
    post.likedByMe = data.liked;
    post.likeCount = data.likeCount;
    syncCard(post);
    button.classList.remove("is-bumping");
    void button.offsetWidth;
    button.classList.add("is-bumping");
  } catch (error) {
    if (error.status === 401) openAuth("login");
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function mergeComments(target, incoming, append = true) {
  const map = new Map(target.map((comment) => [comment.id, comment]));
  for (const comment of incoming) map.set(comment.id, comment);
  const merged = Array.from(map.values()).sort((a, b) => a.id - b.id);
  return append ? merged : merged;
}

async function loadFullComments(post, card) {
  if (post._commentsLoading) return;
  if (post._commentsLoaded) {
    renderComments(
      card.querySelector(".comments-list"),
      post._comments || [],
    );
    return;
  }

  post._commentsLoading = true;
  const list = card.querySelector(".comments-list");
  if (!list.children.length) {
    const loading = document.createElement("div");
    loading.className = "comments-loading";
    loading.textContent = "正在加载评论…";
    list.append(loading);
  }

  try {
    const data = await api(`/api/posts/${post.id}/comments?limit=100`);
    post._comments = data.comments;
    post._commentsHasMore = data.hasMore;
    post._commentsBeforeId = data.nextBeforeId;
    post._commentsLoaded = true;
    const listElement = card.querySelector(".comments-list");
    listElement.replaceChildren();
    for (const comment of post._comments) {
      listElement.append(createCommentElement(comment));
    }
    const earlier = card.querySelector(".earlier-comments");
    earlier.hidden = !post._commentsHasMore;
  } catch (error) {
    showToast(error.message, "error");
    if (!list.querySelector(".comment-item")) list.replaceChildren();
  } finally {
    post._commentsLoading = false;
  }
}

async function loadEarlierComments(post, card) {
  if (!post._commentsBeforeId || post._commentsLoadingEarlier) return;
  post._commentsLoadingEarlier = true;
  const button = card.querySelector(".earlier-comments");
  button.disabled = true;
  try {
    const data = await api(
      `/api/posts/${post.id}/comments?limit=100&beforeId=${post._commentsBeforeId}`,
    );
    post._comments = mergeComments(post._comments || [], data.comments);
    post._commentsHasMore = data.hasMore;
    post._commentsBeforeId = data.nextBeforeId;
    renderComments(card.querySelector(".comments-list"), post._comments);
    button.hidden = !post._commentsHasMore;
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
    post._commentsLoadingEarlier = false;
  }
}

async function submitComment(event, post, card) {
  event.preventDefault();
  if (!state.user) {
    openAuth("login");
    return;
  }

  const form = event.currentTarget;
  const input = form.querySelector(".comment-input");
  const body = input.value.trim();
  if (!body) {
    input.focus();
    return;
  }

  const button = form.querySelector(".comment-submit");
  if (button.disabled) return;
  button.disabled = true;

  try {
    const data = await api(`/api/posts/${post.id}/comments`, {
      method: "POST",
      body: {
        body,
        clientId: createClientId(),
      },
    });
    input.value = "";
    applyCommentEvent(post, data.comment, data.commentCount);
    if (post._expanded && post._commentsLoaded) {
      renderComments(card.querySelector(".comments-list"), post._comments || []);
    }
  } catch (error) {
    if (error.status === 401) openAuth("login");
    showToast(error.message, "error");
  } finally {
    button.disabled = false;
  }
}

function applyCommentEvent(post, comment, commentCount) {
  post.commentCount = commentCount;
  post.commentsPreview = mergeComments(
    post.commentsPreview || [],
    [comment],
  ).slice(-3);

  if (post._commentsLoaded) {
    post._comments = mergeComments(post._comments || [], [comment]);
  }
  syncCard(post);

  if (post._expanded && post._commentsLoaded) {
    const card = document.querySelector(`[data-post-id="${post.id}"]`);
    if (card) {
      renderComments(
        card.querySelector(".comments-list"),
        post._comments || [],
      );
    }
  }
}

function prependPost(post, animate = false) {
  if (state.posts.has(post.id)) {
    syncCard(state.posts.get(post.id));
    return document.querySelector(`[data-post-id="${post.id}"]`);
  }
  state.posts.set(post.id, post);
  state.order.unshift(post.id);
  const card = createPostCard(post);
  if (animate) {
    card.classList.add("is-entering");
    card.addEventListener(
      "animationend",
      () => card.classList.remove("is-entering"),
      { once: true },
    );
  }
  feed.prepend(card);
  removeEmptyState();
  return card;
}

function appendPost(post) {
  if (state.posts.has(post.id)) return;
  state.posts.set(post.id, post);
  state.order.push(post.id);
  feed.append(createPostCard(post));
}

function renderAllPosts(posts) {
  state.posts.clear();
  state.order = [];
  const fragment = document.createDocumentFragment();
  for (const post of posts) {
    state.posts.set(post.id, post);
    state.order.push(post.id);
    fragment.append(createPostCard(post));
  }
  feed.replaceChildren(fragment);
  removeEmptyState();
  if (!posts.length) showEmptyState();
  updateRelativeTimes(feed);
}

function removeEmptyState() {
  feed.querySelector(".empty-state")?.remove();
}

function showEmptyState() {
  const empty = document.createElement("div");
  empty.className = "empty-state";
  empty.innerHTML = `
    <span class="empty-state-icon">
      <svg class="icon" aria-hidden="true"><use href="#icon-spark"></use></svg>
    </span>
    <h3>这里还很安静</h3>
    <p>成为第一个留下此刻的人。</p>
  `;
  feed.append(empty);
}

function showFeedError(message) {
  feedStatus.hidden = false;
  feedStatus.classList.add("is-error");
  feedStatusText.textContent = message || "暂时没有加载出来";
  feedRetry.hidden = false;
}

function hideFeedStatus() {
  feedStatus.hidden = true;
  feedStatus.classList.remove("is-error");
  feedRetry.hidden = true;
}

async function loadFeed({ reset = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  feed.setAttribute("aria-busy", "true");
  hideFeedStatus();

  const path = reset
    ? "/api/posts?limit=10"
    : `/api/posts?limit=10${state.cursor ? `&cursor=${encodeURIComponent(state.cursor)}` : ""}`;
  try {
    const data = await api(path);
    if (reset) {
      state.cursor = data.nextCursor;
      state.hasMore = data.hasMore;
      state.loadedOnce = true;
      renderAllPosts(data.posts);
    } else {
      for (const post of data.posts) appendPost(post);
      state.cursor = data.nextCursor;
      state.hasMore = data.hasMore;
      if (!data.posts.length && !state.posts.size) showEmptyState();
    }
    removeEmptyState();
    if (!state.posts.size) showEmptyState();
    if (!state.hasMore && state.posts.size) {
      feedStatus.hidden = false;
      feedStatus.classList.remove("is-error");
      feedStatusText.textContent = "已经看见此刻的全部分享";
      feedRetry.hidden = true;
    }
  } catch (error) {
    if (error.status === 401) {
      setAuthState(null, null);
    }
    showFeedError(error.message);
    if (!state.loadedOnce) feed.replaceChildren();
  } finally {
    state.loading = false;
    feed.setAttribute("aria-busy", "false");
  }
}

async function refreshFeedQuietly() {
  try {
    const data = await api("/api/posts?limit=10");
    state.cursor = data.nextCursor;
    state.hasMore = data.hasMore;
    state.loadedOnce = true;
    renderAllPosts(data.posts);
    hideFeedStatus();
    if (!state.hasMore && state.posts.size) {
      feedStatus.hidden = false;
      feedStatusText.textContent = "已经看见此刻的全部分享";
    }
  } catch (error) {
    showToast(error.message, "error");
  }
}

async function login(event) {
  event.preventDefault();
  clearFormError(loginError);
  const studentId = byId("loginStudentId").value.trim();
  const password = byId("loginPassword").value;
  if (!studentId || !password) {
    showFormError(loginError, "请填写冬菜号和密码");
    return;
  }

  const button = loginForm.querySelector(".form-submit");
  setButtonLoading(button, true);
  try {
    const data = await api("/api/auth/login", {
      method: "POST",
      body: {
        studentId,
        password,
        remember: byId("loginRemember").checked,
      },
    });
    setAuthState(data.user, data.csrfToken);
    closeDialog(authDialog);
    loginForm.reset();
    byId("loginRemember").checked = true;
    showToast(`欢迎回来，${data.user.username}`, "success");
    await refreshFeedQuietly();
  } catch (error) {
    showFormError(loginError, error.message);
  } finally {
    setButtonLoading(button, false);
  }
}

async function register(event) {
  event.preventDefault();
  clearFormError(registerError);
  const username = byId("registerUsername").value.trim();
  const studentId = byId("registerStudentId").value.trim();
  const password = byId("registerPassword").value;
  if (!username || !studentId || !password) {
    showFormError(registerError, "请完整填写注册信息");
    return;
  }

  const button = registerForm.querySelector(".form-submit");
  setButtonLoading(button, true);
  try {
    const data = await api("/api/auth/register", {
      method: "POST",
      body: {
        username,
        studentId,
        password,
        remember: byId("registerRemember").checked,
      },
    });
    setAuthState(data.user, data.csrfToken);
    closeDialog(authDialog);
    registerForm.reset();
    byId("registerRemember").checked = true;
    showToast(`你好，${data.user.username}`, "success");
    await refreshFeedQuietly();
  } catch (error) {
    showFormError(registerError, error.message);
  } finally {
    setButtonLoading(button, false);
  }
}

async function logout() {
  if (!state.user) return;
  logoutButton.disabled = true;
  try {
    await api("/api/auth/logout", { method: "POST" });
    setAuthState(null, null);
    showToast("已安全退出", "success");
    await refreshFeedQuietly();
  } catch (error) {
    showToast(error.message, "error");
  } finally {
    logoutButton.disabled = false;
  }
}

function readFileAsImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("这张图片无法读取"));
    };
    image.src = url;
  });
}

function drawCompressedImage(image, maxEdge, quality, background) {
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = background;
  context.fillRect(0, 0, width, height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, width, height);
  return {
    dataUrl: canvas.toDataURL("image/jpeg", quality),
    width,
    height,
  };
}

async function compressImage(file) {
  if (!file.type.match(/^image\/(jpeg|png|webp)$/i)) {
    throw new Error("仅支持 JPEG、PNG 或 WebP 图片");
  }
  if (file.size > 20 * 1024 * 1024) {
    throw new Error("单张原图不能超过 20MB");
  }

  const { image, url } = await readFileAsImage(file);
  const sourceWidth = image.naturalWidth || image.width;
  const sourceHeight = image.naturalHeight || image.height;
  if (sourceWidth < 20 || sourceHeight < 20) {
    URL.revokeObjectURL(url);
    throw new Error("图片尺寸太小");
  }

  const full = drawCompressedImage(image, 1800, 0.82, "#fbfcf9");
  const thumbnail = drawCompressedImage(image, 680, 0.74, "#fbfcf9");
  return {
    id: createClientId(),
    previewUrl: url,
    full: full.dataUrl,
    thumbnail: thumbnail.dataUrl,
    width: full.width,
    height: full.height,
  };
}

async function addSelectedImages(files) {
  clearFormError(composerError);
  const available = 4 - state.composerImages.length;
  if (available <= 0) {
    showFormError(composerError, "每篇分享最多添加 4 张图片");
    return;
  }
  const selected = Array.from(files).slice(0, available);
  if (files.length > available) {
    showFormError(composerError, "每篇分享最多添加 4 张图片");
  }

  state.processingImages += selected.length;
  setButtonLoading(addImageButton, true);
  publishButton.disabled = true;
  try {
    for (const file of selected) {
      try {
        const compressed = await compressImage(file);
        state.composerImages.push(compressed);
        renderComposerImages();
      } catch (error) {
        showFormError(composerError, error.message);
      } finally {
        state.processingImages -= 1;
      }
    }
  } finally {
    if (state.processingImages <= 0) {
      state.processingImages = 0;
      setButtonLoading(addImageButton, false);
      publishButton.disabled = false;
    }
  }
}

function renderComposerImages() {
  composerImages.replaceChildren();
  composerImages.hidden = state.composerImages.length === 0;
  state.composerImages.forEach((image) => {
    const tile = document.createElement("div");
    tile.className = "composer-image";
    const preview = document.createElement("img");
    preview.src = image.previewUrl;
    preview.alt = "";
    const remove = document.createElement("button");
    remove.className = "remove-image";
    remove.type = "button";
    remove.setAttribute("aria-label", "移除图片");
    remove.append(createIcon("x", "icon"));
    remove.addEventListener("click", () => {
      URL.revokeObjectURL(image.previewUrl);
      state.composerImages = state.composerImages.filter(
        (item) => item.id !== image.id,
      );
      renderComposerImages();
    });
    tile.append(preview, remove);
    composerImages.append(tile);
  });
  imageLimit.textContent = `${state.composerImages.length} / 4`;
}

function resetComposer() {
  for (const image of state.composerImages) {
    URL.revokeObjectURL(image.previewUrl);
  }
  state.composerImages = [];
  postTitleInput.value = "";
  postBodyInput.value = "";
  imageInput.value = "";
  renderComposerImages();
  clearFormError(composerError);
  updateBodyCounter();
}

async function publishPost(event) {
  event.preventDefault();
  if (!state.user || state.publishing || state.processingImages > 0) return;
  clearFormError(composerError);

  const title = postTitleInput.value.trim();
  const body = postBodyInput.value.trim();
  if (!title && !body && state.composerImages.length === 0) {
    showFormError(composerError, "写点什么或添加一张图片吧");
    return;
  }

  state.publishing = true;
  setButtonLoading(publishButton, true);
  try {
    const data = await api("/api/posts", {
      method: "POST",
      body: {
        title,
        body,
        clientId: createClientId(),
        images: state.composerImages.map((image) => ({
          full: image.full,
          thumbnail: image.thumbnail,
        })),
      },
    });
    const card = prependPost(data.post, true);
    state.hasMore = true;
    closeDialog(composerDialog);
    resetComposer();
    showToast("分享已经出现在校园里", "success");
    window.setTimeout(() => {
      card?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 80);
  } catch (error) {
    if (error.status === 401) {
      closeDialog(composerDialog);
      openAuth("login");
    }
    showFormError(composerError, error.message);
  } finally {
    state.publishing = false;
    setButtonLoading(publishButton, false);
  }
}

function setupEventStream() {
  if (state.eventSource) state.eventSource.close();
  const source = new EventSource("/api/events");
  state.eventSource = source;

  source.addEventListener("open", () => setLiveState("live"));
  source.addEventListener("error", () => setLiveState("reconnecting"));
  source.addEventListener("connected", (event) => {
    const data = JSON.parse(event.data);
    updateOnlineCount(data.onlineCount);
    setLiveState("live");
  });
  source.addEventListener("presence", (event) => {
    const data = JSON.parse(event.data);
    updateOnlineCount(data.onlineCount);
  });
  source.addEventListener("post-created", (event) => {
    const { post } = JSON.parse(event.data);
    const card = prependPost(post, true);
    removeEmptyState();
    hideFeedStatus();
    if (post.author.id !== state.user?.id) {
      showToast(`${post.author.username}刚刚分享了新的此刻`);
    }
    if (card && window.scrollY < 100) {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  });
  source.addEventListener("post-liked", (event) => {
    const data = JSON.parse(event.data);
    const post = state.posts.get(data.postId);
    if (!post) return;
    post.likeCount = data.likeCount;
    if (state.user?.id === data.userId) post.likedByMe = data.liked;
    syncCard(post);
  });
  source.addEventListener("comment-created", (event) => {
    const data = JSON.parse(event.data);
    const post = state.posts.get(data.postId);
    if (!post) return;
    applyCommentEvent(post, data.comment, data.commentCount);
  });
}

async function initializeSession() {
  try {
    const data = await api("/api/auth/me");
    setAuthState(data.user, data.csrfToken);
  } catch (error) {
    setAuthState(null, null);
    showToast(error.message, "error");
  }
}

function setupDialogHandlers() {
  for (const button of document.querySelectorAll("[data-close-dialog]")) {
    button.addEventListener("click", () => {
      const dialog = byId(button.dataset.closeDialog);
      closeDialog(dialog);
    });
  }
  for (const dialog of document.querySelectorAll("dialog")) {
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeDialog(dialog);
    });
  }
  lightbox.addEventListener("close", () => {
    lightboxImage.removeAttribute("src");
    lightboxImage.alt = "";
  });
}

function setupComposer() {
  updateBodyCounter();
  postBodyInput.addEventListener("input", updateBodyCounter);
  byId("railCompose").addEventListener("click", openComposer);
  byId("desktopCompose").addEventListener("click", openComposer);
  byId("mobileCompose").addEventListener("click", openComposer);
  addImageButton.addEventListener("click", () => imageInput.click());
  imageInput.addEventListener("change", async () => {
    if (imageInput.files?.length) await addSelectedImages(imageInput.files);
    imageInput.value = "";
  });
  composerForm.addEventListener("submit", publishPost);
}

function setupAuth() {
  loginButton.addEventListener("click", () => openAuth("login"));
  byId("loginTab").addEventListener("click", () => switchAuthView("login"));
  byId("registerTab").addEventListener("click", () =>
    switchAuthView("register"),
  );
  loginForm.addEventListener("submit", login);
  registerForm.addEventListener("submit", register);
  userMenuButton.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleUserMenu();
  });
  logoutButton.addEventListener("click", logout);
  document.addEventListener("click", (event) => {
    if (!userMenu.contains(event.target)) closeUserMenu();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") closeUserMenu();
  });
}

function setupFeedInteractions() {
  feedRetry.addEventListener("click", () =>
    loadFeed({ reset: !state.loadedOnce }),
  );

  const observer = new IntersectionObserver(
    (entries) => {
      if (
        entries.some((entry) => entry.isIntersecting) &&
        state.hasMore &&
        !state.loading &&
        state.loadedOnce
      ) {
        loadFeed();
      }
    },
    { rootMargin: "650px 0px" },
  );
  observer.observe(feedSentinel);

  window.addEventListener(
    "scroll",
    () => {
      if (scrollFrame) return;
      scrollFrame = requestAnimationFrame(() => {
        scrollFrame = 0;
        backToTop.hidden = window.scrollY < 760;
      });
    },
    { passive: true },
  );
  backToTop.addEventListener("click", () =>
    window.scrollTo({ top: 0, behavior: "smooth" }),
  );
}

function setTodayDate() {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  });
  byId("todayDate").textContent = formatter.format(new Date());
}

async function initialize() {
  setTodayDate();
  setupDialogHandlers();
  setupAuth();
  setupComposer();
  setupFeedInteractions();
  setLiveState("reconnecting");
  await initializeSession();
  setupEventStream();
  await loadFeed({ reset: true });
  window.setInterval(() => updateRelativeTimes(), 60_000);
}

initialize().catch((error) => {
  console.error(error);
  showToast("页面初始化失败，请刷新后重试", "error");
});

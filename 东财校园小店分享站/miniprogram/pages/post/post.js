"use strict";

const api = require("../../services/api");
const { createClientId } = require("../../utils/client-id");
const {
  decorateComment,
  decoratePost,
  relativeTime,
} = require("../../utils/format");

const app = getApp();

Page({
  data: {
    authReady: false,
    user: null,
    post: null,
    comments: [],
    commentsHasMore: false,
    nextBeforeId: null,
    loading: true,
    loadingEarlier: false,
    loadError: "",
    commentBody: "",
    sendingComment: false,
    inputFocused: false,
  },

  onLoad(options) {
    this.postId = Number(options.id);
    this.commentClientId = "";
    this.commentClientBody = "";
    this._detailLoaded = false;
    this._detailLoading = false;
    this._timeTimer = setInterval(() => this.refreshRelativeTimes(), 60000);
    this.setData({
      authReady: app.globalData.authReady,
      user: app.globalData.user,
    });
    if (!Number.isSafeInteger(this.postId) || this.postId < 1) {
      this.setData({
        loading: false,
        loadError: "帖子编号不正确",
      });
      return;
    }
    if (this.data.authReady) {
      this.loadDetail();
    }
  },

  onShow() {
    this.setData({
      authReady: app.globalData.authReady,
      user: app.globalData.user,
    });
    if (
      app.globalData.authReady &&
      !this._detailLoaded &&
      !this._detailLoading
    ) {
      this.loadDetail();
    }
  },

  onUnload() {
    if (this._timeTimer) clearInterval(this._timeTimer);
  },

  onAuthChanged(user) {
    this.setData({
      authReady: true,
      user: user || null,
    });
    if (!this._detailLoaded && !this._detailLoading) {
      this.loadDetail();
    }
  },

  onRealtimeEvent(message) {
    if (!message || !message.event) return;
    const { event, payload } = message;

    if (event === "post-liked" && Number(payload.postId) === this.postId) {
      const patch = {
        "post.likeCount": Number(payload.likeCount),
      };
      if (this.data.user && this.data.user.id === Number(payload.userId)) {
        patch["post.likedByMe"] = Boolean(payload.liked);
      }
      this.setData(patch);
      return;
    }

    if (
      event === "comment-created" &&
      Number(payload.postId) === this.postId &&
      this.data.post
    ) {
      const comments = this.mergeComments(
        this.data.comments,
        [decorateComment(payload.comment)],
      );
      const previews = this.mergeComments(
        this.data.post.commentsPreview || [],
        [decorateComment(payload.comment)],
      ).slice(-3);
      this.setData({
        comments,
        "post.commentCount": Number(payload.commentCount),
        "post.commentsPreview": previews,
      });
    }
  },

  async loadDetail() {
    if (this._detailLoading) return;
    this._detailLoading = true;
    this.setData({ loading: true, loadError: "" });
    try {
      const [postResult, commentResult] = await Promise.all([
        api.getPost(this.postId),
        api.getComments(this.postId),
      ]);
      this.setData({
        post: decoratePost(postResult.post),
        comments: (commentResult.comments || []).map(decorateComment),
        commentsHasMore: Boolean(commentResult.hasMore),
        nextBeforeId: commentResult.nextBeforeId || null,
        loading: false,
      });
      this._detailLoaded = true;
    } catch (error) {
      this.setData({
        loading: false,
        loadError: error.message || "分享没有加载出来",
      });
    } finally {
      this._detailLoading = false;
    }
  },

  refreshRelativeTimes() {
    const patch = {};
    if (this.data.post) {
      patch["post.timeText"] = relativeTime(this.data.post.createdAt);
      patch["post.commentsPreview"] = (
        this.data.post.commentsPreview || []
      ).map((comment) => ({
        ...comment,
        timeText: relativeTime(comment.createdAt),
      }));
    }
    if (this.data.comments.length) {
      patch.comments = this.data.comments.map((comment) => ({
        ...comment,
        timeText: relativeTime(comment.createdAt),
      }));
    }
    if (Object.keys(patch).length) this.setData(patch);
  },

  mergeComments(current, incoming) {
    const map = new Map();
    for (const comment of current || []) map.set(comment.id, comment);
    for (const comment of incoming || []) map.set(comment.id, comment);
    return Array.from(map.values()).sort((a, b) => a.id - b.id);
  },

  async loadEarlier() {
    if (
      this.data.loadingEarlier ||
      !this.data.commentsHasMore ||
      !this.data.nextBeforeId
    ) {
      return;
    }
    this.setData({ loadingEarlier: true });
    try {
      const result = await api.getComments(
        this.postId,
        this.data.nextBeforeId,
      );
      this.setData({
        comments: this.mergeComments(
          this.data.comments,
          (result.comments || []).map(decorateComment),
        ),
        commentsHasMore: Boolean(result.hasMore),
        nextBeforeId: result.nextBeforeId || null,
      });
    } catch (error) {
      wx.showToast({ title: error.message, icon: "none" });
    } finally {
      this.setData({ loadingEarlier: false });
    }
  },

  async handleLike(postId) {
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    if (!this.data.post || this.data.post.liking) return;
    const post = this.data.post;
    const desired = !post.likedByMe;
    const originalLiked = post.likedByMe;
    const originalCount = post.likeCount;

    this.setData({
      "post.likedByMe": desired,
      "post.likeCount": Math.max(
        0,
        Number(post.likeCount) + (desired ? 1 : -1),
      ),
      "post.liking": true,
    });
    try {
      const result = await api.setLike(postId, desired);
      this.setData({
        "post.likedByMe": Boolean(result.liked),
        "post.likeCount": Number(result.likeCount),
      });
    } catch (error) {
      this.setData({
        "post.likedByMe": originalLiked,
        "post.likeCount": originalCount,
      });
      if (error.status === 401) this.openAuth();
      wx.showToast({ title: error.message, icon: "none" });
    } finally {
      this.setData({ "post.liking": false });
    }
  },

  onLike(event) {
    this.handleLike(Number(event.detail.postId));
  },

  onCommentTap() {
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    this.setData({ inputFocused: true });
    setTimeout(() => this.setData({ inputFocused: false }), 500);
  },

  onCommentInput(event) {
    this.setData({ commentBody: event.detail.value });
  },

  async submitComment() {
    if (this.data.sendingComment) return;
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    const body = this.data.commentBody.trim();
    if (!body) {
      wx.showToast({ title: "先写点回应吧", icon: "none" });
      return;
    }
    if (Array.from(body).length > 500) {
      wx.showToast({ title: "评论不能超过 500 个字符", icon: "none" });
      return;
    }

    this.setData({ sendingComment: true });
    if (!this.commentClientId || this.commentClientBody !== body) {
      this.commentClientId = createClientId("comment");
      this.commentClientBody = body;
    }
    try {
      const result = await api.createComment(
        this.postId,
        body,
        this.commentClientId,
      );
      const comment = decorateComment(result.comment);
      const previews = this.mergeComments(
        this.data.post.commentsPreview || [],
        [comment],
      ).slice(-3);
      this.setData({
        comments: this.mergeComments(this.data.comments, [comment]),
        "post.commentCount": Number(result.commentCount),
        "post.commentsPreview": previews,
        commentBody: "",
      });
      this.commentClientId = "";
      this.commentClientBody = "";
    } catch (error) {
      if (error.status === 401) this.openAuth();
      wx.showToast({ title: error.message, icon: "none" });
    } finally {
      this.setData({ sendingComment: false });
    }
  },

  openAuth() {
    wx.navigateTo({ url: "/pages/auth/auth" });
  },

  retryLoad() {
    this.loadDetail();
  },
});

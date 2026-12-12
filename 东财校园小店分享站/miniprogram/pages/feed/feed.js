"use strict";

const api = require("../../services/api");
const {
  decoratePost,
  formatToday,
  relativeTime,
} = require("../../utils/format");

const app = getApp();

Page({
  data: {
    authReady: false,
    user: null,
    posts: [],
    cursor: null,
    hasMore: true,
    initialLoading: true,
    loadingMore: false,
    loadError: "",
    onlineCount: 0,
    isLive: false,
    todayText: "",
    skeletonItems: [1, 2],
  },

  onLoad() {
    this._initialized = false;
    this._loadingPromise = null;
    this.setData({
      todayText: formatToday(),
      authReady: app.globalData.authReady,
      user: app.globalData.user,
      onlineCount: app.globalData.onlineCount,
      isLive: app.globalData.isLive,
    });
    this._timeTimer = setInterval(() => this.refreshRelativeTimes(), 60000);
  },

  onShow() {
    this.syncGlobalState();
    if (!this._initialized && app.globalData.authReady) {
      this.initializeFeed();
      return;
    }
    if (this._initialized && app.globalData.feedNeedsRefresh) {
      app.globalData.feedNeedsRefresh = false;
      this.loadFeed(true);
    }
  },

  onUnload() {
    if (this._timeTimer) clearInterval(this._timeTimer);
  },

  onPullDownRefresh() {
    this.loadFeed(true).finally(() => wx.stopPullDownRefresh());
  },

  onReachBottom() {
    if (this.data.hasMore && !this.data.loadingMore) {
      this.loadFeed(false);
    }
  },

  onAuthChanged(user) {
    this.setData({
      authReady: true,
      user: user || null,
    });
    if (!this._initialized && user !== undefined) this.initializeFeed();
  },

  onPresenceChanged(payload) {
    this.setData({
      onlineCount: Number(payload.onlineCount || 0),
      isLive: Boolean(payload.isLive),
    });
  },

  onRealtimeEvent(message) {
    if (!message || !message.event) return;
    const { event, payload } = message;

    if (event === "post-created") {
      const post = decoratePost(payload.post);
      if (this.data.posts.some((item) => item.id === post.id)) return;
      this.setData({
        posts: [post, ...this.data.posts],
        hasMore: true,
        initialLoading: false,
        loadError: "",
      });
      if (!this.data.user || post.author.id !== this.data.user.id) {
        wx.showToast({
          title: `${post.author.username}刚刚发布了新分享`,
          icon: "none",
          duration: 2200,
        });
      }
      return;
    }

    if (event === "post-liked") {
      const index = this.data.posts.findIndex(
        (post) => post.id === Number(payload.postId),
      );
      if (index < 0) return;
      const post = this.data.posts[index];
      const patch = {
        [`posts[${index}].likeCount`]: Number(payload.likeCount),
      };
      if (this.data.user && this.data.user.id === Number(payload.userId)) {
        patch[`posts[${index}].likedByMe`] = Boolean(payload.liked);
      }
      this.setData(patch);
      return;
    }

    if (event === "comment-created") {
      const index = this.data.posts.findIndex(
        (post) => post.id === Number(payload.postId),
      );
      if (index < 0) return;
      const post = this.data.posts[index];
      const previews = this.mergeComments(
        post.commentsPreview || [],
        [payload.comment],
      ).slice(-3);
      this.setData({
        [`posts[${index}].commentCount`]: Number(payload.commentCount),
        [`posts[${index}].commentsPreview`]: previews,
      });
    }
  },

  syncGlobalState() {
    this.setData({
      authReady: app.globalData.authReady,
      user: app.globalData.user,
      onlineCount: app.globalData.onlineCount,
      isLive: app.globalData.isLive,
    });
  },

  initializeFeed() {
    if (this._initialized || this._initializing) return;
    this._initializing = true;
    this.loadFeed(true).finally(() => {
      this._initializing = false;
      this._initialized = true;
    });
  },

  async loadFeed(reset) {
    if (this._loadingPromise) return this._loadingPromise;
    if (!reset && !this.data.hasMore) return;

    if (reset) {
      this.setData({
        initialLoading: this.data.posts.length === 0,
        loadError: "",
      });
    } else {
      this.setData({ loadingMore: true });
    }

    const cursor = reset ? null : this.data.cursor;
    this._loadingPromise = (async () => {
      try {
        const result = await api.getFeed(cursor);
        const incoming = (result.posts || []).map(decoratePost);
        let posts;
        if (reset) {
          posts = incoming;
        } else {
          const existingIds = new Set(this.data.posts.map((post) => post.id));
          posts = [
            ...this.data.posts,
            ...incoming.filter((post) => !existingIds.has(post.id)),
          ];
        }
        this.setData({
          posts,
          cursor: result.nextCursor || null,
          hasMore: Boolean(result.hasMore),
          initialLoading: false,
          loadingMore: false,
          loadError: "",
        });
      } catch (error) {
        this.setData({
          initialLoading: false,
          loadingMore: false,
          loadError: error.message || "暂时没有加载出来",
        });
        if (this.data.posts.length === 0) {
          wx.showToast({ title: error.message, icon: "none" });
        }
      } finally {
        this._loadingPromise = null;
      }
    })();
    return this._loadingPromise;
  },

  refreshRelativeTimes() {
    if (!this.data.posts.length) return;
    this.setData({
      posts: this.data.posts.map((post) => ({
        ...post,
        timeText: relativeTime(post.createdAt),
        commentsPreview: (post.commentsPreview || []).map((comment) => ({
          ...comment,
          timeText: relativeTime(comment.createdAt),
        })),
      })),
    });
  },

  mergeComments(current, incoming) {
    const map = new Map();
    for (const comment of current || []) map.set(comment.id, comment);
    for (const comment of incoming || []) {
      map.set(
        comment.id,
        comment.timeText
          ? comment
          : {
              ...comment,
              timeText: relativeTime(comment.createdAt),
            },
      );
    }
    return Array.from(map.values()).sort((a, b) => a.id - b.id);
  },

  async handleLike(postId) {
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    const index = this.data.posts.findIndex((post) => post.id === postId);
    if (index < 0 || this.data.posts[index].liking) return;
    const post = this.data.posts[index];
    const desired = !post.likedByMe;
    const originalLiked = post.likedByMe;
    const originalCount = post.likeCount;

    this.setData({
      [`posts[${index}].likedByMe`]: desired,
      [`posts[${index}].likeCount`]: Math.max(
        0,
        Number(post.likeCount) + (desired ? 1 : -1),
      ),
      [`posts[${index}].liking`]: true,
    });

    try {
      const result = await api.setLike(postId, desired);
      const currentIndex = this.data.posts.findIndex(
        (item) => item.id === postId,
      );
      if (currentIndex >= 0) {
        this.setData({
          [`posts[${currentIndex}].likedByMe`]: Boolean(result.liked),
          [`posts[${currentIndex}].likeCount`]: Number(result.likeCount),
        });
      }
    } catch (error) {
      const currentIndex = this.data.posts.findIndex(
        (item) => item.id === postId,
      );
      if (currentIndex >= 0) {
        this.setData({
          [`posts[${currentIndex}].likedByMe`]: originalLiked,
          [`posts[${currentIndex}].likeCount`]: originalCount,
        });
      }
      if (error.status === 401) this.openAuth();
      wx.showToast({ title: error.message, icon: "none" });
    } finally {
      const currentIndex = this.data.posts.findIndex(
        (item) => item.id === postId,
      );
      if (currentIndex >= 0) {
        this.setData({ [`posts[${currentIndex}].liking`]: false });
      }
    }
  },

  onLike(event) {
    this.handleLike(Number(event.detail.postId));
  },

  onComment(event) {
    const postId = Number(event.detail.postId);
    wx.navigateTo({ url: `/pages/post/post?id=${postId}` });
  },

  openAuth() {
    wx.navigateTo({ url: "/pages/auth/auth" });
  },

  openComposer() {
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    wx.navigateTo({ url: "/pages/compose/compose" });
  },

  onTapAccount() {
    if (!this.data.user) {
      this.openAuth();
      return;
    }
    wx.showActionSheet({
      itemList: ["退出当前账号"],
      success: (result) => {
        if (result.tapIndex !== 0) return;
        wx.showModal({
          title: "安全退出",
          content: "退出后将清除这台设备上的登录凭证。",
          confirmText: "退出",
          confirmColor: "#b14f3d",
          success: async (modal) => {
            if (!modal.confirm) return;
            wx.showLoading({ title: "正在退出", mask: true });
            try {
              await app.logout();
              wx.showToast({ title: "已安全退出", icon: "success" });
            } catch (error) {
              wx.showToast({ title: error.message, icon: "none" });
            } finally {
              wx.hideLoading();
            }
          },
        });
      },
    });
  },

  retryLoad() {
    this.loadFeed(true);
  },
});

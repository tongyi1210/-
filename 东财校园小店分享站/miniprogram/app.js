"use strict";

const api = require("./services/api");
const realtime = require("./services/realtime");

App({
  globalData: {
    user: null,
    onlineCount: 0,
    authReady: false,
    isLive: false,
    feedNeedsRefresh: false,
  },

  onLaunch() {
    api.onAuthInvalid(() => {
      this.globalData.user = null;
      this.globalData.authReady = true;
      realtime.restart();
      this.notifyPages("onAuthChanged", null);
    });

    realtime.on("connected", (payload) => {
      this.globalData.onlineCount = Number(payload.onlineCount || 0);
      this.globalData.isLive = true;
      this.notifyPages("onPresenceChanged", {
        onlineCount: this.globalData.onlineCount,
        isLive: true,
      });
    });
    realtime.on("presence", (payload) => {
      this.globalData.onlineCount = Number(payload.onlineCount || 0);
      this.notifyPages("onPresenceChanged", {
        onlineCount: this.globalData.onlineCount,
        isLive: this.globalData.isLive,
      });
    });
    realtime.on("connection-status", (payload) => {
      this.globalData.isLive = payload.status === "live";
      this.notifyPages("onPresenceChanged", {
        onlineCount: this.globalData.onlineCount,
        isLive: this.globalData.isLive,
      });
    });
    for (const eventName of [
      "post-created",
      "post-liked",
      "comment-created",
    ]) {
      realtime.on(eventName, (payload) => {
        this.notifyPages("onRealtimeEvent", {
          event: eventName,
          payload,
        });
      });
    }

    realtime.start();
    this.restoreSession();
  },

  onShow() {
    if (this.globalData.authReady) realtime.start();
  },

  onHide() {
    realtime.pause();
  },

  async restoreSession() {
    try {
      const result = await api.restoreSession();
      this.globalData.user = result ? result.user : null;
    } catch {
      this.globalData.user = null;
    } finally {
      this.globalData.authReady = true;
      realtime.restart();
      this.notifyPages("onAuthChanged", this.globalData.user);
    }
  },

  applySession(payload, remember) {
    api.saveSession(payload, remember);
    this.globalData.user = payload.user;
    this.globalData.authReady = true;
    this.globalData.feedNeedsRefresh = true;
    realtime.restart();
    this.notifyPages("onAuthChanged", this.globalData.user);
  },

  async logout() {
    try {
      await api.logout();
    } finally {
      api.clearSession();
      this.globalData.user = null;
      this.globalData.feedNeedsRefresh = true;
      realtime.restart();
      this.notifyPages("onAuthChanged", null);
    }
  },

  notifyPages(method, payload) {
    const pages = getCurrentPages();
    pages.forEach((page) => {
      if (typeof page[method] === "function") page[method](payload);
    });
  },
});

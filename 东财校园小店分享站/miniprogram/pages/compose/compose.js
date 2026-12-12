"use strict";

const api = require("../../services/api");
const { createClientId } = require("../../utils/client-id");
const { prepareImage } = require("../../utils/image");
const { requirePrivacyAuthorization } = require("../../utils/privacy");

const app = getApp();

Page({
  data: {
    authReady: false,
    user: null,
    title: "",
    body: "",
    bodyLength: 0,
    previews: [],
    processingImages: false,
    publishing: false,
    error: "",
    privacyVisible: false,
  },

  onLoad() {
    this.pendingImages = [];
    this.disposed = false;
    this.postClientId = createClientId("post");
    this.privacyResolver = null;
    this.privacyNeedHandler = null;
    if (typeof wx.onNeedPrivacyAuthorization === "function") {
      this.privacyNeedHandler = (resolve) => {
        this.privacyResolver = resolve;
        this.setData({ privacyVisible: true });
      };
      wx.onNeedPrivacyAuthorization(this.privacyNeedHandler);
    }
    this.syncAuth();
  },

  onShow() {
    this.syncAuth();
  },

  onUnload() {
    this.disposed = true;
    if (this.privacyResolver) {
      this.resolvePrivacy({ event: "disagree" });
    }
    if (
      this.privacyNeedHandler &&
      typeof wx.offNeedPrivacyAuthorization === "function"
    ) {
      wx.offNeedPrivacyAuthorization(this.privacyNeedHandler);
    }
  },

  onAuthChanged(user) {
    this.setData({
      authReady: true,
      user: user || null,
    });
    if (!user) this.redirectToAuth();
  },

  syncAuth() {
    this.setData({
      authReady: app.globalData.authReady,
      user: app.globalData.user,
    });
    if (app.globalData.authReady && !app.globalData.user) {
      this.redirectToAuth();
    }
  },

  redirectToAuth() {
    if (this._redirectingAuth) return;
    this._redirectingAuth = true;
    wx.redirectTo({ url: "/pages/auth/auth" });
  },

  onTitleInput(event) {
    this.setData({ title: event.detail.value, error: "" });
  },

  onBodyInput(event) {
    const body = event.detail.value;
    this.setData({
      body,
      bodyLength: Array.from(body).length,
      error: "",
    });
  },

  async chooseImages() {
    if (this.data.processingImages || this.data.publishing) return;
    const available = 4 - this.pendingImages.length;
    if (available <= 0) {
      this.setData({ error: "每篇分享最多添加 4 张图片" });
      return;
    }

    let result;
    try {
      await requirePrivacyAuthorization();
      result = await new Promise((resolve, reject) => {
        wx.chooseMedia({
          count: available,
          mediaType: ["image"],
          sourceType: ["album", "camera"],
          sizeType: ["compressed"],
          success: resolve,
          fail(error) {
            if (error && /cancel/i.test(error.errMsg || "")) resolve(null);
            else reject(error);
          },
        });
      });
    } catch (error) {
      wx.showToast({
        title:
          (error && error.message) || "无法读取所选图片",
        icon: "none",
      });
      return;
    }
    if (!result || !result.tempFiles || !result.tempFiles.length) return;

    this.setData({ processingImages: true, error: "" });
    try {
      for (const source of result.tempFiles.slice(0, available)) {
        try {
          const prepared = await prepareImage(source);
          if (this.disposed) return;
          this.pendingImages.push(prepared);
          this.setData({
            previews: this.pendingImages.map((image, index) => ({
              id: `${index}-${image.previewPath}`,
              path: image.previewPath,
            })),
          });
        } catch (error) {
          this.setData({ error: error.message || "图片处理失败" });
        }
      }
    } finally {
      if (!this.disposed) this.setData({ processingImages: false });
    }
  },

  removeImage(event) {
    const index = Number(event.currentTarget.dataset.index);
    if (!Number.isInteger(index) || index < 0) return;
    this.pendingImages.splice(index, 1);
    this.setData({
      previews: this.pendingImages.map((image, itemIndex) => ({
        id: `${itemIndex}-${image.previewPath}`,
        path: image.previewPath,
      })),
      error: "",
    });
  },

  previewSelected(event) {
    const index = Number(event.currentTarget.dataset.index);
    const urls = this.pendingImages.map((image) => image.previewPath);
    if (!urls.length) return;
    wx.previewImage({
      current: urls[index],
      urls,
    });
  },

  async publish() {
    if (this.data.publishing || this.data.processingImages) return;
    if (!app.globalData.user) {
      this.redirectToAuth();
      return;
    }

    const title = this.data.title.trim();
    const body = this.data.body.trim();
    if (!title && !body && !this.pendingImages.length) {
      this.setData({ error: "写点什么或添加一张图片吧" });
      return;
    }
    if (Array.from(title).length > 60) {
      this.setData({ error: "标题不能超过 60 个字符" });
      return;
    }
    if (Array.from(body).length > 8000) {
      this.setData({ error: "正文不能超过 8000 个字符" });
      return;
    }

    this.setData({ publishing: true, error: "" });
    try {
      await api.createPost({
        title,
        body,
        clientId: this.postClientId,
        images: this.pendingImages.map((image) => ({
          full: image.full,
          thumbnail: image.thumbnail,
        })),
      });
      app.globalData.feedNeedsRefresh = true;
      wx.showToast({ title: "分享已经出现在校园里", icon: "success" });
      setTimeout(() => this.goBack(), 420);
    } catch (error) {
      this.setData({ error: error.message || "发布失败，请稍后再试" });
      if (error.status === 401) this.redirectToAuth();
    } finally {
      this.setData({ publishing: false });
    }
  },

  agreePrivacy() {
    this.resolvePrivacy({
      buttonId: "privacy-agree-button",
      event: "agree",
    });
  },

  cancelPrivacy() {
    this.resolvePrivacy({ event: "disagree" });
  },

  resolvePrivacy(result) {
    const resolve = this.privacyResolver;
    this.privacyResolver = null;
    this.setData({ privacyVisible: false });
    if (resolve) resolve(result);
  },

  openPrivacyContract() {
    if (typeof wx.openPrivacyContract !== "function") {
      wx.showToast({ title: "请在小程序后台查看隐私保护指引", icon: "none" });
      return;
    }
    wx.openPrivacyContract({
      fail() {
        wx.showToast({ title: "隐私保护指引暂时无法打开", icon: "none" });
      },
    });
  },

  noop() {},

  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: "/pages/feed/feed" });
    }
  },
});

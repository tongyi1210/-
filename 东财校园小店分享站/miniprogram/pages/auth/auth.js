"use strict";

const api = require("../../services/api");

const app = getApp();

Page({
  data: {
    mode: "login",
    submitting: false,
    error: "",
    remember: true,
    loginStudentId: "",
    loginPassword: "",
    registerUsername: "",
    registerStudentId: "",
    registerPassword: "",
  },

  switchMode(event) {
    const mode = event.currentTarget.dataset.mode;
    if (mode === this.data.mode) return;
    this.setData({ mode, error: "" });
  },

  onInput(event) {
    this.setData({
      [event.currentTarget.dataset.field]: event.detail.value,
      error: "",
    });
  },

  onRememberChange(event) {
    this.setData({ remember: event.detail.value });
  },

  validateLogin() {
    const studentId = this.data.loginStudentId.trim();
    const password = this.data.loginPassword;
    if (!studentId || !password) return "请填写冬菜号和密码";
    if (!/^[A-Za-z0-9-]{4,24}$/.test(studentId)) {
      return "冬菜号需为 4-24 位字母、数字或短横线";
    }
    return "";
  },

  validateRegister() {
    const username = this.data.registerUsername.trim();
    const studentId = this.data.registerStudentId.trim();
    const password = this.data.registerPassword;
    if (!username || !studentId || !password) return "请完整填写注册信息";
    const usernameLength = Array.from(username).length;
    if (usernameLength < 2 || usernameLength > 20) {
      return "用户名需要 2-20 个字符";
    }
    if (!/^[A-Za-z0-9-]{4,24}$/.test(studentId)) {
      return "冬菜号需为 4-24 位字母、数字或短横线";
    }
    const passwordLength = Array.from(password).length;
    if (passwordLength < 8 || passwordLength > 72) {
      return "密码需要 8-72 个字符";
    }
    if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      return "密码至少包含一个字母和一个数字";
    }
    return "";
  },

  async submit() {
    if (this.data.submitting) return;

    const validationError =
      this.data.mode === "login"
        ? this.validateLogin()
        : this.validateRegister();
    if (validationError) {
      this.setData({ error: validationError });
      return;
    }

    this.setData({ submitting: true, error: "" });
    try {
      const result =
        this.data.mode === "login"
          ? await api.login({
              studentId: this.data.loginStudentId.trim().toUpperCase(),
              password: this.data.loginPassword,
              remember: this.data.remember,
            })
          : await api.register({
              username: this.data.registerUsername.trim(),
              studentId: this.data.registerStudentId.trim().toUpperCase(),
              password: this.data.registerPassword,
              remember: this.data.remember,
            });

      app.applySession(result, this.data.remember);
      app.globalData.feedNeedsRefresh = true;
      this.setData({
        loginPassword: "",
        registerPassword: "",
      });
      wx.showToast({
        title:
          this.data.mode === "login"
            ? `欢迎回来，${result.user.username}`
            : `你好，${result.user.username}`,
        icon: "none",
      });
      setTimeout(() => this.goBack(), 320);
    } catch (error) {
      this.setData({ error: error.message || "登录失败，请稍后再试" });
    } finally {
      this.setData({ submitting: false });
    }
  },

  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
    } else {
      wx.reLaunch({ url: "/pages/feed/feed" });
    }
  },
});

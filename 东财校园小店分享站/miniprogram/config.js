"use strict";

// 真机和小程序体验版只能访问已备案的 HTTPS/WSS 域名。
// 本地调试时可以临时改为 http://127.0.0.1:3000，并在开发者工具中关闭域名校验。
const API_BASE_URL = "https://campus.example.com";
const WS_URL = "wss://campus.example.com/api/ws";

module.exports = {
  API_BASE_URL,
  WS_URL,
};

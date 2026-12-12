"use strict";

const { API_BASE_URL } = require("../config");

function resolveAssetUrl(value) {
  if (!value) return "";
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith("//")) return `https:${value}`;
  return `${API_BASE_URL.replace(/\/+$/, "")}/${value.replace(/^\/+/, "")}`;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function formatClock(date) {
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function relativeTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";

  const now = new Date();
  const diff = Math.max(0, now.getTime() - date.getTime());
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;

  if (diff < minute) return "刚刚";
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前`;
  if (diff < 2 * day) return `昨天 ${formatClock(date)}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${formatClock(date)}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

function decorateComment(comment) {
  return {
    ...comment,
    timeText: relativeTime(comment.createdAt),
  };
}

function decoratePost(post) {
  return {
    ...post,
    timeText: relativeTime(post.createdAt),
    images: (post.images || []).map((image) => ({
      ...image,
      url: resolveAssetUrl(image.url),
      thumbnailUrl: resolveAssetUrl(image.thumbnailUrl || image.url),
    })),
    commentsPreview: (post.commentsPreview || []).map(decorateComment),
  };
}

function formatToday() {
  const date = new Date();
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  return `${date.getMonth() + 1}月${date.getDate()}日 · 星期${weekdays[date.getDay()]}`;
}

module.exports = {
  decorateComment,
  decoratePost,
  formatToday,
  relativeTime,
  resolveAssetUrl,
};

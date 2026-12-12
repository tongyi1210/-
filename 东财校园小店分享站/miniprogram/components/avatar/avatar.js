"use strict";

Component({
  properties: {
    user: {
      type: Object,
      value: null,
    },
    size: {
      type: String,
      value: "medium",
    },
  },

  data: {
    hue: 160,
    hue2: 190,
    initial: "冬",
  },

  observers: {
    "user, size": function updateAvatar(user) {
      const hue =
        user && user.avatar && Number.isFinite(Number(user.avatar.hue))
          ? Number(user.avatar.hue)
          : 160;
      this.setData({
        hue,
        hue2: (hue + 34) % 360,
        initial:
          (user && user.avatar && user.avatar.initial) ||
          (user && user.username && Array.from(user.username)[0]) ||
          "冬",
      });
    },
  },
});

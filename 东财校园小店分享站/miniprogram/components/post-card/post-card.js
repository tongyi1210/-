"use strict";

Component({
  properties: {
    post: {
      type: Object,
      value: null,
    },
    detail: {
      type: Boolean,
      value: false,
    },
  },

  data: {
    loadedImages: {},
  },

  observers: {
    "post.id": function onPostChanged(postId) {
      if (postId) this.setData({ loadedImages: {} });
    },
  },

  methods: {
    onImageLoad(event) {
      const index = Number(event.currentTarget.dataset.index);
      this.setData({
        [`loadedImages.${index}`]: true,
      });
    },

    onPreviewImage(event) {
      const post = this.properties.post;
      if (!post || !post.images || !post.images.length) return;
      const index = Number(event.currentTarget.dataset.index);
      wx.previewImage({
        current: post.images[index].url,
        urls: post.images.map((image) => image.url),
      });
    },

    onLike() {
      const post = this.properties.post;
      if (!post) return;
      this.triggerEvent("like", { postId: post.id });
    },

    onComment() {
      const post = this.properties.post;
      if (!post) return;
      this.triggerEvent("comment", { postId: post.id });
    },
  },
});

"use strict";

function requirePrivacyAuthorization() {
  if (typeof wx.requirePrivacyAuthorize !== "function") {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    wx.requirePrivacyAuthorize({
      success: resolve,
      fail(error) {
        reject(
          new Error(
            (error && error.errMsg) ||
              "需要同意隐私保护指引后才能使用相册或相机",
          ),
        );
      },
    });
  });
}

module.exports = {
  requirePrivacyAuthorization,
};

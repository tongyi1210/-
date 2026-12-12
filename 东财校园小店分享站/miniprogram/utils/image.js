"use strict";

const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
// Keep four-image payloads comfortably below the Mini Program request limit.
const MAX_FULL_IMAGE_BYTES = 1280 * 1024;
const MAX_THUMBNAIL_IMAGE_BYTES = 256 * 1024;

function wxCall(apiName, options) {
  return new Promise((resolve, reject) => {
    wx[apiName]({
      ...options,
      success: resolve,
      fail(error) {
        reject(new Error((error && error.errMsg) || `${apiName} 失败`));
      },
    });
  });
}

function base64Bytes(base64) {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return Math.floor((base64.length * 3) / 4) - padding;
}

function dataMimeType(base64) {
  try {
    const bytes = new Uint8Array(wx.base64ToArrayBuffer(base64.slice(0, 32)));
    if (
      bytes.length >= 3 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff
    ) {
      return "image/jpeg";
    }
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    ) {
      return "image/png";
    }
    if (
      bytes.length >= 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === "RIFF" &&
      String.fromCharCode(...bytes.slice(8, 12)) === "WEBP"
    ) {
      return "image/webp";
    }
  } catch {
    return "";
  }
  return "";
}

async function readCompressedFile(src, maxEdge, quality, maxBytes) {
  const sourceInfo = await wxCall("getImageInfo", { src });
  if (sourceInfo.width < 20 || sourceInfo.height < 20) {
    throw new Error("图片尺寸太小，请选择至少 20 像素的图片");
  }
  const scale = Math.min(1, maxEdge / Math.max(sourceInfo.width, sourceInfo.height));
  const compressedWidth = Math.max(20, Math.round(sourceInfo.width * scale));
  const compressedHeight = Math.max(20, Math.round(sourceInfo.height * scale));

  const compressed = await wxCall("compressImage", {
    src,
    quality,
    compressedWidth,
    compressedHeight,
  });
  const finalInfo = await wxCall("getImageInfo", {
    src: compressed.tempFilePath,
  });

  const readResult = await new Promise((resolve, reject) => {
    wx.getFileSystemManager().readFile({
      filePath: compressed.tempFilePath,
      encoding: "base64",
      success: resolve,
      fail(error) {
        reject(new Error((error && error.errMsg) || "图片读取失败"));
      },
    });
  });

  const base64 = readResult.data;
  const bytes = base64Bytes(base64);
  const mimeType = dataMimeType(base64);
  if (!mimeType) {
    throw new Error("仅支持 JPEG、PNG 或 WebP 图片");
  }
  if (bytes > maxBytes) {
    return null;
  }
  if (finalInfo.width > 2400 || finalInfo.height > 2400) {
    throw new Error("图片尺寸超出限制");
  }

  return {
    dataUrl: `data:${mimeType};base64,${base64}`,
    width: finalInfo.width,
    height: finalInfo.height,
    bytes,
  };
}

async function compressAtQuality(src, maxEdge, startQuality, maxBytes) {
  for (const quality of [startQuality, 70, 55, 40, 28]) {
    const result = await readCompressedFile(
      src,
      maxEdge,
      quality,
      maxBytes,
    );
    if (result) return result;
  }
  throw new Error("图片压缩后仍然过大，请选择更小的图片");
}

async function prepareImage(source) {
  if (source.size && source.size > MAX_SOURCE_BYTES) {
    throw new Error("单张原图不能超过 20MB");
  }
  const full = await compressAtQuality(
    source.tempFilePath,
    1800,
    82,
    MAX_FULL_IMAGE_BYTES,
  );
  const thumbnail = await compressAtQuality(
    source.tempFilePath,
    680,
    74,
    MAX_THUMBNAIL_IMAGE_BYTES,
  );
  return {
    previewPath: source.tempFilePath,
    full: full.dataUrl,
    thumbnail: thumbnail.dataUrl,
    width: full.width,
    height: full.height,
  };
}

module.exports = {
  prepareImage,
};

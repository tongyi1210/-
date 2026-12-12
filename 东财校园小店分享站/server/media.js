"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");
const path = require("node:path");
const { HttpError } = require("./utils");

const MIME_EXTENSIONS = {
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
};

function detectImageType(buffer) {
  if (
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  ) {
    return "image/jpeg";
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    )
  ) {
    return "image/png";
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString("ascii") === "RIFF" &&
    buffer.subarray(8, 12).toString("ascii") === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

function jpegDimensions(buffer) {
  let offset = 2;
  const startOfFrameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
    0xcf,
  ]);

  while (offset + 3 < buffer.length) {
    if (buffer[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    let marker = buffer[offset + 1];
    offset += 2;
    while (marker === 0xff && offset < buffer.length) {
      marker = buffer[offset];
      offset += 1;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd9)) {
      continue;
    }
    if (offset + 1 >= buffer.length) break;
    const segmentLength = buffer.readUInt16BE(offset);
    if (segmentLength < 2 || offset + segmentLength > buffer.length) break;
    if (startOfFrameMarkers.has(marker) && segmentLength >= 7) {
      return {
        width: buffer.readUInt16BE(offset + 5),
        height: buffer.readUInt16BE(offset + 3),
      };
    }
    offset += segmentLength;
  }
  return null;
}

function pngDimensions(buffer) {
  if (buffer.length < 24 || buffer.subarray(12, 16).toString("ascii") !== "IHDR") {
    return null;
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
  };
}

function webpDimensions(buffer) {
  if (buffer.length < 30) return null;
  const chunk = buffer.subarray(12, 16).toString("ascii");

  if (chunk === "VP8X") {
    return {
      width: 1 + buffer.readUIntLE(24, 3),
      height: 1 + buffer.readUIntLE(27, 3),
    };
  }

  if (
    chunk === "VP8 " &&
    buffer.length >= 30 &&
    buffer[23] === 0x9d &&
    buffer[24] === 0x01 &&
    buffer[25] === 0x2a
  ) {
    return {
      width: buffer.readUInt16LE(26) & 0x3fff,
      height: buffer.readUInt16LE(28) & 0x3fff,
    };
  }

  if (chunk === "VP8L" && buffer[20] === 0x2f) {
    const bits = buffer.readUInt32LE(21);
    return {
      width: 1 + (bits & 0x3fff),
      height: 1 + ((bits >> 14) & 0x3fff),
    };
  }

  return null;
}

function imageDimensions(mimeType, buffer) {
  if (mimeType === "image/jpeg") return jpegDimensions(buffer);
  if (mimeType === "image/png") return pngDimensions(buffer);
  if (mimeType === "image/webp") return webpDimensions(buffer);
  return null;
}

function decodeImageDataUrl(value, maxBytes, label) {
  if (typeof value !== "string") {
    throw new HttpError(400, `${label}格式不正确`, "INVALID_IMAGE");
  }
  const match = value.match(
    /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i,
  );
  if (!match) {
    throw new HttpError(400, `${label}格式不正确`, "INVALID_IMAGE");
  }

  const declaredMime = match[1].toLowerCase().replace("image/jpg", "image/jpeg");
  const buffer = Buffer.from(match[2].replace(/\s/g, ""), "base64");
  if (!buffer.length || buffer.length > maxBytes) {
    throw new HttpError(413, `${label}尺寸过大`, "IMAGE_TOO_LARGE");
  }

  const detectedMime = detectImageType(buffer);
  if (!detectedMime || detectedMime !== declaredMime) {
    throw new HttpError(
      400,
      `${label}不是有效的 JPEG、PNG 或 WebP 图片`,
      "INVALID_IMAGE_CONTENT",
    );
  }

  const dimensions = imageDimensions(detectedMime, buffer);
  if (
    !dimensions ||
    dimensions.width < 20 ||
    dimensions.height < 20 ||
    dimensions.width > 2400 ||
    dimensions.height > 2400
  ) {
    throw new HttpError(
      400,
      `${label}尺寸需在 20-2400 像素之间`,
      "INVALID_IMAGE_DIMENSIONS",
    );
  }

  return {
    buffer,
    mimeType: detectedMime,
    width: dimensions.width,
    height: dimensions.height,
  };
}

async function writeImageFile(uploadDir, image) {
  const filename = `${crypto.randomUUID()}${MIME_EXTENSIONS[image.mimeType]}`;
  const absolutePath = path.join(uploadDir, filename);
  await fs.writeFile(absolutePath, image.buffer, { mode: 0o640, flag: "wx" });
  return {
    filename,
    absolutePath,
  };
}

async function saveUploadedImages(payloads, config) {
  if (!Array.isArray(payloads) || payloads.length === 0) return [];
  if (payloads.length > config.maxImagesPerPost) {
    throw new HttpError(
      400,
      `每篇帖子最多上传 ${config.maxImagesPerPost} 张图片`,
      "TOO_MANY_IMAGES",
    );
  }

  const saved = [];
  try {
    for (const payload of payloads) {
      const full = decodeImageDataUrl(
        payload && payload.full,
        config.maxImageBytes,
        "原图",
      );
      const thumbnail = decodeImageDataUrl(
        payload && payload.thumbnail,
        config.maxThumbnailBytes,
        "缩略图",
      );
      if (thumbnail.width > 1000 || thumbnail.height > 1000) {
        throw new HttpError(
          400,
          "缩略图最长边不能超过 1000 像素",
          "INVALID_THUMBNAIL_DIMENSIONS",
        );
      }

      const fullFile = await writeImageFile(config.uploadDir, full);
      let thumbnailFile;
      try {
        thumbnailFile = await writeImageFile(config.uploadDir, thumbnail);
      } catch (error) {
        await fs.unlink(fullFile.absolutePath).catch(() => {});
        throw error;
      }

      saved.push({
        imagePath: `/uploads/${fullFile.filename}`,
        thumbnailPath: `/uploads/${thumbnailFile.filename}`,
        width: full.width,
        height: full.height,
        absolutePaths: [fullFile.absolutePath, thumbnailFile.absolutePath],
      });
    }
    return saved;
  } catch (error) {
    await cleanupSavedImages(saved);
    throw error;
  }
}

async function cleanupSavedImages(images) {
  const paths = images.flatMap((image) => image.absolutePaths || []);
  await Promise.all(paths.map((filePath) => fs.unlink(filePath).catch(() => {})));
}

module.exports = {
  cleanupSavedImages,
  decodeImageDataUrl,
  detectImageType,
  imageDimensions,
  saveUploadedImages,
};

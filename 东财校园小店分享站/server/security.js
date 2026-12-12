"use strict";

const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEY_LENGTH = 64;

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, KEY_LENGTH, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
    maxmem: 64 * 1024 * 1024,
  });
  return [
    "scrypt",
    SCRYPT_N,
    SCRYPT_R,
    SCRYPT_P,
    salt.toString("base64"),
    Buffer.from(derived).toString("base64"),
  ].join("$");
}

async function verifyPassword(password, storedHash) {
  try {
    const [algorithm, n, r, p, saltB64, hashB64] = String(
      storedHash,
    ).split("$");
    if (algorithm !== "scrypt") return false;
    const salt = Buffer.from(saltB64, "base64");
    const expected = Buffer.from(hashB64, "base64");
    const derived = await scrypt(password, salt, expected.length, {
      N: Number(n),
      r: Number(r),
      p: Number(p),
      maxmem: 64 * 1024 * 1024,
    });
    const actual = Buffer.from(derived);
    return (
      actual.length === expected.length &&
      crypto.timingSafeEqual(actual, expected)
    );
  } catch {
    return false;
  }
}

function createOpaqueToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function hashOpaqueToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function avatarHue(seed) {
  const digest = crypto.createHash("sha256").update(seed).digest();
  return digest.readUInt16BE(0) % 360;
}

function publicUser(user) {
  return {
    id: Number(user.id),
    username: user.username,
    avatar: {
      initial: Array.from(user.username.trim())[0] || "冬",
      hue: avatarHue(user.avatar_seed || user.username),
    },
  };
}

module.exports = {
  avatarHue,
  createOpaqueToken,
  hashOpaqueToken,
  hashPassword,
  publicUser,
  verifyPassword,
};

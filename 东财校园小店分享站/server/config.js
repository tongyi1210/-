"use strict";

const fs = require("node:fs");
const path = require("node:path");

const rootDir = path.resolve(__dirname, "..");

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;

  const lines = fs.readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const separator = trimmed.indexOf("=");
    if (separator < 1) continue;
    const key = trimmed.slice(0, separator).trim();
    let value = trimmed.slice(separator + 1).trim();
    if (
      (value.startsWith("\"") && value.endsWith("\"")) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!Object.hasOwn(process.env, key)) process.env[key] = value;
  }
}

loadEnvFile(path.join(rootDir, ".env"));

function envBoolean(name, fallback = false) {
  const value = process.env[name];
  if (value === undefined || value === "") return fallback;
  return ["1", "true", "yes", "on"].includes(value.toLowerCase());
}

function envInteger(name, fallback) {
  const parsed = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function resolveFromRoot(value) {
  return path.isAbsolute(value) ? value : path.resolve(rootDir, value);
}

const nodeEnv = process.env.NODE_ENV || "development";
const dataDir = resolveFromRoot(process.env.DATA_DIR || "data");

const config = {
  nodeEnv,
  isProduction: nodeEnv === "production",
  isTest: nodeEnv === "test",
  rootDir,
  publicDir: path.join(rootDir, "public"),
  dataDir,
  databasePath: resolveFromRoot(
    process.env.DATABASE_PATH || path.join(dataDir, "campus.db"),
  ),
  uploadDir: resolveFromRoot(
    process.env.UPLOAD_DIR || path.join(dataDir, "uploads"),
  ),
  host: process.env.HOST || "0.0.0.0",
  port: envInteger("PORT", 3000),
  trustProxy: envBoolean("TRUST_PROXY", false),
  cookieSecure: envBoolean("COOKIE_SECURE", nodeEnv === "production"),
  appOrigins: (process.env.APP_ORIGINS || "")
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean),
  sessionCookie: "dc_session",
  sessionTtlMs: envInteger("SESSION_TTL_HOURS", 12) * 60 * 60 * 1000,
  rememberTtlMs: envInteger("REMEMBER_TTL_DAYS", 30) * 24 * 60 * 60 * 1000,
  maxJsonBytes: envInteger("MAX_JSON_BYTES", 32 * 1024 * 1024),
  maxImageBytes: envInteger("MAX_IMAGE_BYTES", 3 * 1024 * 1024),
  maxThumbnailBytes: envInteger("MAX_THUMBNAIL_BYTES", 768 * 1024),
  maxImagesPerPost: envInteger("MAX_IMAGES_PER_POST", 4),
  seedDemo: envBoolean("SEED_DEMO", true),
  feedPageSize: 10,
  feedPageMax: 20,
  commentPageSize: 100,
};

fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });
fs.mkdirSync(path.dirname(config.databasePath), { recursive: true });

module.exports = config;

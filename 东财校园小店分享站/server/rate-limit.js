"use strict";

const { HttpError } = require("./utils");

class SlidingWindowRateLimiter {
  constructor() {
    this.buckets = new Map();
    this.timer = setInterval(() => this.cleanup(), 60_000);
    this.timer.unref();
  }

  consume(key, limit, windowMs) {
    const now = Date.now();
    const cutoff = now - windowMs;
    const entries = (this.buckets.get(key) || []).filter(
      (timestamp) => timestamp > cutoff,
    );

    if (entries.length >= limit) {
      const retryAfterMs = Math.max(1, entries[0] + windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    entries.push(now);
    this.buckets.set(key, entries);
    return {
      allowed: true,
      remaining: Math.max(0, limit - entries.length),
      retryAfterSeconds: 0,
    };
  }

  cleanup() {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [key, entries] of this.buckets) {
      const retained = entries.filter((timestamp) => timestamp > cutoff);
      if (retained.length) this.buckets.set(key, retained);
      else this.buckets.delete(key);
    }
  }
}

function enforceRateLimit(limiter, key, limit, windowMs) {
  const result = limiter.consume(key, limit, windowMs);
  if (!result.allowed) {
    throw new HttpError(
      429,
      `操作太频繁，请在 ${result.retryAfterSeconds} 秒后重试`,
      "RATE_LIMITED",
      { retryAfterSeconds: result.retryAfterSeconds },
    );
  }
  return result;
}

module.exports = {
  SlidingWindowRateLimiter,
  enforceRateLimit,
};

"use strict";

const { DatabaseSync } = require("node:sqlite");
const { seedDemoData } = require("./seed");

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    student_id TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    avatar_seed TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf_token TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    ip_address TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    is_public INTEGER NOT NULL DEFAULT 1 CHECK (is_public IN (0, 1)),
    like_count INTEGER NOT NULL DEFAULT 0 CHECK (like_count >= 0),
    comment_count INTEGER NOT NULL DEFAULT 0 CHECK (comment_count >= 0),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS post_images (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    image_path TEXT NOT NULL,
    thumbnail_path TEXT NOT NULL,
    width INTEGER NOT NULL,
    height INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS likes (
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id TEXT,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sessions_expiry
    ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_sessions_user
    ON sessions(user_id, expires_at);
  CREATE INDEX IF NOT EXISTS idx_posts_feed
    ON posts(is_public, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_posts_user
    ON posts(user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_client
    ON posts(user_id, client_id)
    WHERE client_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_images_post
    ON post_images(post_id, position);
  CREATE INDEX IF NOT EXISTS idx_likes_post
    ON likes(post_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_likes_user
    ON likes(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_comments_post
    ON comments(post_id, id);
  CREATE INDEX IF NOT EXISTS idx_comments_user
    ON comments(user_id, created_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_comments_client
    ON comments(user_id, client_id)
    WHERE client_id IS NOT NULL;
`;

class SqlitePool {
  constructor(databasePath, { readers = 4 } = {}) {
    this.databasePath = databasePath;
    this.writer = new DatabaseSync(databasePath);
    this.configure(this.writer, true);
    this.writer.exec("PRAGMA journal_mode = WAL");
    this.writer.exec(SCHEMA);

    this.readerPool = Array.from({ length: readers }, () => {
      const reader = new DatabaseSync(databasePath);
      this.configure(reader, false);
      reader.exec("PRAGMA query_only = ON");
      return reader;
    });
    this.readerIndex = 0;
  }

  configure(connection, writable) {
    connection.exec("PRAGMA busy_timeout = 5000");
    connection.exec("PRAGMA foreign_keys = ON");
    connection.exec("PRAGMA temp_store = MEMORY");
    connection.exec("PRAGMA cache_size = -16000");
    if (writable) connection.exec("PRAGMA synchronous = NORMAL");
  }

  reader() {
    const connection = this.readerPool[this.readerIndex];
    this.readerIndex = (this.readerIndex + 1) % this.readerPool.length;
    return connection;
  }

  all(sql, params = []) {
    return this.reader().prepare(sql).all(...params);
  }

  get(sql, params = []) {
    return this.reader().prepare(sql).get(...params);
  }

  run(sql, params = []) {
    return this.writer.prepare(sql).run(...params);
  }

  transaction(callback) {
    this.writer.exec("BEGIN IMMEDIATE");
    try {
      const result = callback(this.writer);
      this.writer.exec("COMMIT");
      return result;
    } catch (error) {
      try {
        this.writer.exec("ROLLBACK");
      } catch {
        // The original database error is more useful to the caller.
      }
      throw error;
    }
  }

  cleanupExpiredSessions(now = Date.now()) {
    return this.run("DELETE FROM sessions WHERE expires_at <= ?", [now]);
  }

  close() {
    for (const reader of this.readerPool) reader.close();
    this.writer.close();
  }
}

async function initializeDatabase(config) {
  const db = new SqlitePool(config.databasePath);
  db.cleanupExpiredSessions();
  if (config.seedDemo) await seedDemoData(db, config);
  return db;
}

module.exports = {
  SqlitePool,
  initializeDatabase,
};

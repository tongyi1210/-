"use strict";

const { HttpError } = require("./utils");

function normalizeSingleLine(value) {
  return String(value || "")
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeMultiline(value) {
  return String(value || "")
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .replace(/[\u200b-\u200d\ufeff]/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function lengthInCharacters(value) {
  return Array.from(value).length;
}

function validateUsername(input) {
  const username = normalizeSingleLine(input);
  const length = lengthInCharacters(username);
  if (length < 2 || length > 20) {
    throw new HttpError(400, "用户名需要 2-20 个字符", "INVALID_USERNAME");
  }
  if (!/^[\p{L}\p{N}_\-\u00b7]+$/u.test(username)) {
    throw new HttpError(
      400,
      "用户名仅支持中英文、数字、下划线、短横线和间隔点",
      "INVALID_USERNAME",
    );
  }
  return username;
}

function validateStudentId(input) {
  const studentId = normalizeSingleLine(input).toUpperCase();
  if (!/^[A-Z0-9-]{4,24}$/.test(studentId)) {
    throw new HttpError(
      400,
      "冬菜号需为 4-24 位字母、数字或短横线",
      "INVALID_STUDENT_ID",
    );
  }
  return studentId;
}

function validatePassword(input) {
  const password = String(input || "");
  const length = Array.from(password).length;
  if (length < 8 || length > 72) {
    throw new HttpError(400, "密码需要 8-72 个字符", "INVALID_PASSWORD");
  }
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    throw new HttpError(
      400,
      "密码至少包含一个字母和一个数字",
      "WEAK_PASSWORD",
    );
  }
  return password;
}

function validateTitle(input) {
  const title = normalizeSingleLine(input);
  if (lengthInCharacters(title) > 60) {
    throw new HttpError(400, "标题不能超过 60 个字符", "TITLE_TOO_LONG");
  }
  return title;
}

function validatePostBody(input) {
  const body = normalizeMultiline(input);
  if (lengthInCharacters(body) > 8000) {
    throw new HttpError(400, "正文不能超过 8000 个字符", "BODY_TOO_LONG");
  }
  return body;
}

function validateComment(input) {
  const body = normalizeMultiline(input);
  const length = lengthInCharacters(body);
  if (length < 1) {
    throw new HttpError(400, "评论不能为空", "COMMENT_EMPTY");
  }
  if (length > 500) {
    throw new HttpError(400, "评论不能超过 500 个字符", "COMMENT_TOO_LONG");
  }
  return body;
}

function validateClientId(input) {
  if (input === undefined || input === null || input === "") return null;
  const clientId = String(input);
  if (!/^[A-Za-z0-9_-]{8,80}$/.test(clientId)) {
    throw new HttpError(400, "请求标识不正确", "INVALID_CLIENT_ID");
  }
  return clientId;
}

module.exports = {
  lengthInCharacters,
  normalizeMultiline,
  normalizeSingleLine,
  validateClientId,
  validateComment,
  validatePassword,
  validatePostBody,
  validateStudentId,
  validateTitle,
  validateUsername,
};

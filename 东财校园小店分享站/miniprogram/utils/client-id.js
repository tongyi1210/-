"use strict";

function createClientId(prefix = "mp") {
  const random = Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${random}`.slice(0, 80);
}

module.exports = {
  createClientId,
};

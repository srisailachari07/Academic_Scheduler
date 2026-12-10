'use strict';
const crypto = require('crypto');

function newId(prefix = 'id') {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

module.exports = { newId };

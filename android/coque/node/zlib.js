'use strict';
const { Buffer } = require('buffer');
const { inflateSync, unzlibSync, gunzipSync } = require('fflate');
module.exports = {
  inflateRawSync: (b) => Buffer.from(inflateSync(b)),
  inflateSync: (b) => Buffer.from(unzlibSync(b)),
  gunzipSync: (b) => Buffer.from(gunzipSync(b)),
};

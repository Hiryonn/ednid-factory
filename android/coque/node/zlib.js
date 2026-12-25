'use strict';
const { Buffer } = require('buffer');
const { deflateSync, inflateSync, unzlibSync, gunzipSync } = require('fflate');
module.exports = {
  deflateRawSync: (b) => Buffer.from(deflateSync(b)),
  inflateRawSync: (b) => Buffer.from(inflateSync(b)),
  inflateSync: (b) => Buffer.from(unzlibSync(b)),
  gunzipSync: (b) => Buffer.from(gunzipSync(b)),
};

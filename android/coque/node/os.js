'use strict';
module.exports = {
  homedir: () => '/data',
  tmpdir: () => '/data/tmp',
  hostname: () => 'android',
  userInfo: () => ({ username: '' }),
  type: () => 'Android',
  platform: () => 'android',
  release: () => (navigator.userAgent.match(/Android ([\d.]+)/) || [])[1] || '',
  arch: () => 'arm64',
  cpus: () => Array(navigator.hardwareConcurrency || 4).fill({ model: '' }),
  totalmem: () => (navigator.deviceMemory || 4) * 2 ** 30,
  freemem: () => 2 ** 30,
  networkInterfaces: () => ({}),
  setPriority() {},
  constants: { priority: {} },
  EOL: '\n',
};

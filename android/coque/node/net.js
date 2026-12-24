'use strict';
const isIPv4 = (s) => /^(\d{1,3}\.){3}\d{1,3}$/.test(s) && s.split('.').every((n) => +n < 256);
const isIPv6 = (s) => s.includes(':') && /^[\da-f:.]+$/i.test(s);
module.exports = { isIPv4, isIPv6, isIP: (s) => (isIPv4(s) ? 4 : isIPv6(s) ? 6 : 0) };

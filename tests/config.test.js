const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../src/config');

test('config exports Gemini and forwarding contacts', () => {
  assert.ok('GEMINI_API_KEY' in config, 'GEMINI_API_KEY should be defined');
  assert.ok('GEMINI_AUDIO_API_KEY' in config, 'GEMINI_AUDIO_API_KEY should be defined');
  assert.ok(Array.isArray(config.GEMINI_AUDIO_API_KEYS), 'GEMINI_AUDIO_API_KEYS should be an array');
  assert.equal(config.VA2_PHONE, process.env.VA2_PHONE || '8801783615366');
  assert.equal(config.VE3_PHONE, process.env.VE3_PHONE || '8801831366604');
  assert.equal(config.PREENAN_PHONE, process.env.PREENAN_PHONE || '8801605154774');
});

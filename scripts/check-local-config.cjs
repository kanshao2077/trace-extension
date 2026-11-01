const { readFileSync } = require('node:fs');
const path = require('node:path');
const { checkLocalApiKey } = require('../extension/src/dashscope.js');

const configPath = path.join(__dirname, '../local/dashscope.json');
let config;
try {
  config = JSON.parse(readFileSync(configPath, 'utf8'));
} catch (error) {
  console.error(`无法读取本地配置：${error.message}`);
  process.exitCode = 1;
}

if (config) {
  const result = checkLocalApiKey(config.apiKey);
  console.log(JSON.stringify({
    configured: result.configured,
    remotelyVerified: result.remotelyVerified,
    asrRequested: false,
  }));
  if (!result.configured) process.exitCode = 2;
}

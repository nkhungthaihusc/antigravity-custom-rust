// Launched by the authenticated Rust commands. Paths come from native dialogs.
const path = require('node:path');
const { ConfigStore } = require('./store.cjs');
const { normalizeConfig } = require('./config.cjs');
const { importCueFolder } = require('./audio-cues.cjs');
const { importMedia, readPresetFile, writePresetFile } = require('./media-import.cjs');
const { refreshCodexQuota } = require('./quota.cjs');
const { readUsage } = require('./usage.cjs');

async function main() {
  const [directory, command, arg, file] = process.argv.slice(2);
  if (!directory || !path.isAbsolute(directory)) throw new Error('Thư mục dữ liệu không hợp lệ.');
  const store = new ConfigStore(directory, normalizeConfig);
  const config = await store.load();
  if (command === 'usage' || command === 'refresh-quota') {
    if (!config.integration.telemetryEnabled) throw new Error('Chưa bật theo dõi sử dụng.');
    return command === 'usage' ? readUsage({ directory, range: arg }) : refreshCodexQuota(directory);
  }
  const assets = path.join(directory, 'assets');
  switch (command) {
    case 'import-preset': return store.save(await readPresetFile(arg, config));
    case 'export-preset': return writePresetFile(arg, config);
    case 'import-media': return importMedia(file, assets, arg, config, next => store.save(next));
    case 'import-cues': return importCueFolder(arg, assets, config, next => store.save(next));
    default: throw new Error('Thao tác không hợp lệ.');
  }
}

main().then(result => process.stdout.write(JSON.stringify(result))).catch(error => {
  process.stderr.write(error.message);
  process.exitCode = 1;
});

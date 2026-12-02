const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const { join } = require('node:path');
const { ConfigStore } = require('../src/core/store.cjs');
const { normalizeConfig } = require('../src/core/config.cjs');
const { importMedia, readPresetFile, writePresetFile } = require('../src/core/media-import.cjs');

test('media import validates bytes and rolls back an asset if saving fails', async () => {
  const dir = await fs.mkdtemp(join(__dirname, '../work/media-test-'));
  try {
    const source = join(dir, 'source.png');
    const assets = join(dir, 'assets');
    const config = normalizeConfig({});
    await fs.writeFile(source, '<html>not a PNG</html>');
    await assert.rejects(importMedia(source, assets, 'wallpaper-image', config, async () => {}), /định dạng/);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    await fs.writeFile(source, png);
    await assert.rejects(importMedia(source, assets, 'wallpaper-image', config, async () => { throw Error('fail'); }), /fail/);
    assert.deepEqual(await fs.readdir(assets), []);
    const store = new ConfigStore(dir, normalizeConfig);
    const saved = await importMedia(source, assets, 'wallpaper-image', config, next => store.save(next));
    assert.equal(saved.wallpaper.mode, 'image');
    assert.deepEqual(await fs.readFile(join(assets, saved.wallpaper.imageMediaId)), png);
    const preset = join(dir, 'shared.agc.json');
    await writePresetFile(preset, saved);
    assert.equal((await readPresetFile(preset, config)).presets.at(-1).family, saved.presets.find(preset => preset.id === saved.selectedPreset).family);
    await assert.rejects(writePresetFile(preset, saved), /đã tồn tại/);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

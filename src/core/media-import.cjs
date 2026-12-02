const fs = require('node:fs/promises');
const { constants } = require('node:fs');
const path = require('node:path');
const { homedir } = require('node:os');
const { randomUUID } = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { exportPreset, importPreset } = require('./config.cjs');

const AUDIO = ['mp3', 'wav', 'ogg', 'm4a'];
const IMAGE = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
const VIDEO = ['mp4', 'webm'];
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const MAX_PRESET_BYTES = 128 * 1024;
const extensions = new Map([
  ['audio', AUDIO], ['startup-audio', AUDIO], ['end-audio', AUDIO],
  ['wallpaper', [...IMAGE, ...VIDEO]], ['wallpaper-video', VIDEO], ['wallpaper-image', IMAGE],
  ['splash', [...IMAGE, ...VIDEO]]
]);

function isMediaHeader(ext, bytes) {
  const at = (offset, name) => bytes.subarray(offset, offset + name.length).equals(Buffer.from(name));
  switch (ext) {
    case 'png': return bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    case 'jpg': case 'jpeg': return bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
    case 'gif': return at(0, 'GIF87a') || at(0, 'GIF89a');
    case 'webp': return at(0, 'RIFF') && at(8, 'WEBP');
    case 'mp4': case 'm4a': return at(4, 'ftyp');
    case 'webm': return bytes.subarray(0, 4).equals(Buffer.from('1a45dfa3', 'hex'));
    case 'mp3': return at(0, 'ID3') || (bytes[0] === 255 && (bytes[1] & 224) === 224);
    case 'ogg': return at(0, 'OggS');
    case 'wav': return at(0, 'RIFF') && at(8, 'WAVE');
    default: return false;
  }
}

async function importMedia(file, directory, kind, config, save) {
  const ext = path.extname(file).slice(1).toLowerCase();
  if (!extensions.get(kind)?.includes(ext)) throw new Error('Định dạng media không hợp lệ.');
  const source = await fs.open(file, 'r');
  let target, destination;
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > MAX_MEDIA_BYTES) throw new Error('File media trống hoặc vượt quá 100 MB.');
    const header = Buffer.alloc(16);
    const { bytesRead } = await source.read(header, 0, header.length, 0);
    if (!isMediaHeader(ext, header.subarray(0, bytesRead))) throw new Error('Nội dung file không đúng định dạng media.');
    const id = randomUUID() + '.' + ext;
    await fs.mkdir(directory, { recursive: true, mode: 0o700 });
    const candidate = path.join(directory, id);
    destination = await fs.open(candidate, 'wx', 0o600);
    target = candidate;
    const input = source.createReadStream({ start: 0, end: stat.size - 1, autoClose: false });
    await pipeline(Readable.from(input), destination.createWriteStream());
    const next = structuredClone(config);
    if (kind === 'startup-audio') next.rg.startupAudioId = id;
    else if (kind === 'end-audio') next.rg.endAudioId = id;
    else if (kind.startsWith('wallpaper')) {
      if (VIDEO.includes(ext)) Object.assign(next.wallpaper, { mode: 'video', videoMediaId: id });
      else Object.assign(next.wallpaper, { mode: 'image', imageMediaId: id, mediaId: id });
    } else if (kind === 'audio') {
      const family = next.presets.find(preset => preset.id === next.selectedPreset)?.family || 'focus';
      next.splash.themeAudioIds[family] = id;
    } else next.splash.mediaId = id;
    return await save(next);
  } catch (error) {
    if (target) await fs.unlink(target).catch(() => {});
    throw error;
  } finally {
    await destination?.close().catch(() => {});
    await source.close();
  }
}

async function readPresetFile(file, config) {
  const source = await fs.open(file, 'r');
  try {
    const stat = await source.stat();
    if (!stat.isFile() || stat.size < 2 || stat.size > MAX_PRESET_BYTES) throw new Error('Preset phải là file JSON tối đa 128 KB.');
    const buffer = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await source.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== stat.size) throw new Error('File preset đã thay đổi khi đọc.');
    return importPreset(config, JSON.parse(buffer.toString('utf8', 0, bytesRead)), 'custom-' + randomUUID());
  } finally {
    await source.close();
  }
}

async function writePresetFile(file, config) {
  if (!file.toLowerCase().endsWith('.json')) throw new Error('Tên file preset phải kết thúc bằng .json.');
  const parent = await fs.realpath(path.dirname(file));
  const protectedDirs = [
    process.env.ANTIGRAVITY_APP_DATA_DIR,
    path.join(homedir(), '.gemini', 'antigravity'),
    process.env.APPDATA && path.join(process.env.APPDATA, 'Antigravity'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity')
  ].filter(Boolean);
  for (const directory of protectedDirs) {
    const real = await fs.realpath(directory).catch(() => path.resolve(directory));
    const relative = path.relative(real, parent);
    if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
      throw new Error('Chọn thư mục bên ngoài hồ sơ Antigravity App.');
    }
  }
  // A same-directory hard link publishes the complete file without overwriting an existing file.
  const destination = path.join(parent, path.basename(file));
  const temporary = path.join(parent, '.' + randomUUID() + '.agc-preset.tmp');
  try {
    await fs.writeFile(temporary, JSON.stringify(exportPreset(config), null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    await fs.link(temporary, destination);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('File đã tồn tại. Hãy chọn tên khác.');
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP'].includes(error.code)) throw error;
    await fs.copyFile(temporary, destination, constants.COPYFILE_EXCL).catch(cause => {
      if (cause.code === 'EEXIST') throw new Error('File đã tồn tại. Hãy chọn tên khác.');
      throw cause;
    });
  } finally {
    await fs.unlink(temporary).catch(() => {});
  }
  return true;
}

module.exports = { extensions, importMedia, readPresetFile, writePresetFile };

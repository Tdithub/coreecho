// Embedding 包纯逻辑测试：manifest/路径/校验/安装/卸载/不静默坏包。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import {
  fileSha256, installPackFromDirectory, listEmbeddingPacks, normalizePackId, packDir,
  readPackManifest, resolveInstalledPack, safePackRelativePath, uninstallPack,
  validatePackManifest, verifyPackFiles,
} from '../src/embedding-packs.js';

const temps = [];
function tempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'embedding-pack-test-'));
  temps.push(dir);
  return dir;
}
after(() => {
  for (const dir of temps) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

async function makePack(root, { id = 'bge-small-zh-v1.5', payload = 'fake-model' } = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const data = Buffer.from(payload);
  fs.writeFileSync(path.join(dir, 'model.gguf'), data);
  const sha = await fileSha256(path.join(dir, 'model.gguf'));
  const manifest = {
    schema: 1, id, kind: 'model', name: '测试小模型', version: '1.0.0',
    model: 'bge-small-zh-v1.5', modelSpace: 'bge-small-zh-v1.5@512-f16-v1', dimension: 512,
    license: 'MIT', sizeBytes: data.length, requires: ['runtime>=1.0.0'],
    files: [{ path: 'model.gguf', sha256: sha, size: data.length }],
  };
  fs.writeFileSync(path.join(dir, 'pack.json'), JSON.stringify(manifest));
  return { dir, manifest, data, sha };
}

test('manifest：合法包通过，非法 id/路径/哈希/大小被拒绝', async () => {
  const root = tempDir();
  const { manifest } = await makePack(root);
  const ok = validatePackManifest(manifest, { expectedId: 'bge-small-zh-v1.5' });
  assert.equal(ok.ok, true, JSON.stringify(ok.errors));

  assert.equal(validatePackManifest({ ...manifest, id: '../x' }).ok, false);
  assert.equal(validatePackManifest({ ...manifest, kind: 'nope' }).ok, false);
  assert.equal(validatePackManifest({ ...manifest, dimension: 0 }).ok, false);
  assert.equal(validatePackManifest({ ...manifest, files: [{ path: '../evil', size: 1, sha256: manifest.files[0].sha256 }] }).ok, false);
  assert.equal(validatePackManifest({ ...manifest, files: [{ path: 'model.gguf', size: 1, sha256: 'nope' }] }).ok, false);
  assert.equal(validatePackManifest({ ...manifest, sizeBytes: 999 }).ok, false);
  assert.equal(normalizePackId('BGE-Small'), 'bge-small');
  assert.equal(normalizePackId('../x'), '');
  assert.equal(safePackRelativePath('models/a.gguf'), 'models/a.gguf');
  assert.equal(safePackRelativePath('../evil'), '');
});

test('文件校验：缺失/大小不符/哈希不符都可见', async () => {
  const root = tempDir();
  const { dir, manifest, data, sha } = await makePack(root);
  const good = await verifyPackFiles(dir, manifest);
  assert.equal(good.ok, true);

  fs.writeFileSync(path.join(dir, 'model.gguf'), Buffer.from('changed'));
  const bad = await verifyPackFiles(dir, { ...manifest, files: [{ ...manifest.files[0], sha256: sha, size: data.length }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.mismatch[0].path, 'model.gguf');

  fs.rmSync(path.join(dir, 'model.gguf'));
  const missing = await verifyPackFiles(dir, manifest);
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missing, ['model.gguf']);
});

test('安装/列表/重复拒绝/覆盖备份/卸载到 quarantine', async () => {
  const root = tempDir();
  const sourceRoot = tempDir();
  const installRoot = path.join(root, 'embedding-packs');
  const quarantine = path.join(root, '_quarantine');
  const { dir } = await makePack(sourceRoot);

  const installed = await installPackFromDirectory(dir, { root: installRoot, quarantineDir: quarantine });
  assert.equal(installed.ok, true, JSON.stringify(installed));
  assert.equal(fs.existsSync(path.join(installRoot, 'bge-small-zh-v1.5', 'model.gguf')), true);

  const list = listEmbeddingPacks(installRoot);
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'bge-small-zh-v1.5');
  assert.equal(list[0].valid, true);
  assert.equal(list[0].kind, 'model');
  assert.equal(resolveInstalledPack(installRoot, { modelSpace: 'bge-small-zh-v1.5@512-f16-v1' }).id, 'bge-small-zh-v1.5');

  const duplicate = await installPackFromDirectory(dir, { root: installRoot });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, 'pack.exists');

  const overwrite = await installPackFromDirectory(dir, { root: installRoot, overwrite: true, quarantineDir: quarantine });
  assert.equal(overwrite.ok, true);
  assert.ok(overwrite.backup);
  assert.equal(fs.existsSync(path.join(overwrite.backup, 'pack.json')), true);

  const removed = uninstallPack(installRoot, 'bge-small-zh-v1.5', { quarantineDir: quarantine });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  assert.notEqual(removed.removedTo, overwrite.backup);
  assert.equal(fs.existsSync(path.join(installRoot, 'bge-small-zh-v1.5')), false);
  assert.equal(fs.existsSync(path.join(removed.removedTo, 'pack.json')), true);
});

const frozen = Date.UTC(2026, 11, 23, 10, 0, 0, 123);
const firstName = 'bge-small-zh-v1.5-2026-12-23T10-00-00-123Z';

test('同一毫秒两次覆盖后卸载：三份备份各自可读且内容正确', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: frozen });
  const root = tempDir();
  const quarantineDir = tempDir();
  const backups = [];
  for (const payload of ['A', 'B', 'C']) {
    const { dir } = await makePack(tempDir(), { payload });
    const result = await installPackFromDirectory(dir, { root, quarantineDir, overwrite: true });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (payload === 'A') assert.equal(result.backup, '');
    else backups.push(result.backup);
  }
  const removed = uninstallPack(root, 'bge-small-zh-v1.5', { quarantineDir });
  assert.equal(removed.ok, true, JSON.stringify(removed));
  backups.push(removed.removedTo);
  assert.deepEqual(backups, ['', '-2', '-3'].map(s => path.join(quarantineDir, firstName + s)));
  assert.deepEqual(listEmbeddingPacks(root), []);
  for (const [i, dir] of backups.entries()) {
    const { ok, manifest } = readPackManifest(dir);
    assert.equal(ok, true);
    assert.equal(fs.readFileSync(path.join(dir, 'model.gguf'), 'utf8'), 'ABC'[i]);
    assert.equal((await verifyPackFiles(dir, manifest)).ok, true);
  }
});

test('默认隔离目录：跳过空目录和其他已有占位，不改原内容', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: frozen });
  const root = tempDir();
  const { manifest } = await makePack(root);
  const occupied = path.join(root, '.removed', firstName);
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(`${occupied}-2`, 'keep');
  if (process.platform !== 'win32') fs.symlinkSync('missing', `${occupied}-3`);
  const result = uninstallPack(root, manifest.id);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.removedTo, occupied + (process.platform === 'win32' ? '-3' : '-4'));
  assert.deepEqual(fs.readdirSync(occupied), []);
  assert.equal(fs.readFileSync(`${occupied}-2`, 'utf8'), 'keep');
  if (process.platform !== 'win32') assert.equal(fs.readlinkSync(`${occupied}-3`), 'missing');
});

test('移动时才发现重名会换名；其他错误不重试，安装位不变', async (t) => {
  const root = tempDir();
  const { dir, manifest } = await makePack(root);
  const errors = ['EEXIST', 'ENOTEMPTY', 'EXDEV'];
  const rename = t.mock.method(fs, 'renameSync', () => {
    const code = errors.shift() ?? 'unexpected';
    throw Object.assign(new Error(code), { code });
  });
  const result = uninstallPack(root, manifest.id);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'pack.uninstall-failed');
  assert.equal(result.error, 'EXDEV');
  assert.ok(result.hint);
  assert.equal(rename.mock.callCount(), 3);
  assert.equal(new Set(rename.mock.calls.map(c => c.arguments[1])).size, 3);
  assert.equal((await verifyPackFiles(dir, manifest)).ok, true);
});

test('隔离名持续冲突时有界退出，不误报成功', async (t) => {
  const root = tempDir();
  const { dir, manifest } = await makePack(root);
  const rename = t.mock.method(fs, 'renameSync', () => {
    throw Object.assign(new Error('occupied'), { code: 'EEXIST' });
  });
  const result = uninstallPack(root, manifest.id);
  assert.equal(result.ok, false);
  assert.equal(result.code, 'pack.uninstall-failed');
  assert.match(result.error, /1000/);
  assert.ok(result.hint);
  assert.equal(rename.mock.callCount(), 1000);
  assert.equal((await verifyPackFiles(dir, manifest)).ok, true);
});

test('坏包也列出来（不静默跳过）', () => {
  const root = tempDir();
  const bad = path.join(root, 'broken-pack');
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(path.join(bad, 'pack.json'), JSON.stringify({ schema: 1, id: 'broken-pack', kind: 'model' }));
  const list = listEmbeddingPacks(root);
  assert.equal(list.length, 1);
  assert.equal(list[0].valid, false);
  assert.equal(list[0].kind, 'invalid');
  assert.ok(list[0].error);
  assert.equal(readPackManifest(bad, { expectedId: 'broken-pack' }).ok, false);
  assert.equal(packDir(root, 'broken-pack'), bad);
});

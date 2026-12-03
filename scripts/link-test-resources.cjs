// 测试与开发共用 tb 的实时资源，修改表格无需再次复制。
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const source = path.join(root, 'resource');
const target = path.join(root, '.test-build/resource');
fs.mkdirSync(path.dirname(target), { recursive: true });
let existing;
try { existing = fs.lstatSync(target); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (existing?.isSymbolicLink()) {
  try { if (fs.realpathSync(target) === fs.realpathSync(source)) return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.unlinkSync(target);
} else if (existing) {
  if (path.dirname(target) !== path.join(root, '.test-build')) throw new Error('Invalid test resource path');
  fs.rmSync(target, { recursive: true, force: true });
}
fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');

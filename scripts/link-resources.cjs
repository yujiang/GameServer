const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const target = path.resolve(root, '../tb/resource');
const link = path.join(root, 'resource');
if (!fs.statSync(target).isDirectory()) throw new Error('Missing tb/resource directory');
let existing;
try { existing = fs.lstatSync(link); } catch (error) { if (error.code !== 'ENOENT') throw error; }
if (existing) {
  if (!existing.isSymbolicLink()) throw new Error('resource is a real directory; move it aside before linking');
  try { if (fs.realpathSync(link) === fs.realpathSync(target)) return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.unlinkSync(link);
}
fs.symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');

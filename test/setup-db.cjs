// 每个测试进程使用独立文件数据库，避免测试写入开发玩家存档。
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { beforeEach } = require('node:test');
const directory = mkdtempSync(join(tmpdir(), 'game-server-db-test-'));
process.env.GAME_DB_DIR = directory;
beforeEach(() => { process.env.GAME_DB_DIR = mkdtempSync(join(directory, 'case-')); });
process.on('exit', () => rmSync(directory, { recursive: true, force: true }));

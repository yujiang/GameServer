import { pathToFileURL } from 'node:url';
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import { loadGlobalId } from '../../src/fight/config';
import { globalIdFor } from './fixtures';

function envFile(t: TestContext, content: string): string {
  const file = join(tmpdir(), `fight-server-${randomUUID()}.env`);
  writeFileSync(file, content);
  t.after(() => unlinkSync(file));
  return file;
}

test('global配置优先级：启动参数 > 环境变量 > .env > 默认值', t => {
  const env = envFile(t, '# 测试\nGLOBAL="372"\n');
  assert.equal(loadGlobalId({ env }, {}), 372);
  assert.equal(loadGlobalId({ env }, { GLOBAL: '373' }), 373);
  assert.equal(loadGlobalId({ env, global: '371' }, { GLOBAL: '373' }), 371);
  assert.equal(loadGlobalId({ env: envFile(t, '# 没有配置GLOBAL\n') }, {}), 371);
});

test('拒绝非法global和显式指定的不存在配置文件', t => {
  const env = envFile(t, 'GLOBAL=abc\n');
  assert.throws(() => loadGlobalId({ env }, {}), /global必须是非负安全整数/);
  assert.equal(loadGlobalId({ env, global: '372' }, {}), 372);
  assert.throws(() => loadGlobalId({ env, global: '-1' }, {}), /global必须是非负安全整数/);
  assert.throws(() => loadGlobalId({ env: join(tmpdir(), `${randomUUID()}.env`) }, {}), /读取配置失败/);
});

test('真实入口读取.env切换模式，--global覆盖.env', { timeout: 10000 }, async t => {
  const envFilePath = envFile(t, `GLOBAL=${globalIdFor('west')}\n`);
  for (const [args, expected] of [
    [[], `global=${globalIdFor('west')} mode=west`],
    [['--global', String(globalIdFor('yanyu'))], `global=${globalIdFor('yanyu')} mode=yanyu`],
  ] as const) {
    const environment = { ...process.env };
    delete environment.GLOBAL;
    const child = spawn(process.execPath, [fileURLToPath(new URL('../../src/fight/index.js', pathToFileURL(__filename))), '--port', '0', '--env', envFilePath, ...args], {
      cwd: tmpdir(), env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let text = '';
    let errors = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    const closed = once(child, 'close');
    child.stdin.end('quit\n');
    const [code] = await closed;
    assert.equal(code, 0, errors);
    assert.ok(text.includes(expected), text);
  }
});

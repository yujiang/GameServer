import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseServerArgs } from '../../src/fight/config';

test('启动参数三种写法等价，兼容等号赋值和原有选项', () => {
  const expected = parseServerArgs(['--global', '1', '--port', '100']).values;
  for (const args of [
    ['-g', '1', '-p', '100'], ['-global', '1', '-port', '100'],
    ['-global=1', '-port=100'], ['--global=1', '--port=100'],
  ]) assert.deepEqual(parseServerArgs(args).values, expected);
  assert.equal(parseServerArgs(['-h']).values.help, true);
  assert.equal(parseServerArgs(['--env', 'test.env', '-g', '2']).values.env, 'test.env');
  assert.throws(() => parseServerArgs(['-g']));
  assert.throws(() => parseServerArgs(['-p']));
  assert.throws(() => parseServerArgs(['--unknown']));
});

test('真实服务端入口使用短选项和单横线长选项正常启动', { timeout: 10000 }, async t => {
  const globals = JSON.parse(readFileSync(new URL('../../resource/assets/json/fight_global_xls.json', pathToFileURL(__filename)), 'utf8')) as Record<number, { id: number; loopType: string }>;
  const global = Object.values(globals).find(row => row.loopType === 'pc');
  assert.ok(global);
  for (const [g, p] of [['-g', '-p'], ['-global', '-port'], ['--global', '--port']]) {
    const child: ChildProcessWithoutNullStreams = spawn(process.execPath, [fileURLToPath(new URL('../../src/fight/index.js', pathToFileURL(__filename))), g, String(global.id), p, '0'], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    });
    t.after(() => { if (child.exitCode === null) child.kill(); });
    let text = '', errors = '';
    child.stdout.on('data', chunk => { text += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    const closed = once(child, 'close');
    child.stdin.end('quit\n');
    const [code] = await closed;
    assert.equal(code, 0, errors);
    assert.ok(text.includes(`global=${global.id} mode=pc`), text);
  }
});

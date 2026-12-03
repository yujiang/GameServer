import { FightMsgEnum } from '../../src/MsgGame';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { getFight } from '@mosnpm/tb';
import { FightServer } from '../../src/fight/server';
import { bindFightServer } from '../../src/fight/network';
import { startServerConsole } from '../../src/fight/console';
import { OK } from '../../src/fight/shared/protocol';
import { globalIdFor } from './fixtures';

async function until(predicate: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待控制台事件超时');
}

test('服务端readline查询实时战斗，输入错误不影响战斗，EOF保持服务，quit回收战斗', { timeout: 10000 }, async t => {
  const server = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0 });
  const network = new IOServer('FightNetwork', createSliceLogger());
  const stopNetworkBattles = bindFightServer(network, server);
  const client = new IOClient('console-test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  const input = new PassThrough();
  let text = '';
  const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
  let shutdowns = 0;
  const shutdown = () => { shutdowns++; stopNetworkBattles(); network.close(); server.close(); };
  const rl = startServerConsole(server, shutdown, input, output, () => network.io?.clients.size ?? 0);
  t.after(() => { rl.close(); input.destroy(); client.destroy('测试结束'); stopNetworkBattles(); network.close(); server.close(); });
  assert.equal((await network.listen(0))[0], true);
  const address = network.io.wss.address();
  assert.ok(typeof address !== 'string');
  input.write('list\nstatus\n');
  assert.match(text, /当前战斗：0场/);
  assert.match(text, /连接数=0 战斗数=0/);
  assert.equal((await client.connectServer(`ws://127.0.0.1:${address.port}`))[0], true);
  const [code, started] = await client.asendCallback(FightMsgEnum.Start, { fightId: 361, seed: 123 });
  assert.equal(code, OK);
  await until(() => [...server.sessions.values()].some(session => session.window?.units.length));
  const fight = getFight(started.fid);
  assert.ok(fight);
  const turn = fight.turn;
  text = '';
  input.write(`fights\nfight ${started.fid}\nfight abc\nfight 999999\nfight\nunknown\nstatus\n`);
  assert.match(text, /当前战斗：1场/);
  assert.ok(text.includes(`fid=${started.fid} 配置=361 切磋`));
  assert.match(text, /来源=ioserver:\d+:\d+ 模式=pc 回合=\d+/);
  assert.match(text, /等待输入：.+\(#\d+\)/);
  assert.match(text, /seed=123/);
  assert.match(text, /攻击方[\s\S]*HP \d+\/\d+[\s\S]*防守方/);
  assert.match(text, /运行fid必须是非负安全整数/);
  assert.match(text, /当前没有运行中的战斗：999999/);
  assert.match(text, /用法：fight 运行fid/);
  assert.match(text, /未知服务端指令/);
  assert.match(text, /连接数=1 战斗数=1/);
  assert.equal(fight.turn, turn);
  assert.equal(getFight(started.fid), fight);

  await client.asendCallback(FightMsgEnum.Stop);
  text = '';
  input.write('fights\n');
  assert.match(text, /当前战斗：0场/);
  input.end();
  await until(() => input.readableEnded);
  assert.equal(shutdowns, 0);
  assert.equal((await client.asendCallback(FightMsgEnum.Catalog))[0], OK);

  const [, next] = await client.asendCallback(FightMsgEnum.Start, { fightId: 361 });
  const quitInput = new PassThrough();
  const quitRl = startServerConsole(server, shutdown, quitInput, output);
  t.after(() => { quitRl.close(); quitInput.destroy(); });
  quitInput.write('quit\n');
  assert.equal(shutdowns, 1);
  assert.equal(server.sessions.size, 0);
  assert.equal(getFight(next.fid), undefined);
  assert.match(text, /FightServer 已关闭/);
});

test('真实服务端入口启动控制台，quit正常退出进程', { timeout: 10000 }, async t => {
  const child = spawn(process.execPath, [fileURLToPath(new URL('../../src/fight/index.js', pathToFileURL(__filename))), '--port', '0', '--global', String(globalIdFor('pc'))], {
    stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
  });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let text = '';
  let errors = '';
  child.stdout.on('data', chunk => { text += chunk; });
  child.stderr.on('data', chunk => { errors += chunk; });
  await until(() => text.includes('FightServer > '));
  const exited = once(child, 'exit');
  child.stdin.write('status\nfights\nquit\n');
  const [code] = await exited;
  assert.equal(code, 0, errors);
  assert.ok(text.includes(`连接数=0 战斗数=0 global=${globalIdFor('pc')} 模式=pc`));
  assert.match(text, /当前战斗：0场/);
  assert.match(text, /FightServer 已关闭/);
});

import { FightMsgEnum } from '../../src/MsgGame';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { IOServer, IOClient, createSliceLogger } from '@mosnpm/litesocket';
import { FightClient, getFight, FightCmdEnum } from '@mosnpm/tb';
import { FightServer } from '../../src/fight/server';
import { bindFightServer } from '../../src/fight/network';
import { OK, FAILED } from '../../src/fight/shared/protocol';
import type { TestContext } from 'node:test';
import type { fightMsg } from '@mosnpm/tb';
import type { BattleFinished, InputWindow } from '../../src/fight/shared/protocol';
import { globalIdFor } from './fixtures';

async function host(t: TestContext, globalId = globalIdFor('pc')) {
  const server = new FightServer({ globalId, actionMs: 0 });
  const network = new IOServer('FightNetwork', createSliceLogger());
  const stopNetworkBattles = bindFightServer(network, server);
  assert.equal((await network.listen(0))[0], true);
  t.after(() => { stopNetworkBattles(); network.close(); server.close(); });
  const address = network.io.wss.address();
  assert.notEqual(typeof address, 'string');
  assert.ok(typeof address !== 'string');
  return { server, network, url: `ws://127.0.0.1:${address.port}` };
}
async function connect(t: TestContext, url: string) {
  const client = new IOClient('test', createSliceLogger(), { checktimeout: true, checkIntervalMs: 10 });
  t.after(() => client.destroy('test结束'));
  assert.equal((await client.connectServer(url))[0], true);
  return client;
}
async function until(predicate: () => unknown) {
  for (let i = 0; i < 500; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待战斗事件超时');
}

test('真实网络运行三个驱动，客户端增量状态与服务端一致', { timeout: 20000 }, async t => {
  for (const globalId of [globalIdFor('pc'), globalIdFor('west'), globalIdFor('yanyu')]) {
    await t.test(`global ${globalId}`, async t => {
      const { server, url } = await host(t, globalId);
      const client = await connect(t, url);
      const view = new FightClient();
      const failures: unknown[] = [];
      let finished!: BattleFinished;
      const tasks: { key: string; promise?: Promise<void> }[] = [];
      client.onMessage(FightMsgEnum.Battle, (fid: number, msgs: fightMsg[]) => {
        try {
          view.onMsg(msgs);
          if (msgs.some(msg => msg[0] === 'end')) {
            const session = [...server.sessions.values()].find(entry => entry.fight.fid === fid);
            if (session) view.checkSame(session.fight);
          }
        } catch (error) { failures.push(error); }
      });
      client.onMessage(FightMsgEnum.Waiting, (window: InputWindow) => {
        if (window.mode === 'yanyu') return;
        for (const unit of window.units) {
          // West 会多次通知尚未输入单位，按窗口与单位去重。
          const key = `${window.requestId}:${unit.uid}`;
          if (tasks.some(task => task.key === key)) continue;
          const task: { key: string; promise?: Promise<void> } = { key };
          tasks.push(task);
          task.promise = client.asendCallback(FightMsgEnum.Input, {
            fid: window.fid, requestId: window.requestId, turn: window.turn, uid: unit.uid,
            input: { cmd: FightCmdEnum.attack },
          }).then(([code, reason]) => { if (code !== OK) failures.push(new Error(String(reason))); });
        }
      });
      client.onMessage(FightMsgEnum.Finished, value => { finished = value; });
      const [code, started] = await client.asendCallback(FightMsgEnum.Start, { fightId: 361, seed: 0 });
      assert.equal(code, OK);
      const expected = getFight(started.fid);
      assert.ok(expected);
      await until(() => finished);
      await Promise.all(tasks.map(task => task.promise));
      assert.deepEqual(failures, []);
      assert.equal(finished.error, undefined);
      assert.notEqual(finished.result, -1);
      assert.equal(view.turn, finished.turn);
      assert.equal(view.result, finished.result);
      assert.equal(view.checkSame(expected), true);
      assert.equal(getFight(started.fid), undefined);
      assert.equal(server.sessions.size, 0);
    });
  }
});

test('拒绝越权、过期、内部字段和非法技能；断线回收战斗', { timeout: 10000 }, async t => {
  const { server, url } = await host(t);
  const owner = await connect(t, url);
  const other = await connect(t, url);
  let window!: InputWindow;
  owner.onMessage(FightMsgEnum.Waiting, (value: InputWindow) => { if (value.units.length) window = value; });
  const [code, started] = await owner.asendCallback(FightMsgEnum.Start, { fightId: 361 });
  assert.equal(code, OK);
  await until(() => window);
  const request = { fid: started.fid, requestId: window.requestId, turn: window.turn, uid: window.units[0].uid, input: { cmd: FightCmdEnum.attack } };
  assert.equal((await other.asendCallback(FightMsgEnum.Input, request))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, requestId: -1 }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, uid: 999999 }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, input: { cmd: FightCmdEnum.attack, ignoreCostCD: true } }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Input, { ...request, input: { cmd: FightCmdEnum.skill, skill: 999999 } }))[0], FAILED);
  assert.equal((await owner.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], FAILED);
  owner.destroy('模拟断线');
  await until(() => server.sessions.size === 0);
  assert.equal(getFight(started.fid), undefined);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 999999 }))[0], FAILED);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 361, aside: 351, dside: 353 }))[0], FAILED);
  assert.equal((await other.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], OK);
  assert.equal((await other.asendCallback(FightMsgEnum.Stop))[0], OK);
  assert.equal(server.sessions.size, 0);
});


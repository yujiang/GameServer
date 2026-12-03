import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { FightResultEnum, removeFight } from '@mosnpm/tb';
import { FightServer } from '../../src/fight/server';
import { OK } from '../../src/fight/shared/protocol';
import { globalIdFor } from './fixtures';

async function until(predicate: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (predicate()) return;
    await delay(10);
  }
  throw new Error('等待结束日志超时');
}

for (const [result, text, winner] of [
  [FightResultEnum.attack, '攻击方胜', '攻击方'],
  [FightResultEnum.defend, '防守方胜', '防守方'],
  [FightResultEnum.draw, '平局', '防守方'],
  [FightResultEnum.outoftime, '超时', '防守方'],
] as const) {
  // 各种结算结果分别记录类型和实际结算胜方，结束日志只出现一次。
  test(`FightServer结束日志：${text}`, async t => {
    const logs: string[] = [];
    const server = new FightServer({ globalId: globalIdFor('pc'), logger: { error: () => {}, log: line => logs.push(String(line)) } });
    t.after(() => server.close());
    const started = server.startBattle({ id: 'log:result', notify: () => {} }, { fightId: 361 });
    assert.ok(started[0] === OK);
    const session = server.sessions.get('log:result')!;
    t.after(() => removeFight(session.fight.fid, session.fight));
    session.loop.run = async () => {
      session.fight.turn = 3;
      session.fight.setWin(result);
      return result;
    };
    await until(() => logs.some(line => line.includes('] 战斗结束 ')));
    const ended = logs.filter(line => line.includes('] 战斗结束 '));
    assert.match(ended[0], /^\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\] 战斗结束 /);
    assert.deepEqual(ended.map(line => line.replace(/^\[[^\]]+\] /, '')), [
      `战斗结束 fid=${started[1].fid} fight=361 result=${text} winner=${winner} turn=3 owner=log:result`,
    ]);
    assert.equal(server.sessions.size, 0);
  });
}

for (const running of [false, true]) {
  // 循环启动前和等待输入时取消都要记录一次原因，不产生虚假的胜负。
  test(`FightServer取消日志：循环已启动=${running}`, async t => {
    const logs: string[] = [];
    const server = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0, logger: { error: () => {}, log: line => logs.push(String(line)) } });
    t.after(() => server.close());
    assert.equal(server.startBattle({ id: 'log:cancel', notify: () => {} }, { fightId: 361 })[0], OK);
    if (running) await until(() => Boolean(server.sessions.get('log:cancel')?.window?.units.length));
    server.stopBattle('log:cancel', '测试取消');
    await until(() => logs.some(line => line.includes('] 战斗结束 ')));
    await delay(20);
    const ended = logs.filter(line => line.includes('] 战斗结束 '));
    assert.equal(ended.length, 1);
    assert.match(ended[0], /result=取消 winner=无.*reason=测试取消$/);
  });
}

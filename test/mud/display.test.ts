import test from 'node:test';
import assert from 'node:assert/strict';
import { FightClient, FightMud } from '@mosnpm/tb';
import type { fightMsg } from '@mosnpm/tb';
import type { FightClientUnit } from '@mosnpm/tb';
import { stateText } from '../../src/client/mudClient';
import { MudReport } from '../../src/client/mud/report';

function snapshot(): FightClientUnit {
  return {
    uid: 1, dataId: 311, pos: 10, dead: false,
    display: { name: '刀客', wugong: 0, neigong: 0, qinggong: 0 },
    point: { hp: 78, hpMax: 320, mp: 50, mpMax: 50, sp: 9.36, spMax: 100 },
    buffs: [],
  };
}

// 隐藏怒气和集气增减描写后仍同步精确资源，战况显示整数，原始消息保持不变。
test('终端省略怒气和集气变化描写，仍更新SP与JP战况数值', () => {
  const report = new MudReport(() => {}, false);
  const unit = snapshot();
  unit.point.jp = 0;
  unit.point.jpMax = 10;
  const messages: fightMsg[] = [
    ['start', 1], ['side', 0, [unit]],
    ['addPoint', 1, 'sp', 1.14, 12.180000000000001],
    ['costSp', 1, 2.46, 9.720000000000002],
    ['addPoint', 1, 'jp', 0.5, 0.5],
    ['costJp', 1, 0.25, 0.25],
  ];
  const original = structuredClone(messages);
  report.onMsg(messages);
  assert.doesNotMatch(report.toString(), /怒气|集气/);
  assert.equal(report.getRenderUnit(1)!.data.point.sp, 9.720000000000002);
  assert.equal(report.getRenderUnit(1)!.data.point.jp, 0.25);
  const client = new FightClient();
  client.onMsg(messages);
  assert.match(stateText(client), /SP 9\/100/);
  assert.match(stateText(client), /JP 0\/10/);
  assert.deepEqual(messages, original);
});

test('战况资源向下取整，未配置JP隐藏，保留原始小数', () => {
  const client = new FightClient();
  client.onMsg([['start', 1], ['side', 0, [snapshot()]]]);
  const text = stateText(client);
  assert.match(text, /SP 9\/100/);
  assert.doesNotMatch(text, /undefined|JP|9\.36/);
  assert.equal(client.getUnitById(1)?.point.sp, 9.36);
});

test('配置过的JP允许显示0/0，小数积累跨过整数时显示增长', () => {
  const unit = snapshot();
  unit.point.jp = 0;
  unit.point.jpMax = 0;
  const client = new FightClient();
  client.onMsg([['start', 1], ['side', 0, [unit]]]);
  assert.match(stateText(client), /JP 0\/0/);
  const point = client.getUnitById(1)!.point;
  point.jpMax = 10;
  point.jp = 0.5;
  assert.match(stateText(client), /JP 0\/10/);
  point.jp = 1.5;
  assert.match(stateText(client), /JP 1\/10/);
  assert.equal(point.jp, 1.5);
});

test('怒气及集气描写取整，消息和客户端资源仍保留小数', () => {
  const report = new FightMud(() => {}, false);
  const unit = snapshot();
  unit.point.jp = 0;
  unit.point.jpMax = 10;
  const messages: fightMsg[] = [
    ['start', 1], ['side', 0, [unit]],
    ['addPoint', 1, 'sp', 1.14, 12.180000000000001],
    ['addPoint', 1, 'jp', 0.5, 0.5],
    ['addPoint', 1, 'jp', 0.5, 1],
    ['costSp', 1, 2.46, 9.720000000000002],
    ['costJp', 1, 0.25, 0.75],
  ];
  const original = structuredClone(messages);
  report.onMsg(messages);
  const text = report.toString();
  assert.match(text, /增加 1 点怒气，当前怒气 12/);
  assert.match(text, /增加 0 点集气，当前集气 0/);
  assert.match(text, /增加 0 点集气，当前集气 1/);
  assert.match(text, /消耗 2 点怒气，剩余怒气 9/);
  assert.match(text, /消耗 0 点集气，剩余集气 0/);
  assert.doesNotMatch(text, /\d+\.\d+|undefined/);
  assert.deepEqual(messages, original);
  const point = report.getRenderUnit(1)!.data.point;
  assert.equal(point.sp, 9.720000000000002);
  assert.equal(point.jp, 0.75);
});

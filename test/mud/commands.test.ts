import test from 'node:test';
import assert from 'node:assert/strict';
import { FightCmdEnum as Cmd } from '@mosnpm/tb';
import { parseCommand, parseFightCommand, parseLoadPlayerCommand } from '../../src/client/mud/commands';

// loadplayer与lp接受一个非负安全整数，默认攻方只用于未显式指定队伍的战斗。
test('loadplayer指令及默认攻方支持简写、零ID和显式覆盖', () => {
  assert.equal(parseLoadPlayerCommand('loadplayer 123'), 123);
  assert.equal(parseLoadPlayerCommand(' LP 0 '), 0);
  assert.equal(parseLoadPlayerCommand('fight 361'), undefined);
  for (const line of ['lp', 'loadplayer', 'lp 1 2', 'lp -1', 'lp 1.5', 'lp abc', 'lp 9007199254740992']) {
    assert.throws(() => parseLoadPlayerCommand(line), line);
  }
  assert.equal(parseFightCommand('fight 361', 123).aside, 123);
  assert.equal(parseFightCommand('f 362', 0).aside, 0);
  assert.equal(parseFightCommand('fight 361 354 352 -12', 123).aside, 354);
});

test('大厅fight指令必须包含战斗ID，支持队伍和种子覆盖', () => {
  assert.deepEqual(parseFightCommand('fight 361'), { fightId: 361, aside: undefined, dside: undefined, seed: 0 });
  assert.deepEqual(parseFightCommand('FIGHT 361 351 352 -12'), { fightId: 361, aside: 351, dside: 352, seed: -12 });
  assert.deepEqual(parseFightCommand('f 351'), parseFightCommand('fight 351'));
  assert.deepEqual(parseFightCommand('F 361 351 352 -12'), parseFightCommand('fight 361 351 352 -12'));
  for (const line of ['fight', 'fight abc', 'fight -1', 'fight 361 351 352 0 1', 'a 361', 'f', 'f abc', 'f -1', 'f 1 2 3 4 5']) {
    assert.throws(() => parseFightCommand(line), line);
  }
});

test('终端指令映射到tb输入，目标使用UID，召唤使用配置ID', () => {
  assert.deepEqual(parseCommand(''), { cmd: Cmd.attack });
  assert.deepEqual(parseCommand('a 12'), { cmd: Cmd.attack, target: 12 });
  assert.deepEqual(parseCommand('s 101 12'), { cmd: Cmd.skill, skill: 101, target: 12 });
  assert.deepEqual(parseCommand('d'), { cmd: Cmd.defend });
  assert.deepEqual(parseCommand('p 12'), { cmd: Cmd.protect, target: 12 });
  assert.deepEqual(parseCommand('r'), { cmd: Cmd.runaway });
  assert.deepEqual(parseCommand('summon 321'), { cmd: Cmd.summon, summon: 321 });
  assert.deepEqual(parseCommand('dismiss 12'), { cmd: Cmd.dismiss, target: 12 });
  for (const line of ['s', 's 1 2 3', 'a -1', 'a 1.5', 'p', 'd 1', 'summon abc', 'a 9007199254740992', 'unknown', 'constructor']) {
    assert.throws(() => parseCommand(line), line);
  }
});

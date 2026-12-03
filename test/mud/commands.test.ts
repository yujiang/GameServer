import test from 'node:test';
import assert from 'node:assert/strict';
import { FightCmdEnum as Cmd } from '@mosnpm/tb';
import { parseCommand, parseFightCommand, parseChatCommand } from '../../src/client/mud/commands';

test('聊天保留消息大小写和内部空格，校验玩家ID和非空消息', () => {
  assert.deepEqual(parseChatCommand(' chat 456 Hello  世界 '), { playerId: 456, message: 'Hello  世界' });
  assert.deepEqual(parseChatCommand('bcChat Hello  World'), { message: 'Hello  World' });
  assert.deepEqual(parseChatCommand('CHAT 0 Hi'), { playerId: 0, message: 'Hi' });
  assert.equal(parseChatCommand('fight 361'), undefined);
  assert.equal(parseChatCommand('chatty 123 Hi'), undefined);
  for (const line of ['chat', 'chat 1', 'chat -1 Hi', 'chat 1.5 Hi', 'chat abc Hi', 'chat 9007199254740992 Hi', 'bcChat', 'bcChat   ']) {
    assert.throws(() => parseChatCommand(line), line);
  }
});

test('大厅开战指令只接收战斗ID，支持完整命令和简写', () => {
  for (const command of ['start_fight', 'fight', 'f', 'FIGHT']) assert.equal(parseFightCommand(command + ' 361'), 361);
  assert.equal(parseFightCommand('f 0'), 0);
});

test('大厅开战拒绝缺失、非法ID及额外队伍或种子参数', () => {
  for (const line of ['fight', 'fight abc', 'fight -1', 'fight 1.5', 'fight 361 351', 'fight 361 351 352 -12', 'a 361', 'start_fight', 'start_fight 9007199254740992']) {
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

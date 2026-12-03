import test from 'node:test';
import assert from 'node:assert/strict';
import { FightClient, initBuffs } from '@mosnpm/tb';
import type { FightClientUnit } from '@mosnpm/tb';
import { stateText } from '../../src/client/mud/state';
import { textWidth, fitText, wrapText } from '../../src/client/mud/text';

function unit(uid: number, name: string, pos: number): FightClientUnit {
  return {
    uid, pos, dataId: uid, dead: false,
    display: { name, wugong: 0, neigong: 0, qinggong: 0 },
    point: { hp: 78, hpMax: 320, mp: 50, mpMax: 50 }, buffs: [],
  };
}

function board(): FightClient {
  const client = new FightClient();
  client.onMsg([
    ['start', 1],
    ['side', 0, [unit(1, '甲后', 6), unit(2, '甲前', 0), unit(3, '医者', 4)]],
    ['side', 1, [unit(4, '乙前', 2), unit(5, '乙后', 8)]],
    ['turn', 3],
  ]);
  client.actor = 2;
  client.actions = [{ id: 1, uid: 1 }, { id: 2, uid: 3, inserted: true }];
  client.nextActions = [{ id: 3, uid: 4 }, { id: 4, uid: 2 }];
  return client;
}

// 简洁战况只在卡片保留操作UID，行动条只显示名字，资源条不重复数字，Buff直接显示名称。
test('战况隐藏行动条编号、生命法力数字和位置，卡片直接显示Buff名称', () => {
  initBuffs([{ id: 201, name: '越战越勇', type: 'normal' } as any]);
  const client = board();
  client.getUnitById(2)!.buffs = [[201, 1]];
  const text = stateText(client);
  assert.match(text, /甲后 -> 医者\[追加\]/);
  assert.match(text, /乙前 -> 甲前/);
  assert.doesNotMatch(text, /\(#\d+\)|HP \d|MP \d|位置\d|Buff:\d|Buff #/);
  assert.match(text, /\[越战越勇\]/);
  assert.doesNotMatch(text, /buff:/i);
  assert.match(text, /\[#+\.+\]/);
  assert.match(text, />#2 甲前/);
});

// 攻击方在右、防守方在左，双方前排靠近中线，逻辑对位位于同一横排。
test('3x3战况按真实站位排布左右阵地和两条行动条', () => {
  const client = board();
  const before = structuredClone(client.sides);
  const text = stateText(client);
  assert.match(text, /战况 第3回合  3x3/);
  assert.doesNotMatch(text, /本回合行动条|下回合行动条/);
  assert.doesNotMatch(text, /攻击方|防守方|后排|前排/);
  assert.match(text, /医者\[追加\]/);
  const row = text.split('\n').find(line => line.includes('甲后') && line.includes('甲前') && line.includes('乙前') && line.includes('乙后'));
  assert.ok(row);
  const [, left, right] = row.split('|');
  assert.ok(left.includes('乙前') && left.includes('乙后'));
  assert.ok(right.includes('甲前') && right.includes('甲后'));
  assert.ok(left.indexOf('乙后') < left.indexOf('乙前'));
  assert.ok(right.indexOf('甲前') < right.indexOf('甲后'));
  assert.match(text, />#2 甲前/);
  assert.match(text, /> 当前行动：甲前/);
  assert.deepEqual(client.sides, before);
});

// 空场仍绘制双方全部九个位置，空位不会被后续单位挤占。
test('空场保留两边18个格子，窄终端与中文名称保持边框对齐', () => {
  const empty = stateText(new FightClient(), { columns: 80 });
  assert.equal((empty.match(/\./g) ?? []).length, 18);
  for (const columns of [80, 132]) {
    const text = stateText(board(), { columns });
    const lines = text.split('\n').filter(line => line.startsWith('|') || line.startsWith('+'));
    assert.ok(lines.every(line => textWidth(line) === textWidth(lines[0])));
    assert.ok(lines.every(line => textWidth(line) <= columns));
  }
});

// 红蓝条使用独立ANSI颜色，零生命和满法力的比例正确，颜色不影响终端列宽。
test('资源条支持红蓝颜色、死亡标记和0/0，保持原始小数资源不变', () => {
  const client = board();
  const target = client.getUnitById(2)!;
  target.dead = true;
  Object.assign(target.point, { hp: 0, sp: 9.36, spMax: 100, jp: 0, jpMax: 0 });
  const text = stateText(client, { columns: 132, color: true });
  assert.match(text, /\x1b\[31m\[\.{10}\] *\x1b\[0m/);
  assert.match(text, /\x1b\[34m\[#{10}\] *\x1b\[0m/);
  assert.match(text, /\[死亡\]#2/);
  assert.match(text, /SP 9\/100/);
  assert.match(text, /JP 0\/0/);
  assert.doesNotMatch(text, /undefined|NaN|9\.36/);
  assert.equal(target.point.sp, 9.36);
  assert.equal(text.replace(/\x1b\[[0-9;]*m/g, ''), stateText(client, { columns: 132 }));
});

// 非九宫格战斗使用服务端尺寸，越界配置单独列出，避免单位被静默丢弃。
test('支持实际地图尺寸并列出越界单位', () => {
  const client = board();
  client.getUnitById(1)!.pos = 24;
  assert.match(stateText(client), /阵外 #1 甲后/);
  const text = stateText(client, { map: [5, 5] });
  assert.match(text, /5x5/);
  assert.doesNotMatch(text, /阵外 #1/);
  assert.match(text, /#1 甲后/);
});

// 中文、表情和组合字符按显示列宽处理，长名称截断、行动条换行均保持字符完整。
test('终端文字按显示宽度裁切和换行', () => {
  assert.equal(textWidth('刀客A'), 5);
  assert.equal(textWidth('e\u0301'), 1);
  assert.equal(textWidth('👨‍👩‍👦'), 2);
  assert.equal(textWidth(fitText('超级长的刀客', 8)), 8);
  const lines = wrapText('刀客(#1) -> 医者(#2)', 10);
  assert.ok(lines.every(line => textWidth(line) <= 10));
  assert.equal(lines.join(''), '刀客(#1) -> 医者(#2)');
});

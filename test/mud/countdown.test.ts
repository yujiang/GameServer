import test from 'node:test';
import assert from 'node:assert/strict';
import { WestCountdown } from '../../src/client/mud/countdown';
import type { InputWindow } from '../../src/fight/shared/protocol';

const window: InputWindow = {
  fid: 1, requestId: 1, turn: 1, mode: 'west', remainingMs: 2500,
  units: [{ uid: 1, name: '刀客', skills: [], summons: [] }],
};

test('西游倒计时按服务端剩余时长刷新，同轮提交不重置，归零后停止计时', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let now = 0;
  const ticks: (number | undefined)[] = [];
  const countdown = new WestCountdown(seconds => ticks.push(seconds), () => now);
  t.after(() => countdown.stop());
  countdown.update(window);
  assert.deepEqual(ticks, [3]);
  now = 600;
  t.mock.timers.tick(100);
  assert.deepEqual(ticks, [3, 2]);
  countdown.update({ ...window, remainingMs: 1900 });
  assert.deepEqual(ticks, [3, 2]);
  now = 1600;
  t.mock.timers.tick(100);
  now = 2600;
  t.mock.timers.tick(100);
  assert.deepEqual(ticks, [3, 2, 1, 0]);
  now = 9999;
  t.mock.timers.tick(10000);
  assert.deepEqual(ticks, [3, 2, 1, 0]);
});

test('收齐指令、结束及非西游窗口清除倒计时，下轮使用新的时限', t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const ticks: (number | undefined)[] = [];
  const countdown = new WestCountdown(seconds => ticks.push(seconds), () => 0);
  countdown.update(window);
  countdown.update({ ...window, units: [] });
  assert.deepEqual(ticks, [3, undefined]);
  countdown.update({ ...window, turn: 2, requestId: 2, remainingMs: 10000 });
  assert.equal(ticks.at(-1), 10);
  countdown.stop();
  const count = ticks.length;
  t.mock.timers.tick(30000);
  assert.equal(ticks.length, count);
  countdown.update({ ...window, mode: 'pc' });
  countdown.update({ ...window, remainingMs: undefined });
  assert.equal(ticks.length, count);
});

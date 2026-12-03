import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FightClient, FightMud } from '@mosnpm/tb';
import { stateText } from '../../src/client/mudClient';

for (const jp of [undefined, 3.9]) {
	// 测试：网络终端战况将资源和上限显示为整数，未启用JP时隐藏该栏，且不改变客户端精度。
	test(`stateText: integer resources and optional JP (${jp})`, () => {
		const client = new FightClient();
		client.onMsg([
			['start', 1],
			['side', 0, [{ uid: 1, pos: 10, dead: false, display: { name: '刀客' }, point: { hp: 78.9, hpMax: 320.8, mp: 50.9, mpMax: 50.9, sp: 9.36, spMax: 100.8, ...(jp === undefined ? {} : { jp, jpMax: 10.9 }) }, buffs: [] }]],
		]);
		const before = structuredClone(client.sides);
		const text = stateText(client);
		assert.doesNotMatch(text, /HP \d|MP \d/);
		assert.match(text, /\[#+\.+\]/);
		assert.match(text, /SP 9\/100/);
		assert.doesNotMatch(text, /undefined|NaN|\d+\.\d+/);
		if (jp === undefined) assert.doesNotMatch(text, /JP/);
		else assert.match(text, /JP 3\/10/);
		assert.deepEqual(client.sides, before);
	});
}

// 测试：网络终端实际安装的tb包也将怒气增长日志显示为整数，避免只修源码而仍使用旧包。
test('installed tb: rage log uses integer resource formatting', () => {
	const report = new FightMud(() => {}, false);
	report.onMsg(['addPoint', 2, 'sp', 2.46, 11.77]);
	assert.match(report.toString(), /增加 2 点怒气，当前怒气 11/);
	assert.doesNotMatch(report.toString(), /\d+\.\d+|undefined/);
});

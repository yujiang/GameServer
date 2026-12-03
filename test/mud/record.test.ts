import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRecordCommand } from '../../src/client/mud/record-command';

// 录像查询和回放只在大厅解析，r为record简写，参数必须是有效编号。
test('录像大厅命令支持列表、完整命令和简写', () => {
  assert.deepEqual(parseRecordCommand('rlist 351'), { command: 'rlist', fightId: 351 });
  assert.deepEqual(parseRecordCommand('record 351 1'), { command: 'record', fightId: 351, index: 1 });
  assert.deepEqual(parseRecordCommand('R 351 1'), parseRecordCommand('record 351 1'));
  assert.equal(parseRecordCommand('fight 361'), undefined);
  assert.deepEqual(parseRecordCommand('toplist 351'), { command: 'toplist', fightId: 351 });
  assert.deepEqual(parseRecordCommand('TOPRECORD 351 1'), { command: 'toprecord', fightId: 351, index: 1 });
  for (const line of ['rlist', 'rlist 1 2', 'rlist ../a', 'r 351', 'record 351 0', 'r -1 1', 'r 351 1.5', 'r 1 1 2', 'toplist', 'toplist 1 2', 'toprecord 351', 'toprecord 351 0']) {
    assert.throws(() => parseRecordCommand(line), line);
  }
});

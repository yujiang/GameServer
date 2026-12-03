import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { createSliceLogger } from '@mosnpm/litesocket';
import { GameData } from '../src/GameData';
import { GameServer } from '../src/game/GameServer';
import { FightServer } from '../src/fight/server';
import { OK } from '../src/fight/shared/protocol';

test('进程共享表只加载一次，Game和Fight共用只读数据，每场战斗使用独立快照', context => {
    const fs: typeof import('node:fs') = require('node:fs');
    const read = fs.readFileSync;
    const reads = new Map<string, number>();
    context.mock.method(fs, 'readFileSync', (...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].endsWith('_xls.json')) reads.set(args[0], (reads.get(args[0]) ?? 0) + 1);
        return Reflect.apply(read, fs, args);
    });
    const data = GameData.init();
    assert(reads.size > 0);
    const logger = createSliceLogger();
    const games = [1, 2].map(id => new GameServer(id, logger, {}, {}, { globalId: 1 }));
    const fights = [1, 2].map(() => new FightServer({ globalId: 1, actionMs: 0, logger }));
    context.after(() => { for (const game of games) game.gate.destroy('test cleanup'); for (const fight of fights) fight.close(); });
    assert.equal(GameData.init(data.directory), data, 'real path and resource junction share one data context');
    for (const game of games) assert.equal(game.context.fights.tables, data.tables);
    for (const fight of fights) assert.equal(fight.tables, data.tables);
    assert([...reads.values()].every(count => count === 1), 'each JSON table is read once despite multiple servers');
    assert(Object.isFrozen(data.tables));
    assert(Object.isFrozen(data.tables.fight[361]));
    assert(Object.isFrozen(data.tables.user[311].skills));
    assert.throws(() => { data.tables.fight[361].name = '禁止修改共享表'; }, TypeError);

    const fight = fights[0];
    assert.equal(fight.startBattle({ id: 'first', notify: () => {} }, { fightId: 361, waitRender: true })[0], OK);
    assert.equal(fight.startBattle({ id: 'second', notify: () => {} }, { fightId: 361, waitRender: true })[0], OK);
    const first = fight.sessions.get('first');
    const second = fight.sessions.get('second');
    assert.notEqual(first.tables, second.tables);
    assert.notEqual(first.tables, data.tables);
    const baseName = data.tables.user[311].name;
    first.tables.user[311].name = '本场玩家快照';
    assert.equal(second.tables.user[311].name, baseName);
    assert.equal(data.tables.user[311].name, baseName);
    assert([...reads.values()].every(count => count === 1), 'creating battles does not reread resources');
});

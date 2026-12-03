import { FightMsgEnum } from '../src/MsgGame';
import { strict as assert } from 'node:assert';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, TestContext } from 'node:test';
import { createSliceLogger, ErrorEnum } from '@mosnpm/litesocket';
import { GameClient } from '../src/client/GameClient';
import { GameServer } from '../src/game/GameServer';
import { GateServer } from '../src/gate/GateServer';
import { start, StartConfig } from '../src/start';
import { within } from './helpers';

async function configFile(context: TestContext, config: unknown) {
    const directory = await mkdtemp(join(tmpdir(), 'game-server-start-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'config.json');
    await writeFile(file, JSON.stringify(config));
    return file;
}

const devConfig: StartConfig = {
    mode: 'dev',
    fightGlobalId: 1,
    fightNum: 0,
    gate: { open: true, portGame: 0, portClient: 0, portFight: 0 },
    games: [{ id: 11 }, { id: 22 }],
};

test('dev startup registers multiple games and supports client login and shutdown', async context => {
    const servers = await within(start(await configFile(context, devConfig)), 'dev startup');
    context.after(() => servers.stop());
    assert.deepEqual(servers.games.map(game => game.id), [11, 22]);
    for (const game of servers.games) assert(servers.gate.games.findGame(game.id));
    const client = new GameClient('startup-test', createSliceLogger(), { checktimeout: true });
    context.after(() => client.destroy('test cleanup'));
    assert((await client.connectServer(`ws://127.0.0.1:${servers.gate.clients.io.port}`, () => {}))[0]);
    assert.deepEqual(await client.login(), [ErrorEnum.ErrorOk]);
    assert.deepEqual(await client.enterGame(22, 123), [ErrorEnum.ErrorOk]);
    servers.stop();
    servers.stop();
    assert.equal(servers.gate.clients.io, undefined);
    assert.equal(servers.gate.games.io, undefined);
    for (const game of servers.games) assert.equal(game.gate.socket, undefined);
});

async function availableGamePort(): Promise<number> {
    for (let port = 900; port < 1000; port++) {
        const probe = createServer();
        const available = await new Promise<boolean>(resolve => {
            probe.once('error', () => resolve(false));
            probe.listen(port, () => probe.close(() => resolve(true)));
        });
        if (available) return port;
    }
    throw new Error('No available game port in 900-999');
}

test('release starts a gate and a game independently', async context => {
    const gateConfig: StartConfig = {
        mode: 'release',
        fightGlobalId: 1,
        fightNum: 0,
        gate: { open: true, portGame: await availableGamePort(), portClient: 0, portFight: 0 },
        games: [],
    };
    const gate = await within(start(await configFile(context, gateConfig)), 'release gate');
    context.after(() => gate.stop());
    const gameConfig: StartConfig = {
        ...gateConfig,
        FightServerNum: 2,
        gate: { ...gateConfig.gate, open: false },
        games: [{ id: 33 }],
    };
    const game = await within(start(await configFile(context, gameConfig)), 'release game');
    context.after(() => game.stop());
    assert.equal(game.gate, undefined);
    assert.equal(gate.games.length, 0);
    assert(gate.gate.games.findGame(33));
    assert.equal(game.games[0].context.fights.FightServerNum, 2);
    assert.equal(game.fights.length, 0, 'FightServerNum只配置委托数量，不启动本地Fight');
});

test('startup rejects invalid configurations before listening', async context => {
    for (const config of [
        null,
        { ...devConfig, mode: 'unknown' },
        { ...devConfig, gate: { ...devConfig.gate, open: false } },
        { ...devConfig, gate: { ...devConfig.gate, portGame: 1000 } },
        { ...devConfig, gate: { ...devConfig.gate, portClient: 999 } },
        { ...devConfig, games: [{ id: 1 }, { id: 1 }] },
        { ...devConfig, games: [{ id: 0 }] },
        { ...devConfig, mode: 'release' },
        { ...devConfig, mode: 'release', gate: { open: false, portGame: 100, portClient: 2000 }, games: [] as StartConfig['games'] },
    ]) {
        await assert.rejects(start(await configFile(context, config)), /Invalid start config:/);
    }
    const file = await configFile(context, {});
    await writeFile(file, '{');
    await assert.rejects(start(file), SyntaxError);
    await assert.rejects(start(`${file}.missing`), /ENOENT/);
});

test('startup failure closes the gate and games already created', async context => {
    let gate: GateServer;
    const games: GameServer[] = [];
    const gateStart = GateServer.prototype.start;
    const gameStart = GameServer.prototype.start;
    context.mock.method(GateServer.prototype, 'start', function (this: GateServer, ...args: Parameters<GateServer['start']>) {
        gate = this;
        return gateStart.apply(this, args);
    });
    context.mock.method(GameServer.prototype, 'start', function (this: GameServer, url: string) {
        games.push(this);
        return this.id === 22 ? Promise.resolve(false) : gameStart.call(this, url);
    });
    await assert.rejects(within(start(await configFile(context, devConfig)), 'failed startup'), /Game 22 failed/);
    assert.equal(gate.clients.io, undefined);
    assert.equal(gate.games.io, undefined);
    assert.equal(games.length, 2);
    for (const game of games) assert.equal(game.gate.socket, undefined);
});

test('dev启动入口同时启动Gate、Game和两个Fight', async context => {
    const config = { ...devConfig, fightNum: 2, FightServerNum: 2, fightGlobalId: 1 };
    const servers = await within(start(await configFile(context, config)), 'dev fights startup');
    context.after(() => servers.stop());
    assert.equal(servers.fights.length, 2);
    assert.equal(servers.gate.fights.workers.size, 2);
    for (const game of servers.games) assert.equal(game.context.fights.FightServerNum, 2);
    for (const worker of servers.fights) assert.equal(worker.fights.globalId, 1);
    servers.stop();
    assert.equal(servers.gate.fights.io, undefined);
});

test('release启动入口允许单独启动一个Fight并向Gate注册', async context => {
    const gateConfig: StartConfig = {
        mode: 'release', gate: { open: true, portGame: await availableGamePort(), portClient: 0, portFight: 0 },
        games: [], fightNum: 0, fightGlobalId: 1,
    };
    const gate = await within(start(await configFile(context, gateConfig)), 'release gate for fight');
    context.after(() => gate.stop());
    const fightConfig: StartConfig = {
        ...gateConfig, gate: { ...gateConfig.gate, open: false, portFight: gate.gate.fights.io.port },
        fightNum: 1, fightIdStart: 23,
    };
    const fights = await within(start(await configFile(context, fightConfig)), 'release fight process');
    context.after(() => fights.stop());
    assert.equal(fights.gate, undefined);
    assert.equal(fights.games.length, 0);
    assert(gate.gate.fights.workers.has(23));
});

test('日志配置按字段继承全局值，Gate/Game/Fight可单独覆盖', async context => {
    const entries: { method: string; args: unknown[] }[] = [];
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
        context.mock.method(console, method, (...args: unknown[]) => { entries.push({ method, args }); });
    }
    const config: StartConfig = {
        ...devConfig,
        log: { level: 'warn', network: 'off' },
        gate: { ...devConfig.gate, log: { level: 'info' } },
        games: [{ id: 11, log: { network: 'debug' } }, { id: 22 }],
        fights: [{ id: 7, log: { level: 'info' } }, { id: 8 }],
        fightGlobalId: 1,
    };
    const servers = await within(start(await configFile(context, config)), 'logging startup');
    context.after(() => servers.stop());
    for (const worker of servers.fights) {
        assert.equal(worker.fights.startBattle({ id: 'log-proof', notify: () => {} }, { fightId: 361 })[0], 0);
        worker.fights.stopBattle('log-proof', '日志验证结束');
    }
    servers.games[0].gate.logger.debug('visible-wire-log');
    servers.games[1].gate.logger.error('hidden-wire-error');
    assert(entries.some(entry => entry.args[0] === '[Gate]' && String(entry.args[1]).includes('Gate ready')));
    assert(entries.some(entry => entry.args[0] === '[Fight7]' && String(entry.args[1]).includes('战斗启动')));
    assert(!entries.some(entry => entry.args[0] === '[Fight8]'));
    assert(entries.some(entry => entry.args[0] === '[Game11:net]' && entry.args[1] === 'visible-wire-log'));
    assert(!entries.some(entry => entry.args[0] === '[Game22:net]'));
    assert(!entries.some(entry => entry.args[0] === '[Game11]'));
    assert(!entries.some(entry => entry.args[0] === '[GateGames]' || entry.args[0] === '[GateClients]'));
    assert.deepEqual(servers.fights.map(fight => fight.id), [7, 8]);
    servers.stop();
});

test('日志级别和单个Fight配置非法时在启动前拒绝', async context => {
    for (const config of [
        { ...devConfig, log: { level: 'verbose' } },
        { ...devConfig, log: false },
        { ...devConfig, gate: { ...devConfig.gate, log: { network: 'everything' } } },
        { ...devConfig, games: [{ id: 1, log: { level: 1 } }] },
        { ...devConfig, fights: [{ id: 1, log: { network: 'bad' } }] },
        { ...devConfig, fights: [{ id: 1 }, { id: 1 }] },
        { ...devConfig, FightServerNum: -1 },
        { ...devConfig, FightServerNum: 1.5 },
        { ...devConfig, FightServerNum: '2' },
        { ...devConfig, FightServerNum: [1, 2] },
    ]) {
        await assert.rejects(start(await configFile(context, config)), /Invalid start config:/);
    }
});

test('Game启动前已加载战斗数据，首次玩家请求不再读取表格', async context => {
    const fs: typeof import('node:fs') = require('node:fs');
    const read = fs.readFileSync;
    let tableReads = 0;
    context.mock.method(fs, 'readFileSync', (...args: unknown[]) => {
        if (typeof args[0] === 'string' && args[0].endsWith('_xls.json')) tableReads++;
        return Reflect.apply(read, fs, args);
    });
    const servers = await within(start(await configFile(context, { ...devConfig, fightGlobalId: 1 })), 'startup table initialization');
    context.after(() => servers.stop());
    assert(servers.games[0].context.fights.tables.fight[361], 'Game data must be available before startup returns');
    assert.equal(servers.games[0].context.fights.tables, servers.games[1].context.fights.tables);
    const initializedReads = tableReads;
    const client = new GameClient('init-test', createSliceLogger(), { checktimeout: true });
    context.after(() => client.destroy('test cleanup'));
    assert((await client.connectServer(`ws://127.0.0.1:${servers.gate.clients.io.port}`, () => {}))[0]);
    assert.deepEqual(await client.login(), [ErrorEnum.ErrorOk]);
    assert.deepEqual(await client.enterGame(11, 123), [ErrorEnum.ErrorOk]);
    const catalog = await client.asendCallback(FightMsgEnum.Catalog);
    assert.equal(catalog[0], ErrorEnum.ErrorOk);
    assert.equal(catalog[1].globalId, 1);
    assert.equal(tableReads, initializedReads, 'login and first catalog request must reuse initialized tables');
});

test('全局战斗配置非法时在创建Gate监听之前失败', async context => {
    let listens = 0;
    context.mock.method(GateServer.prototype, 'start', async () => {
        listens++;
        throw new Error('不应在数据校验之前开始监听');
    });
    await assert.rejects(start(await configFile(context, { ...devConfig, fightGlobalId: 999999 })), /未知 fight_global/);
    assert.equal(listens, 0);
});

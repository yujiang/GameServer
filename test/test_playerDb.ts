import { strict as assert } from 'node:assert';
import { test, TestContext } from 'node:test';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSliceLogger } from '@mosnpm/litesocket';
import { GameServer } from '../src/game/GameServer';
import { GateServer } from '../src/gate/GateServer';
import { GameClient } from '../src/client/GameClient';
import { FightWorker } from '../src/fight/FightWorker';
import { Player } from '../src/game/player/Player';
import { DB, FileDB } from '../src/game/db';
import { FightMsgEnum } from '../src/MsgGame';
import { fightSessionKey } from '../src/fight/shared/gate';
import type { FightSettlement } from '../src/fight/shared/gate';
import { FAILED, OK } from '../src/fight/shared/protocol';
import { deferred, waitUntil } from './helpers';

const json = (value: unknown) => JSON.parse(JSON.stringify(value));

async function setup(context: TestContext, fight = false, globalId = 1, db?: DB) {
    const logger = createSliceLogger();
    const gate = new GateServer(1, logger, logger);
    const games: GameServer[] = [];
    const clients: GameClient[] = [];
    const worker = fight ? new FightWorker(1, logger, { globalId, actionMs: 0, logger }) : undefined;
    context.after(() => {
        clients.forEach(client => client.destroy('test cleanup'));
        worker?.close();
        games.forEach(game => game.gate.destroy('test cleanup'));
        gate.close();
    });
    assert.deepEqual(await gate.start(0, {}, 0, {}, 0), [true]);
    const createGame = async () => {
        const game = new GameServer(
            10,
            logger,
            { checktimeout: true },
            {},
            { globalId, FightServerNum: fight ? 1 : 0 },
            db,
        );
        games.push(game);
        assert(await game.start(`ws://127.0.0.1:${gate.games.io.port}`));
        return game;
    };

    const game = await createGame();
    if (worker) assert(await worker.start(`ws://127.0.0.1:${gate.fights.io.port}`));
    const connect = async () => {
        const client = new GameClient('db-player', logger, { checktimeout: true });
        clients.push(client);
        assert((await client.connectServer(`ws://127.0.0.1:${gate.clients.io.port}`, () => {}))[0]);
        assert.deepEqual(await client.login(), [OK]);
        return client;
    };

    return { gate, game, worker, connect, createGame };
}

test('文件DB支持空记录、覆盖保存、Game隔离和JSON错误上报', async () => {
    assert.equal(await new FileDB(10).loadPlayer(123), undefined);
    await new FileDB(10).save('playerid', 2);
    await new FileDB(10).save('playerid', 3);
    await new FileDB(20).save('playerid', 8);
    assert.equal(await new FileDB(10).load('playerid'), 3);
    assert.equal(await new FileDB(20).load('playerid'), 8);
    const directory = join(process.env.GAME_DB_DIR!, '10');
    assert.deepEqual(await readdir(directory), ['playerid.json']);
    await writeFile(join(directory, 'player_123.json'), '{broken');
    await assert.rejects(new FileDB(10).loadPlayer(123), SyntaxError);
    await assert.rejects(new FileDB(10).save('../outside', {}), /非法数据库键/);
});

test('Game可注入其他DB，角色计数器和玩家加载保存均使用该实例', async context => {
    class MemoryDB extends DB {
        private readonly records = new Map<string, unknown>();

        async load<T = unknown>(key: string): Promise<T | undefined> {
            return structuredClone(this.records.get(key)) as T | undefined;
        }

        async save(key: string, value: unknown): Promise<void> {
            this.records.set(key, structuredClone(value));
        }
    }

    const db = new MemoryDB();
    await db.save('playerid', 5);
    const { game, connect } = await setup(context, false, 1, db);
    assert.equal(game.context.db, db);
    assert.equal(await game.context.genPlayerId(), 50010);
    assert.equal(await db.load('playerid'), 6);

    const client = await connect();
    assert.deepEqual(await client.enterGame(10, 123), [OK]);
    game.context.players.findPlayer(123).fightWins = 4;
    assert.deepEqual(await client.exit(), [OK]);
    assert.deepEqual(json(await db.loadPlayer(123)), { fightWins: 4, fightLosses: 0 });
    const replacement = await connect();
    assert.deepEqual(await replacement.enterGame(10, 123), [OK]);
    assert.equal(game.context.players.findPlayer(123).fightWins, 4);
    assert.deepEqual(await replacement.exit(), [OK]);
});

test('无存档可进入并保存空玩家；保存失败保留在线状态，重试后退出', async context => {
    const { game, connect } = await setup(context);
    const client = await connect();
    assert.equal(game.context.playerid, 1);
    assert.deepEqual(await client.enterGame(10, 123), [OK]);
    const player = game.context.players.findPlayer(123);
    assert.equal(player.attr, undefined);
    const save = context.mock.method(player, 'save', async () => {
        throw new Error('模拟写盘失败');
    });
    const failed = await client.exit();
    assert.equal(failed[0], FAILED);
    assert.match(failed[1], /模拟写盘失败/);
    assert.equal(game.context.players.findPlayer(123), player);
    assert.equal(player.exiting, false);
    assert.equal(client.gameid, 10);
    save.mock.restore();
    assert.deepEqual(await client.exit(), [OK]);
    assert.equal(game.context.players.findPlayer(123), undefined);
    assert.deepEqual(await new FileDB(10).loadPlayer(123), { fightWins: 0, fightLosses: 0 });
});

test('退出保存各部位、血蓝、出战ID与胜负；Game重建后加载即可开战', async context => {
    const { gate, game, connect, createGame } = await setup(context, true);
    const client = await connect();
    assert.deepEqual(await client.enterGame(10, 123), [OK]);
    assert.deepEqual(await client.initFightData(315), [OK]);
    const player = game.context.players.findPlayer(123);
    player.attr.setHpMp(123, 7);
    player.summon.summons[0].setHpMp(45, 3);
    player.solider.soldiers[0].setHpMp(33, 1);
    player.fightWins = 2;
    player.fightLosses = 1;
    const expected = json(player.saveData());
    assert.deepEqual(await client.exit(), [OK]);
    assert.deepEqual(await new FileDB(10).loadPlayer(123), expected);
    const stored = JSON.parse(await readFile(join((game.context.db as FileDB).directory, '10/player_123.json'), 'utf8'));
    assert.deepEqual(Object.keys(stored).sort(), ['attr', 'fightLosses', 'fightWins', 'solider', 'summon']);
    game.gate.destroy('restart game');
    await waitUntil(() => !gate.games.findGame(10), 'old Game disconnected');
    const restarted = await createGame();
    const replacement = await connect();
    assert.deepEqual(await replacement.enterGame(10, 123), [OK]);
    const loaded = restarted.context.players.findPlayer(123);
    assert.notEqual(loaded, player);
    assert.deepEqual(json(loaded.saveData()), expected);
    assert.equal(loaded.summon.player, loaded);
    assert.equal(loaded.solider.player, loaded);
    assert.equal(loaded.summon.fightSummon, loaded.summon.summons[0].getId());
    assert.equal((await replacement.asendCallback(FightMsgEnum.Start, 361))[0], OK);
    assert.deepEqual(await replacement.asendCallback(FightMsgEnum.Stop), [OK]);
    assert.deepEqual(await replacement.exit(), [OK]);
});

test('加载错误不登记玩家、不覆盖坏存档，修正后可重试', async context => {
    const { game, connect } = await setup(context);
    const directory = join((game.context.db as FileDB).directory, '10');
    await mkdir(directory, { recursive: true });
    const file = join(directory, 'player_123.json');
    await writeFile(file, '{broken');
    const client = await connect();
    const result = await client.enterGame(10, 123);
    assert.equal(result[0], FAILED);
    assert.match(result[1], /loadPlayer失败/);
    assert.equal(game.context.players.findPlayer(123), undefined);
    assert.equal(game.context.players.findClient(client.getSocketId()), undefined);
    assert.equal(await readFile(file, 'utf8'), '{broken');
    await writeFile(file, '{"fightWins":4,"fightLosses":2}');
    assert.deepEqual(await client.enterGame(10, 123), [OK]);
    assert.equal(game.context.players.findPlayer(123).fightWins, 4);
});

test('异步加载期间拒绝重复进入，加载中断线最终存档退出', async context => {
    const { game, connect } = await setup(context);
    const first = await connect();
    const second = await connect();
    const entered = deferred<void>();
    const release = deferred<void>();
    const saved = deferred<void>();
    const save = Player.prototype.save;
    context.mock.method(Player.prototype, 'save', async function (this: Player) {
        await save.call(this);
        saved.resolve();
    });
    context.after(() => release.resolve());
    const load = Player.prototype.load;
    context.mock.method(Player.prototype, 'load', async function (this: Player) {
        entered.resolve();
        await release.promise;
        await load.call(this);
    });
    const entering = first.enterGame(10, 123);
    await entered.promise;
    assert.equal((await second.enterGame(10, 123))[0], FAILED);
    assert.equal(game.context.players.findPlayer(123), undefined);
    const firstId = first.getSocketId();
    first.destroy('disconnect while loading');
    release.resolve();
    assert.notEqual((await entering)[0], OK);
    await saved.promise;
    // Gate 在加载回包后通知 Game 清理，存档完成后才能再次登录。
    await waitUntil(
        () => !game.context.players.findPlayer(123) && !game.context.players.findClient(firstId),
        'loaded player exited',
    );
    assert.equal(second.gameid, 0);
    assert.deepEqual(await new FileDB(10).loadPlayer(123), { fightWins: 0, fightLosses: 0 });
});

for (const globalId of [1, 2, 3])
    test(`global ${globalId} 战斗中不能退出；断线保留玩家，离线战斗结束后自动保存退出`, async context => {
        const { gate, game, worker, connect } = await setup(context, true, globalId);
        const client = await connect();
        assert.deepEqual(await client.enterGame(10, 123), [OK]);
        assert.deepEqual(await client.initFightData(314), [OK]);
        assert.equal((await client.asendCallback(FightMsgEnum.Start, 361))[0], OK);
        const player = game.context.players.findPlayer(123);
        const sessionId = player.fightsession;
        const finished = deferred<FightSettlement>();
        player.once('over', (result: FightSettlement) => finished.resolve(result));
        const key = fightSessionKey(10, sessionId);
        const rejected = await client.exit();
        assert.equal(rejected[0], FAILED);
        assert.match(rejected[1], /战斗中无法退出/);
        await assert.rejects(game.context.players.exitGame(123, 'kickoff'), /战斗中无法退出/);
        assert.equal(await new FileDB(10).loadPlayer(123), undefined);
        const offline = deferred<void>();
        const setOffline = context.mock.method(worker!.fights, 'setOffline', () => offline.resolve());
        client.destroy('disconnect during fight');
        await offline.promise;
        await waitUntil(() => player.disconnected, 'Game marked offline');
        assert.equal(game.context.players.findPlayer(123), player);
        assert.equal(game.context.players.findClient(player.clientid), player);
        assert.equal(player.fightsession, sessionId);
        assert(gate.fights.battles.has(key));
        const reconnect = await connect();
        assert.equal((await reconnect.enterGame(10, 123))[0], FAILED);
        setOffline.mock.restore();
        worker!.fights.setOffline(key);
        await waitUntil(() => !game.context.players.findPlayer(123), 'offline fight settled and saved');
        assert.equal((await finished.promise).result.cancelled, false);
        assert.equal(player.fightsession, undefined);
        assert.equal(player.fightWins + player.fightLosses, 1);
        assert.deepEqual(await new FileDB(10).loadPlayer(123), json(player.saveData()));
        assert.equal(gate.fights.battles.size, 0);
        assert.deepEqual(await reconnect.enterGame(10, 123), [OK]);
        assert.deepEqual(json(game.context.players.findPlayer(123).saveData()), json(player.saveData()));
    });

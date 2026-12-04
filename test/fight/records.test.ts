import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FightRecord, FightResultEnum, removeFight } from '@mosnpm/tb';
import { createSliceLogger } from '@mosnpm/litesocket';
import { GameServer } from '../../src/game/GameServer';
import { GateServer } from '../../src/gate/GateServer';
import { GameClient } from '../../src/client/GameClient';
import { FightMsgEnum } from '../../src/MsgGame';
import { FightServer } from '../../src/fight/server';
import { GlobalContext } from '../../src/game/GlobalContext';
import { Player } from '../../src/game/player/Player';
import { OK, FAILED } from '../../src/fight/shared/protocol';
import { waitUntil } from '../helpers';
import { globalIdFor } from './fixtures';

test('同一 FightServer 按委托 Game 隔离普通录像和首通名额，Game 查询保持归属', async t => {
    // 放在测试数据库根目录下，由 setup-db.cjs 统一清理。
    const recordDir = await mkdtemp(join(process.env.GAME_DB_DIR ?? tmpdir(), 'records-'));
    const globalId = globalIdFor('pc');
    const errors: unknown[] = [];
    const server = new FightServer({ globalId, recordDir, logger: { error: (...args) => errors.push(args) } });
    t.after(() => server.close());
    const completed: number[] = [];
    const games = [10, 20].map(gameId => new GlobalContext(gameId, undefined, { globalId, recordDir }));

    for (const game of games) {
        const player = new Player(game, 1, 123);
        player.initFightData(314);
        const id = `${game.gameid}:1`;
        const started = server.startBattle({
            id,
            notify: event => {
                if (event.type === 'finished') completed.push(game.gameid);
            },
        }, 361, {
            sessionId: 1,
            fightServerId: 1,
            gameId: game.gameid,
            clientId: 1,
            globalId,
            fightId: 361,
            player: { playerId: player.playerid, unit: player.buildFightUnit() },
        });
        assert.equal(started[0], OK);
        const session = server.sessions.get(id)!;
        t.after(() => removeFight(session.fight.fid, session.fight));
        assert.equal(session.fight.gameId, game.gameid);

        // 只替换战斗结果生成，保存、编号分配、Top 限额和查询均走真实 FightRecord。
        Object.defineProperty(session.fight, 'xls', {
            value: { ...session.fight.xls, autoRecord: true, Top: 1 },
        });
        session.loop.run = async () => {
            const record = FightRecord.create(session.fight);
            record.append(['start', session.fight.fid]);
            record.append(['end', FightResultEnum.attack, 1]);
            session.loop.record = record;
            session.fight.setWin(FightResultEnum.attack);
            return FightResultEnum.attack;
        };
    }

    await waitUntil(() => completed.length === 2, '录像保存和结算完成');
    for (const game of games) {
        for (const top of [false, true]) {
            assert.deepEqual(await game.fights.records(top, 361), [OK, ['f361_1.json']]);
            const [code, data] = await game.fights.records(top, 361, 1);
            assert.equal(code, OK);
            const record = data as FightRecord;
            assert.equal(record.gameId, game.gameid);
            assert.equal(await record.saveTop(1, recordDir), undefined, '各 Game 首通限额独立');
            const folder = top ? join(recordDir, 'top') : recordDir;
            const file = join(folder, String(game.gameid), 'f361_1.json');
            assert.equal(JSON.parse(await readFile(file, 'utf8')).gameId, game.gameid);
        }
        assert.equal((await game.fights.records(false, 361, 99))[0], FAILED);
    }
    assert.deepEqual((await readdir(recordDir)).sort(), ['10', '20', 'top']);
    assert.deepEqual(errors, []);
});

test('录像命令经 Gate 交给所属 Game，无 FightServer 在线也能查询', async t => {
    const recordDir = await mkdtemp(join(process.env.GAME_DB_DIR ?? tmpdir(), 'records-rpc-'));
    const globalId = globalIdFor('pc');
    const logger = createSliceLogger();
    const gate = new GateServer(1, logger, logger);
    const games: GameServer[] = [];
    const clients: GameClient[] = [];
    t.after(() => {
        clients.forEach(client => client.destroy('test cleanup'));
        games.forEach(game => game.gate.destroy('test cleanup'));
        gate.close();
    });
    assert.deepEqual(await gate.start(0, {}, 0, {}, 0), [true]);

    for (const gameId of [10, 20]) {
        const game = new GameServer(gameId, logger, { checktimeout: true }, {}, { globalId, recordDir });
        games.push(game);
        assert(await game.start(`ws://127.0.0.1:${gate.games.io.port}`));
        const client = new GameClient('record-query', logger, { checktimeout: true });
        clients.push(client);
        assert((await client.connectServer(`ws://127.0.0.1:${gate.clients.io.port}`, () => {}))[0]);
        assert.deepEqual(await client.login(), [OK]);
        assert.deepEqual(await client.enterGame(gameId, 123), [OK]);

        const record = new FightRecord({
            version: 1,
            gameId,
            fightId: 361,
            fid: gameId,
            seed: 0,
            globalId,
            map: [3, 3],
            messages: [[['start', gameId]], [['end', FightResultEnum.attack, 1]]],
        });
        await record.save(recordDir);
        await record.saveTop(1, recordDir);
    }

    for (const client of clients) {
        for (const message of [FightMsgEnum.RecordList, FightMsgEnum.TopList]) {
            assert.deepEqual(await client.asendCallback(message, 361), [OK, ['f361_1.json']]);
        }
        for (const message of [FightMsgEnum.Record, FightMsgEnum.TopRecord]) {
            const [code, record] = await client.asendCallback(message, 361, 1);
            assert.equal(code, OK);
            assert.equal(record.gameId, client.gameid);
            assert.equal(record.fid, client.gameid);
            assert.equal((await client.asendCallback(message, 361, 99))[0], FAILED);
        }
    }
});

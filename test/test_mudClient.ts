import { MsgClientEnum, MsgGameGateEnum } from '../src/MsgGame';
import { FightMsgEnum } from '../src/MsgGame';
import { strict as assert } from 'node:assert';
import { PassThrough, Readable, Writable } from 'node:stream';
import { test, TestContext } from 'node:test';
import { createSliceLogger } from '@mosnpm/litesocket';
import { MudClient, runMud, stateText } from '../src/client/mudClient';
import { GameClient } from '../src/client/GameClient';
import { GateServer } from '../src/gate/GateServer';
import { GameServer } from '../src/game/GameServer';
import { FightWorker } from '../src/fight/FightWorker';
import { FAILED, OK } from '../src/fight/shared/protocol';
import { FightGateMsg, fightSessionKey } from '../src/fight/shared/gate';
import type { FightDelegation, FightSettlement } from '../src/fight/shared/gate';
import type { BattleFinished, InputRequest } from '../src/fight/shared/protocol';
import { deferred, waitUntil, within } from './helpers';
import { FightClient, FightCmdEnum, FightResultEnum, FightUnitUser } from '@mosnpm/tb';

async function setup(context: TestContext, globalId = 1, count = 2) {
    const logger = createSliceLogger();
    const gate = new GateServer(1, logger, logger);
    const FightServerNum = Math.max(1, count);
    const game = new GameServer(10, logger, { checktimeout: true }, {}, { globalId, FightServerNum });
    // 测试自行收集业务事件，不要求 Game 或 Player 保留完整结算历史。
    const settlements: FightSettlement[] = [];
    const enterGame = game.context.players.enterGame;
    context.mock.method(game.context.players, 'enterGame', async (clientId: number, playerId: number) => {
        const existing = game.context.players.findPlayer(playerId);
        const entered = await enterGame.call(game.context.players, clientId, playerId);
        if (entered && !existing) {
            game.context.players.findPlayer(playerId).on('over', (result: FightSettlement) => {
                settlements.push(result);
            });
        }

        return entered;
    });
    const workers: FightWorker[] = [];
    context.after(() => {
        for (const worker of workers) worker.close();
        game.gate.destroy('test cleanup');
        gate.close();
    });
    assert.deepEqual(await gate.start(0, {}, 0, {}, 0), [true]);
    assert(await game.start(`ws://127.0.0.1:${gate.games.io.port}`));
    for (let id = 1; id <= count; id++) {
        const worker = new FightWorker(id, logger, { globalId, actionMs: 0, logger });
        workers.push(worker);
        assert(await worker.start(`ws://127.0.0.1:${gate.fights.io.port}`));
    }
    return { gate, game, workers, settlements, url: `ws://127.0.0.1:${gate.clients.io.port}` };
}

async function connect(context: TestContext, url: string, playerId: number, initialize = true) {
    const client = new GameClient('test-player', createSliceLogger(), { checktimeout: true });
    context.after(() => client.destroy('test cleanup'));
    assert((await client.connectServer(url, () => {}))[0]);
    assert.deepEqual(await client.login(), [OK]);
    assert.deepEqual(await client.enterGame(10, playerId), [OK]);
    if (initialize) assert.deepEqual(await client.initFightData(311), [OK]);
    return client;
}

for (const globalId of [1, 2]) {
    for (const timing of ['before-catalog', 'after-lobby'] as const) {
        test(`Mud B 顶号接收战况和输入，直接继续原战斗 global=${globalId} snapshot=${timing}`, async context => {
            const { gate, game, workers, settlements, url } = await setup(context, globalId, 1);
            const first = await connect(context, url, 123);
            const player = game.context.players.findPlayer(123);
            player.attr.data.name = '顶号角色';
            assert.equal((await first.startFight(361))[0], OK);
            const key = fightSessionKey(10, player.fightsession!);
            const server = workers[0].fights;
            const session = server.sessions.get(key)!;
            await waitUntil(() => Boolean(session.window?.units.length), 'A waiting for input');
            const original = session.window!;
            // 接续后的新描写仍需由 B 确认，验证不会停在原连接的展示流程。
            session.waitRender = true;
            const deadline = session.inputDeadline;
            const unit = session.fight.getUnitById(original.units[0].uid);
            unit.attr.point.hp = Math.max(1, Math.floor(unit.attr.point.hp / 2));
            const expected = new FightClient();
            expected.onMsg([
                ['start', session.fight.fid],
                ['side', 0, session.fight.getSideUnits(0).map(value => value.getUnitMsg())],
                ['side', 1, session.fight.getSideUnits(1).map(value => value.getUnitMsg())],
                ['turn', session.fight.turn],
            ]);
            const expectedBoard = stateText(expected, { color: false });
            const input = new PassThrough();
            let text = '';
            const output = new Writable({
                write(chunk, _encoding, callback) {
                    text += chunk;
                    callback();
                },
            });
            const mud = new MudClient({ url, gameId: 10, playerId: 123, lineMs: 0, color: false }, input, output);
            const catalogAllowed = deferred<void>();
            context.after(() => {
                catalogAllowed.resolve();
                input.destroy();
                mud.io.destroy('test cleanup');
            });
            const online = server.setOnline.bind(server);
            let reconnectOwner: string | number | undefined;
            if (timing === 'after-lobby') {
                context.mock.method(server, 'setOnline', (owner: string | number) => { reconnectOwner = owner; });
            }
            const calls: number[] = [];
            const accepted: InputRequest[] = [];
            const send = mud.io.asendCallback;
            context.mock.method(mud.io, 'asendCallback', async function (
                this: GameClient, message: number, ...args: unknown[]
            ) {
                calls.push(message);
                if (message === FightMsgEnum.Catalog && timing === 'before-catalog') {
                    await catalogAllowed.promise;
                }
                const result = await send.call(this, message, ...args);
                if (message === FightMsgEnum.Input && result[0] === OK) accepted.push(args[0] as InputRequest);

                return result;
            });
            const running = mud.run();
            // 立即处理 rejection，避免断言失败后清理连接产生未处理拒绝。
            void running.catch(() => {});
            if (timing === 'after-lobby') {
                await waitUntil(() => text.includes('FightMud > ') && reconnectOwner !== undefined, 'B in lobby');
                online(reconnectOwner!);
            }
            await waitUntil(() => text.includes('已接续战斗'), 'B received snapshot');
            catalogAllowed.resolve();
            await waitUntil(() => text.includes('指令 > '), 'B resumed input prompt');
            assert(text.includes(expectedBoard), 'B 展示的是当前双方状态和回合');
            assert.equal(player.clientid, mud.io.getSocketId());
            assert.equal(game.context.players.findPlayer(123), player);
            assert.equal(server.sessions.get(key), session);
            assert.equal(session.inputDeadline, deadline);
            if (globalId === 2) assert.match(text, /西游输入剩余 \d+ 秒/);

            input.write('d\n');
            await waitUntil(() => accepted.length > 0, 'B input accepted by original fight');
            assert.equal(accepted[0].fid, session.fight.fid);
            assert.equal(accepted[0].requestId, original.requestId);
            assert.equal(accepted[0].turn, original.turn);
            assert.equal(accepted[0].uid, original.units[0].uid);
            input.write('leave\nquit\n');
            assert.equal(await within(running, 'B leaves inherited battle', 8000), 0);
            assert.equal(calls.includes(MsgClientEnum.init_fight), false);
            assert.equal(calls.includes(MsgClientEnum.start_fight), false);
            assert.equal(calls.includes(FightMsgEnum.Start), false);
            assert.equal(settlements.length, 1);
            assert.equal(gate.fights.battles.size, 0);
            assert.doesNotMatch(text, /未知大厅指令|已有战斗进行中|当前没有进行中的战斗/);
        });
    }
}

// 真实 Mud 客户端走登录、进入Game、Game委托、Gate直达Fight、结果返回Game的完整链路。
test('mudClient通过Gate和Game完成三种战斗，连续开战按1/2/1轮询Fight', { timeout: 20000 }, async context => {
    for (const globalId of [1, 2, 3]) {
        await context.test(`global ${globalId}`, async context => {
            const { settlements, gate, game, workers, url } = await setup(context, globalId);
            const delegated: FightDelegation[] = [];
            const appliedNames: string[] = [];
            const appliedPlayers: boolean[] = [];
            for (const worker of workers) {
                // 表格由 Fight 本地读取；玩家养成数据仍使用 Game 传来的快照。
                assert.equal(worker.fights.tables, game.context.fights.tables);
                assert(Object.isFrozen(worker.fights.tables.fight[361]));
                const start = worker.fights.startBattle;
                context.mock.method(
                    worker.fights,
                    'startBattle',
                    function (this: typeof worker.fights, ...args: Parameters<typeof start>) {
                        delegated.push(structuredClone(args[2]));
                        const result = start.apply(this, args);
                        if (result[0] === OK) {
                            const fight = this.sessions.get(args[0].id).fight;
                            appliedNames.push(fight.xls.name);
                            appliedPlayers.push(
                                fight.getAllUnits().some(unit => unit.getName() === 'Game权威玩家'),
                            );
                        }
                        return result;
                    },

                );
            }
            const send = game.gate.asendCallback;
            let gameRpcCalls = 0;
            context.mock.method(
                game.gate,
                'asendCallback',
                function (this: typeof game.gate, message: number, ...args: unknown[]) {
                    gameRpcCalls++;
                    if (message === MsgGameGateEnum.game2gate_fight_start) {
                        const request = args[0] as FightDelegation;
                        assert.equal('battleId' in request, false, '战斗只使用sessionId，不再发送UUID');
                        assert.equal('fightXls' in request, false, '委托不发送战斗表');
                        assert.equal('tables' in request, false, '委托不发送资源表');
                        assert.equal('options' in request, false, '委托不发送options');
                        assert.equal(request.fightId, 361);
                    }
                    return send.call(this, message, ...args);
                },

            );
            const start = game.context.fights.startBattle;
            context.mock.method(
                game.context.fights,
                'startBattle',
                function (this: typeof game.context.fights, clientId: number, options: unknown) {
                    const player = game.context.players.findClient(clientId);
                    player.attr.data.name = 'Game权威玩家';
                    return start.call(this, clientId, options);
                },

            );
            let gameInputs = 0,
                gameRendered = 0;
            game.gate.onClientCallback(FightMsgEnum.Input, () => {
                gameInputs++;
                return [FAILED, '战斗输入不应经过Game'];
            });

            game.gate.onClientMessage(FightMsgEnum.Rendered, () => {
                gameRendered++;
            });
            const rounds = globalId === 1 ? 3 : 1;
            let text = '';
            const output = new Writable({
                write(chunk, _encoding, callback) {
                    text += chunk;
                    callback();
                },
            });
            const input = Readable.from(['init_fight 311\n' + 'fight 361\n'.repeat(rounds) + 'quit\n']);
            assert.equal(
                await within(
                    runMud(
                        { url, gameId: 10, playerId: 123, auto: true, lineMs: 0, color: false },
                        input,
                        output,
                    ),
                    'mud battle flow',
                    15000,
                ),
                0,
            );
            assert.equal(settlements.length, rounds, text);
            assert.equal((text.match(/战斗结束，共/g) ?? []).length, rounds, text);
            assert.equal(gameInputs, 0);
            assert.equal(gameRendered, 0);
            assert.equal(gameRpcCalls, rounds, '每次开战只发委托RPC，不查询Fight列表');
            assert.deepEqual(
                settlements.map(result => result.fightServerId),
                rounds === 3 ? [1, 2, 1] : [1],
            );
            assert(appliedNames.every(name => name === game.context.fights.tables.fight[361].name));
            assert(appliedPlayers.every(Boolean), 'Fight must use player templates supplied by Game');
            assert(
                delegated.every(
                    request =>
                        request.player.playerId === 123 &&
                        request.gameId === 10 &&
                        request.player.unit.attr.name === 'Game权威玩家',
                ),
            );
            assert.equal(new Set(delegated.map(request => request.sessionId)).size, rounds);
            assert.equal(gate.fights.battles.size, 0);
            assert.equal(gate.fights.clients.size, 0);
            assert(Object.values(game.context.players.Players).every(player => !player.fightsession));
            for (const worker of workers) {
                await waitUntil(() => worker.battles.size === 0, 'worker result acknowledgment');
                assert.equal(worker.fights.sessions.size, 0);
            }
        });
    }
});

for (const reply of ['success', 'failure', 'throw'] as const) {
    test(`创建中会话可提前结算，旧RPC的${reply}回包不能覆盖下一场会话`, async context => {
        const { game, url } = await setup(context, 1, 0);
        const client = await connect(context, url, 123);
        const player = game.context.players.findPlayer(123);
        const entered = deferred<FightDelegation>();
        const release = deferred<void>();
        context.after(() => release.resolve());
        const requests: FightDelegation[] = [];
        context.mock.method(
            game.gate,
            'asendCallback',
            async (_message: number, request: FightDelegation) => {
                requests.push(request);
                if (requests.length === 1) {
                    entered.resolve(request);
                    await release.promise;
                    if (reply === 'throw') throw new Error('旧创建RPC异常');
                    if (reply === 'failure') return [FAILED, '旧创建RPC失败'] as [number, string];
                }

                return [OK] as [number];
            },

        );
        const cancelled = (request: FightDelegation): FightSettlement => ({
            gameId: request.gameId,
            sessionId: request.sessionId,
            clientId: request.clientId,
            playerId: request.player.playerId,
            fightServerId: request.fightServerId,
            result: { fid: request.sessionId, result: -1, turn: 0, cancelled: true },
        });

        const first = game.context.fights.startBattle(client.getSocketId(), 361);
        const oldRequest = await entered.promise;
        assert.equal(player.fightsession, oldRequest.sessionId, 'RPC等待期间直接由玩家会话占位');
        assert.deepEqual(game.context.fights.settle(cancelled(oldRequest)), [OK]);
        assert.equal(player.fightsession, undefined);

        assert.deepEqual(await game.context.fights.startBattle(client.getSocketId(), 361), [OK]);
        const current = player.fightsession;
        assert.notEqual(current, oldRequest.sessionId);
        release.resolve();
        assert.equal((await first)[0], reply === 'success' ? OK : FAILED);
        assert.equal(player.fightsession, current, '旧RPC只能操作它自己的会话');
        assert.deepEqual(game.context.fights.settle(cancelled(oldRequest)), [OK]);
        assert.equal(player.fightsession, current, '旧结算重试不能清理新会话');
        assert.deepEqual(game.context.fights.settle(cancelled(requests[1])), [OK]);
        assert.equal(player.fightsession, undefined);
    });
}

test('不同Game的相同sessionId独立路由、结算和去重', async context => {
    const { gate, game, workers, url } = await setup(context, 1, 1);
    const first = await connect(context, url, 123);
    const logger = createSliceLogger();
    const otherGame = new GameServer(
        20,
        logger,
        { checktimeout: true },
        {},
        { globalId: 1, FightServerNum: 1 },
    );
    context.after(() => otherGame.gate.destroy('test cleanup'));
    assert(await otherGame.start(`ws://127.0.0.1:${gate.games.io.port}`));
    const second = new GameClient('other-game-player', logger, { checktimeout: true });
    context.after(() => second.destroy('test cleanup'));
    assert((await second.connectServer(url, () => {}))[0]);
    assert.deepEqual(await second.login(), [OK]);
    assert.deepEqual(await second.enterGame(20, 456), [OK]);
    assert.deepEqual(await second.initFightData(311), [OK]);

    const worker = workers[0];
    const release = deferred<void>();
    context.after(() => release.resolve());
    const start = worker.fights.startBattle;
    context.mock.method(
        worker.fights,
        'startBattle',
        function (this: typeof worker.fights, ...args: Parameters<typeof start>) {
            const result = start.apply(this, args);
            if (result[0] === OK) {
                const session = this.sessions.get(args[0].id);
                session.loop.run = async () => {
                    await release.promise;
                    session.fight.setWin(FightResultEnum.attack);
                    return FightResultEnum.attack;
                };
            }

            return result;
        },

    );

    // 模拟两个独立Game进程各自分配sessionId=1，并记录收到的结算目标。
    const settlements: FightSettlement[] = [];
    for (const owner of [game, otherGame]) {
        context.mock.method(owner.context.fights, 'settle', (result: FightSettlement) => {
            assert.equal(result.gameId, owner.id);
            settlements.push(result);
            return [OK];
        });
    }

    for (const [owner, client] of [
        [game, first],
        [otherGame, second],
    ] as const) {
        const player = owner.context.players.findClient(client.getSocketId());
        const request: FightDelegation = {
            gameId: owner.id,
            sessionId: 1,
            fightServerId: 1,
            globalId: 1,
            clientId: client.getSocketId(),
            fightId: 361,
            player: { playerId: player.playerid, unit: player.buildFightUnit() },
        };
        assert.equal((await owner.gate.asendCallback(MsgGameGateEnum.game2gate_fight_start, request))[0], OK);
    }
    assert.equal(gate.fights.battles.size, 2);
    assert.equal(worker.battles.size, 2);
    assert(worker.fights.sessions.has(fightSessionKey(10, 1)));
    assert(worker.fights.sessions.has(fightSessionKey(20, 1)));

    release.resolve();
    await waitUntil(
        () => settlements.length === 2 && gate.fights.battles.size === 0 && worker.battles.size === 0,
        'same sessionId isolated by Game',
    );
    assert.deepEqual(
        settlements.map(result => result.gameId).sort((a, b) => a - b),
        [10, 20],
    );
    for (const result of settlements) {
        assert.deepEqual(
            await worker.gate.asendCallback(
                FightGateMsg.Finished,
                result.gameId,
                result.sessionId,
                result.result,
            ),
            [OK],
        );
    }
    assert.equal(settlements.length, 2, '重复结果不能再次交给Game结算');
});

test('Fight本地校验防御方配置，未填或无效时报错；玩家固定攻击方且忽略客户端队伍参数', async context => {
    const { gate, game, workers, url } = await setup(context, 1, 1);
    const client = await connect(context, url, 123, false);
    assert.deepEqual(await client.initFightData(314), [OK]);
    const worker = workers[0];
    const tables = worker.fights.tables;
    for (const dSide of [undefined, 999999, 353]) {
        // 仅替换此 Fight 的测试资源引用，不修改进程共享的只读基础表。
        Object.defineProperty(worker.fights, 'tables', {
            value: {
                ...tables,
                fight: { ...tables.fight, 362: { ...tables.fight[362], dSide } },
            },
            configurable: true,
        });
        const failed = await client.startFight(362);
        assert.equal(failed[0], FAILED);
        assert.match(failed[1], /表格错误.*防御方/);
        assert(Object.values(game.context.players.Players).every(player => !player.fightsession));
        assert.equal(game.context.players.findPlayer(123).fightsession, undefined);
        assert.equal(gate.fights.battles.size, 0);
    }
    Object.defineProperty(worker.fights, 'tables', { value: tables, configurable: true });
    // fight 362 没有 aSide；玩家快照即可创建攻击方，防御方只读取本地 dSide。
    const [code, started] = await client.asendCallback(MsgClientEnum.start_fight, {
        fightId: 362,
        aside: 352,
        dside: 353,
        seed: 123,
    });
    assert.equal(code, OK);
    assert.equal(started.dside, tables.fight[362].dSide);
    const player = game.context.players.findPlayer(123);
    const session = worker.fights.sessions.get(fightSessionKey(10, player.fightsession));
    assert.equal(session.playerSide, 0);
    assert(session.fight.getSideUnits(0).some(unit => unit.isUser() && unit.dataId === player.playerid));
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
});

test('init_fight复制各部位，未初始化不能开战；创建期间拒绝重复开战和初始化', async context => {
    const { gate, game, url } = await setup(context);
    const client = await connect(context, url, 123, false);
    const player = game.context.players.findPlayer(123);
    const failed = await client.startFight(361);
    assert.equal(failed[0], FAILED);
    assert.match(failed[1], /请 init_fight id 初始化/);
    assert.equal(player.attr, undefined);
    assert.equal((await client.initFightData(999999))[0], FAILED);
    assert.deepEqual(await client.initFightData(315), [OK]);
    assert.deepEqual(player.solider.fightSoldiers, [1, 2]);
    assert.deepEqual(player.solider.zhenPos, [2, 0, 1]);
    assert.equal(player.solider.zhen, 344);
    assert.deepEqual(
        player.summon.summons.map(s => s.getId()),
        [1, 2],
    );
    assert.equal(player.summon.fightSummon, 1);
    const snapshot = player.buildFightUnit();
    snapshot.attr.attr.point.hp = 1;
    assert.notEqual(player.attr.data.attr.point.hp, 1);
    const original = player.attr;
    assert.equal((await client.initFightData(-1))[0], FAILED);
    assert.equal(player.attr, original, '初始化失败不能覆盖已有数据');
    const requests = await Promise.all([
        client.asendCallback(MsgClientEnum.start_fight, 361),
        client.startFight(361),
        client.initFightData(311),
    ]);
    assert.deepEqual(
        requests.map(result => result[0]),
        [OK, FAILED, FAILED],
    );
    const session = player.fightsession;
    assert.equal(typeof session, 'number');
    assert(session > 0);
    const route = gate.fights.clients.get(client.getSocketId());
    assert.equal(session, route.request.sessionId);
    assert.equal(route.request.fightServerId, route.worker.id);
    const wrongResult = {
        sessionId: session + 1,
        gameId: game.id,
        clientId: client.getSocketId(),
        playerId: player.playerid,
        fightServerId: route.worker.id,
        result: { fid: route.started.fid, result: -1, turn: 0, cancelled: true },
    };
    assert.equal(game.context.fights.settle(wrongResult)[0], FAILED);
    assert.equal(
        game.context.fights.settle({ ...wrongResult, sessionId: session, playerId: 456 })[0],
        FAILED,
    );
    assert.equal(player.fightsession, session, '错配结算不能解除当前会话');
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
    assert.equal(player.fightsession, undefined);
    assert.equal(player.fightWins + player.fightLosses, 0);
});

for (const win of [true, false])
    test(`战斗${win ? '胜利' : '失败'}回写本人、替换宠物、离场宠物和战士血蓝，奖惩只执行一次`, async context => {
        const { settlements, gate, game, workers, url } = await setup(context, 1, 1);
        const client = await connect(context, url, 123, false);
        assert.deepEqual(await client.initFightData(314), [OK]);
        const player = game.context.players.findPlayer(123);
        const originalTables = structuredClone(game.context.fights.tables);
        const worker = workers[0];
        const start = worker.fights.startBattle;
        context.mock.method(
            worker.fights,
            'startBattle',
            function (this: typeof worker.fights, ...args: Parameters<typeof start>) {
                const result = start.apply(this, args);
                assert.equal(result[0], OK);
                const session = this.sessions.get(args[0].id);
                session.loop.run = async () => {
                    const units = session.fight.getSideUnits(session.playerSide);
                    const user = units.find(unit => unit.isUser()) as FightUnitUser;
                    user.attr.point.hp = 123;
                    user.attr.point.mp = 7;
                    const pet = units.find(unit => unit.isUserSummon());
                    pet.attr.point.hp = 0;
                    pet.attr.point.mp = 2;
                    const summoned = session.fight.exeSummon(user, 2);
                    session.loop.bcMsg(summoned.msgs);
                    assert(!session.fight.hasUnit(pet.uid), '被替换宠物已经离场');
                    const replacement = session.fight
                        .getSideUnits(session.playerSide)
                        .find(unit => unit.isUserSummon());
                    replacement.attr.point.hp = 45;
                    replacement.attr.point.mp = 3;
                    for (const soldier of units.filter(unit => unit.isSoldier())) {
                        soldier.attr.point.hp = 33;
                        soldier.attr.point.mp = 1;
                    }
                    const outcome = win ? FightResultEnum.attack : FightResultEnum.defend;
                    session.fight.setWin(outcome);
                    return outcome;
                };

                return result;
            },

        );
        assert.equal((await client.startFight(361))[0], OK);
        await waitUntil(() => settlements.length === 1, 'hpmp settlement');
        assert.equal(player.fightsession, undefined);
        assert.equal(player.attr.data.attr.point.hp, 123);
        assert.equal(player.attr.data.attr.point.mp, 7);
        assert.deepEqual(
            player.summon.summons.map(s => [s.data.attr.point.hp, s.data.attr.point.mp]),
            [
                [0, 2],
                [45, 3],
            ],
        );
        assert.deepEqual(
            player.solider.soldiers.map(s => [s.data.attr.point.hp, s.data.attr.point.mp]),
            [
                [33, 1],
                [33, 1],
            ],
        );
        assert.equal(player.fightWins, win ? 1 : 0);
        assert.equal(player.fightLosses, win ? 0 : 1);
        const settlement = settlements[0];
        assert.deepEqual(game.context.fights.settle(settlement), [OK]);
        assert.equal(player.fightWins + player.fightLosses, 1);
        assert.equal(gate.fights.battles.size, 0);
        assert.deepEqual(game.context.fights.tables, originalTables, '战斗和结算不能修改共享表');
    });

test('真实逃跑经 f2g_runaway 回写各部位血蓝并解除会话，不执行奖惩', async context => {
    const { settlements, game, workers, url } = await setup(context, 1, 1);
    const client = await connect(context, url, 123, false);
    assert.deepEqual(await client.initFightData(314), [OK]);
    const player = game.context.players.findPlayer(123);
    const before = player.buildFightUnit();
    const worker = workers[0];
    const start = worker.fights.startBattle;
    context.mock.method(
        worker.fights,
        'startBattle',
        function (this: typeof worker.fights, ...args: Parameters<typeof start>) {
            const result = start.apply(this, args);
            if (result[0] === OK) {
                // 固定逃跑判定，不修改共享的战斗配置表。
                context.mock.method(this.sessions.get(args[0].id).fight, 'randomLess', () => true);
            }
            return result;
        },

    );
    assert.equal((await client.startFight(361))[0], OK);
    const key = fightSessionKey(10, player.fightsession);
    await waitUntil(
        () => Boolean(worker.fights.sessions.get(key)?.window?.units.length),
        'runaway input window',
    );
    const session = worker.fights.sessions.get(key);
    // 模拟逃跑前已发生的血蓝消耗，必须保留到 Game 的各部位。
    for (const unit of session.fight.getSideUnits(session.playerSide)) {
        unit.attr.point.hp = Math.max(1, unit.attr.point.hp - 10);
        unit.attr.point.mp = Math.max(0, unit.attr.point.mp - 5);
    }
    const window = session.window;
    assert.equal(
        (
            await client.asendCallback(FightMsgEnum.Input, {
                fid: window.fid,
                requestId: window.requestId,
                turn: window.turn,
                uid: window.units[0].uid,
                input: { cmd: FightCmdEnum.runaway },
            })
        )[0],
        OK,
    );
    await waitUntil(() => settlements.length === 1, 'runaway settlement');
    assert.equal(settlements[0].result.runaway, true);
    assert.equal(player.fightsession, undefined);
    const hpmp = settlements[0].result.hpmp;
    const read = (data: typeof before.attr) => ({
        id: data.id,
        hp: data.attr.point.hp,
        mp: data.attr.point.mp,
    });
    const after = player.buildFightUnit();
    assert.notDeepEqual(after, before, '逃跑也必须回写战斗中消耗的血蓝');
    assert.deepEqual(read(after.attr), hpmp.user);
    assert.deepEqual(after.summons.map(read), hpmp.summons);
    assert.deepEqual(after.soliders.map(read), hpmp.soldiers);
    assert.deepEqual(game.context.fights.settle(settlements[0]), [OK]);
    assert.deepEqual(player.buildFightUnit(), after, '重复结算不能再次修改状态');
    assert.equal(player.fightWins + player.fightLosses, 0);
});

test('创建失败可重试；战斗输入校验玩家归属，聊天仍走Game', async context => {
    const { settlements, gate, game, workers, url } = await setup(context);
    const client = await connect(context, url, 123);
    const other = await connect(context, url, 456);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, 999999))[0], FAILED);
    assert.equal(gate.fights.battles.size, 0);
    assert(Object.values(game.context.players.Players).every(player => !player.fightsession));
    const [code, started] = await client.asendCallback(FightMsgEnum.Start, 361);
    assert.equal(code, OK);
    const route = gate.fights.clients.get(client.getSocketId());
    assert(route);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], FAILED);
    assert.equal((await other.asendCallback(FightMsgEnum.Input, { fid: started.fid }))[0], FAILED);
    assert.equal((await client.asendCallback(FightMsgEnum.Input, { fid: -1 }))[0], FAILED);
    assert.deepEqual(await client.bcChat('战斗中仍可聊天'), [OK]);
    // 背包等非战斗业务继续交给 Game；客户端伪造战斗通知不能绕回 Game。
    let bagRequests = 0,
        forgedBattleRequests = 0;
    const bagMessage = 8100;
    game.gate.onClientCallback(bagMessage, clientId => {
        bagRequests++;
        return [OK, clientId, '背包内容'];
    });

    game.gate.onClientCallback(FightMsgEnum.Battle, () => {
        forgedBattleRequests++;
        return [OK];
    });

    assert.deepEqual(await client.asendCallback(bagMessage), [OK, client.getSocketId(), '背包内容']);
    assert.equal(bagRequests, 1);
    assert.equal((await client.asendCallback(FightMsgEnum.Battle, []))[0], FAILED);
    assert.equal(forgedBattleRequests, 0);
    const wrongWorker = workers.find(worker => worker.id !== route.worker.id);
    assert.equal(
        (
            await wrongWorker.gate.asendCallback(
                FightGateMsg.Finished,
                route.request.gameId,
                route.request.sessionId,
                { fid: started.fid, result: 0, turn: 1, cancelled: false },
            )
        )[0],
        FAILED,
    );
    await waitUntil(
        () =>
            workers.some(
                worker =>
                    worker.fights.sessions.get(fightSessionKey(route.request.gameId, route.request.sessionId))
                        ?.task !== undefined,
            ),
        'battle loop started',
    );
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
    await waitUntil(
        () => settlements.length === 1 && gate.fights.battles.size === 0,
        'cancel returned to Game',
    );
    assert.equal(settlements.find(result => result.sessionId === route.request.sessionId).result.cancelled, true);
    assert.equal(gate.fights.battles.size, 0);
});

test('Fight断线将异常返回Game，存活Fight继续接受下一场', async context => {
    const { settlements, gate, game, workers, url } = await setup(context);
    const client = await connect(context, url, 123);
    const started = await client.asendCallback(FightMsgEnum.Start, 361);
    assert.equal(started[0], OK);
    const route = gate.fights.clients.get(client.getSocketId());
    workers.find(worker => worker.id === route.worker.id).close();
    await waitUntil(() => settlements.length === 1, 'disconnected fight result');
    assert.match(settlements[0].result.error, /FightServer连接已断开/);
    assert(Object.values(game.context.players.Players).every(player => !player.fightsession));
    assert.equal((await client.asendCallback(FightMsgEnum.Start, 361))[0], OK);
    const next = gate.fights.clients.get(client.getSocketId());
    assert.notEqual(next.worker.id, route.worker.id);
    client.destroy('玩家断线');
    await waitUntil(
        () => settlements.length === 2 && gate.fights.battles.size === 0,
        'disconnected player cleanup',
    );
});

test('Game首次拒绝结算时重试，重复结果不重复结算', { timeout: 10000 }, async context => {
    const { settlements, gate, game, url } = await setup(context, 3, 1);
    const settle = game.context.fights.settle;
    let attempts = 0;
    context.mock.method(
        game.context.fights,
        'settle',
        function (this: typeof game.context.fights, ...args: Parameters<typeof settle>) {
            if (++attempts === 1) return [FAILED, '暂时不能结算'];

            return settle.apply(this, args);
        },

    );
    let text = '';
    const output = new Writable({
        write(chunk, _encoding, callback) {
            text += chunk;
            callback();
        },
    });
    const mud = new MudClient(
        { url, gameId: 10, playerId: 123, auto: true, lineMs: 0, color: false },
        Readable.from(['init_fight 311\nfight 361\nquit\n']),
        output,
    );
    assert.equal(await within(mud.run(), 'settlement retry', 8000), 0);
    assert(attempts >= 2);
    assert.equal(settlements.length, 1, text);
    const result = settlements[0];
    assert.deepEqual(game.context.fights.settle(result), [OK]);
    assert.equal(settlements.length, 1);
    assert.equal(gate.fights.battles.size, 0);
});

test('四个mudClient并发战斗，同一个Fight连接承载多个独立玩家', { timeout: 10000 }, async context => {
    const { settlements, gate, game, workers, url } = await setup(context);
    const outputs: string[] = [];
    const clients = [101, 102, 103, 104].map((playerId, index) => {
        outputs[index] = '';
        const output = new Writable({
            write(chunk, _encoding, callback) {
                outputs[index] += chunk;
                callback();
            },
        });
        return runMud(
            { url, gameId: 10, playerId, auto: true, lineMs: 0, color: false },
            Readable.from(['init_fight 311\nfight 361\nquit\n']),
            output,
        );
    });

    assert.deepEqual(await within(Promise.all(clients), 'concurrent mud battles', 8000), [0, 0, 0, 0]);
    assert.equal(settlements.length, 4);
    const results = settlements;
    assert.deepEqual(results.map(result => result.playerId).sort(), [101, 102, 103, 104]);
    assert.deepEqual(results.map(result => result.fightServerId).sort(), [1, 1, 2, 2]);
    assert.equal(gate.fights.battles.size, 0);
    assert(outputs.every(text => text.includes('战斗结束，共')));
    for (const worker of workers) assert.equal(worker.fights.sessions.size, 0);
});

test('没有Fight时开战失败并回收状态，Fight上线后同一玩家可以重试', async context => {
    const { gate, game, workers, url } = await setup(context, 1, 0);
    const client = await connect(context, url, 123);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], FAILED);
    assert(Object.values(game.context.players.Players).every(player => !player.fightsession));
    assert.equal(gate.fights.battles.size, 0);
    const worker = new FightWorker(1, createSliceLogger(), {
        globalId: 1,
        actionMs: 0,
        logger: createSliceLogger(),
    });
    workers.push(worker);
    assert(await worker.start(`ws://127.0.0.1:${gate.fights.io.port}`));
    assert.equal((await client.asendCallback(FightMsgEnum.Start, 361))[0], OK);
    // 即使紧接创建确认就退出，也必须最终清理Game和Fight两边的战斗状态。
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
    await waitUntil(
        () =>
            Object.values(game.context.players.Players).every(player => !player.fightsession) &&
            gate.fights.battles.size === 0,
        'immediate stop cleanup',
    );
    assert.equal(worker.fights.sessions.size, 0);
});

test('Mud手动退出后可立即再战，上一场结果不会污染下一场', { timeout: 10000 }, async context => {
    const { settlements, gate, game, url } = await setup(context);
    let text = '';
    const output = new Writable({
        write(chunk, _encoding, callback) {
            text += chunk;
            callback();
        },
    });
    const input = Readable.from(['init_fight 311\nfight 361\nbad-command\nleave\nfight 361\nleave\nquit\n']);
    assert.equal(
        await within(
            runMud({ url, gameId: 10, playerId: 123, lineMs: 0, color: false }, input, output),
            'leave and restart',
            8000,
        ),
        0,
    );
    assert.equal(settlements.length, 2, text);
    assert(settlements.every(result => result.result.cancelled));
    assert.doesNotMatch(text, /已有战斗进行中|当前没有进行中的战斗/);
    assert.equal(gate.fights.battles.size, 0);
});

test('Mud大厅和战斗描写、行动等待期间可收发私聊公聊，聊天不提交行动', { timeout: 15000 }, async context => {
    const { settlements, game, url } = await setup(context);
    const other = await connect(context, url, 456);
    const privateMessages: unknown[][] = [],
        publicMessages: unknown[][] = [];
    other.onMessage(MsgClientEnum.c_chat, (id: number, message: string) =>
        privateMessages.push([id, message]),
    );
    other.onBroadcast(MsgClientEnum.bc_chat, (id: number, message: string) =>
        publicMessages.push([id, message]),
    );
    let text = '';
    const input = new PassThrough();
    const output = new Writable({
        write(chunk, _encoding, callback) {
            text += chunk;
            callback();
        },
    });
    const mud = new MudClient({ url, gameId: 10, playerId: 123, lineMs: 20, color: false }, input, output);
    context.after(() => {
        input.destroy();
        mud.io.destroy('test cleanup');
    });
    const running = mud.run();
    let actions = 0;
    const send = mud.io.asendCallback;
    context.mock.method(
        mud.io,
        'asendCallback',
        function (this: GameClient, message: number, ...args: unknown[]) {
            if (message === FightMsgEnum.Input) actions++;
            return send.call(this, message, ...args);
        },

    );
    await waitUntil(() => text.includes('FightMud > '), 'lobby prompt');
    input.write('chat 456 Lobby  Hello\nbcChat Lobby  World\n');
    await waitUntil(
        () => privateMessages.length === 1 && publicMessages.length === 1,
        'lobby chat delivered',
    );
    assert.deepEqual(privateMessages[0], [123, 'Lobby  Hello']);
    assert.deepEqual(publicMessages[0], [123, 'Lobby  World']);
    input.write('init_fight 311\nfight 361\n');
    await waitUntil(() => text.includes('战斗361 #'), 'battle started');
    input.write('chat 456 Battle  Hello\nbcChat Battle  World\n');
    await waitUntil(
        () => privateMessages.length === 2 && publicMessages.length === 2,
        'chat during rendering',
    );
    assert.deepEqual(privateMessages[1], [123, 'Battle  Hello']);
    assert.deepEqual(publicMessages[1], [123, 'Battle  World']);
    await waitUntil(() => text.includes('指令 > '), 'battle action prompt');
    input.write('chat 456 Waiting Hello\nbcChat Waiting World\nchat\nbcChat\nchat 999 Missing\n');
    await waitUntil(
        () => privateMessages.length === 3 && publicMessages.length === 3 && text.includes('聊天失败：'),
        'chat during action wait',
    );
    assert.match(text, /用法：chat 玩家ID 消息/);
    assert.match(text, /用法：bcChat 消息/);
    assert.deepEqual(await other.chatDes(123, 'Incoming Private'), [OK]);
    assert.deepEqual(await other.bcChat('Incoming Public'), [OK]);
    await waitUntil(
        () => text.includes('[私聊] 456：Incoming Private') && text.includes('[公聊] 456：Incoming Public'),
        'incoming chat displayed',
    );
    assert.equal(actions, 0);
    assert.equal(Object.values(game.context.players.Players).filter(player => player.fightsession).length, 1);
    input.write('leave\nquit\n');
    assert.equal(await within(running, 'chat client exits', 8000), 0);
    assert.equal(settlements.length, 1);
});

test('Mud缓存的管道聊天保留原文，紧接quit仍等待发送完成', async context => {
    const { url } = await setup(context);
    const other = await connect(context, url, 456);
    const received: string[] = [];
    other.onMessage(MsgClientEnum.c_chat, (_id: number, message: string) => received.push(message));
    other.onBroadcast(MsgClientEnum.bc_chat, (_id: number, message: string) => received.push(message));
    const output = new Writable({
        write(_chunk, _encoding, callback) {
            callback();
        },
    });
    assert.equal(
        await runMud(
            { url, gameId: 10, playerId: 123, lineMs: 0, color: false },
            Readable.from(['chat 456 Pipe  Hello\nbcChat Pipe  World\nquit\n']),
            output,
        ),
        0,
    );
    await waitUntil(() => received.length === 2, 'piped chat delivered before disconnect');
    assert.deepEqual(received, ['Pipe  Hello', 'Pipe  World']);
});

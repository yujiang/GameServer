import { MsgGameGateEnum } from '../src/MsgGame';
import { FightMsgEnum } from '../src/MsgGame';
import { strict as assert } from 'node:assert';
import { Readable, Writable } from 'node:stream';
import { test, TestContext } from 'node:test';
import { createSliceLogger } from '@mosnpm/litesocket';
import { MudClient, runMud } from '../src/client/mudClient';
import { GameClient } from '../src/client/GameClient';
import { GateServer } from '../src/gate/GateServer';
import { GameServer } from '../src/game/GameServer';
import { FightWorker } from '../src/fight/FightWorker';
import { FAILED, OK } from '../src/fight/shared/protocol';
import { FightGateMsg } from '../src/fight/shared/gate';
import type { FightDelegation } from '../src/fight/shared/gate';
import type { BattleFinished } from '../src/fight/shared/protocol';
import { waitUntil, within } from './helpers';

async function setup(context: TestContext, globalId = 1, count = 2) {
    const logger = createSliceLogger();
    const gate = new GateServer(1, logger, logger);
    const game = new GameServer(10, logger, { checktimeout: true }, {}, { globalId });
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
    return { gate, game, workers, url: `ws://127.0.0.1:${gate.clients.io.port}` };
}

async function connect(context: TestContext, url: string, playerId: number) {
    const client = new GameClient('test-player', createSliceLogger(), { checktimeout: true });
    context.after(() => client.destroy('test cleanup'));
    assert((await client.connectServer(url, () => {}))[0]);
    assert.deepEqual(await client.login(), [OK]);
    assert.deepEqual(await client.enterGame(10, playerId), [OK]);
    return client;
}

// 真实 Mud 客户端走登录、进入Game、Game委托、Gate直达Fight、结果返回Game的完整链路。
test('mudClient通过Gate和Game完成三种战斗，连续开战按1/2/1轮询Fight', { timeout: 20000 }, async context => {
    for (const globalId of [1, 2, 3]) {
        await context.test(`global ${globalId}`, async context => {
            const { gate, game, workers, url } = await setup(context, globalId);
            const delegated: FightDelegation[] = [];
            const appliedNames: string[] = [];
            const appliedPlayers: boolean[] = [];
            for (const worker of workers) {
                // 同进程基础表共享且只读，战斗仍必须使用 Game 传来的独立快照。
                assert.equal(worker.fights.tables, game.context.fights.tables);
                assert(Object.isFrozen(worker.fights.tables.fight[361]));
                const start = worker.fights.startBattle;
                context.mock.method(worker.fights, 'startBattle', function (this: typeof worker.fights, ...args: Parameters<typeof start>) {
                    delegated.push(structuredClone(args[2]));
                    const result = start.apply(this, args);
                    if (result[0] === OK) {
                        const fight = this.sessions.get(args[0].id).fight;
                        appliedNames.push(fight.xls.name);
                        appliedPlayers.push(fight.getAllUnits().some(unit => unit.getName() === 'Game权威玩家'));
                    }
                    return result;
                });
            }
            const send = game.gate.asendCallback;
            context.mock.method(game.gate, 'asendCallback', function (this: typeof game.gate, message: number, ...args: unknown[]) {
                if (message === MsgGameGateEnum.game2gate_fight_start) {
                    const request = args[0] as FightDelegation;
                    request.fightXls.name = 'Game权威战斗';
                }
                return send.call(this, message, ...args);
            });
            const start = game.context.fights.startBattle;
            context.mock.method(game.context.fights, 'startBattle', function (this: typeof game.context.fights, clientId: number, options: unknown) {
                const player = game.context.players.findClient(clientId);
                player.fightUsers[311] = { ...this.tables.user[311], name: 'Game权威玩家' };
                return start.call(this, clientId, options);
            });
            let gameInputs = 0, gameRendered = 0;
            game.gate.onClientCallback(FightMsgEnum.Input, () => { gameInputs++; return [FAILED, '战斗输入不应经过Game']; });
            game.gate.onClientMessage(FightMsgEnum.Rendered, () => { gameRendered++; });
            const rounds = globalId === 1 ? 3 : 1;
            let text = '';
            const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
            const input = Readable.from(['fight 361\n'.repeat(rounds) + 'quit\n']);
            assert.equal(await within(runMud({ url, gameId: 10, playerId: 123, auto: true, lineMs: 0, color: false }, input, output), 'mud battle flow', 15000), 0);
            assert.equal(game.context.fights.results.size, rounds, text);
            assert.equal((text.match(/战斗结束，共/g) ?? []).length, rounds, text);
            assert.equal(gameInputs, 0);
            assert.equal(gameRendered, 0);
            assert.deepEqual([...game.context.fights.results.values()].map(result => result.fightServerId), rounds === 3 ? [1, 2, 1] : [1]);
            assert(appliedNames.every(name => name === 'Game权威战斗'));
            assert(appliedPlayers.every(Boolean), 'Fight must use player templates supplied by Game');
            assert(delegated.every(request => request.player.playerId === 123 && request.gameId === 10 && request.player.users[311].name === 'Game权威玩家'));
            assert.equal(new Set(delegated.map(request => request.battleId)).size, rounds);
            assert.equal(gate.fights.battles.size, 0);
            assert.equal(gate.fights.clients.size, 0);
            assert.equal(game.context.fights.active.size, 0);
            for (const worker of workers) {
                await waitUntil(() => worker.battles.size === 0, 'worker result acknowledgment');
                assert.equal(worker.fights.sessions.size, 0);
            }
        });
    }
});

test('创建失败可重试；战斗输入校验玩家归属，聊天仍走Game', async context => {
    const { gate, game, workers, url } = await setup(context);
    const client = await connect(context, url, 123);
    const other = await connect(context, url, 456);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361, aside: 351, dside: 353 }))[0], FAILED);
    assert.equal(gate.fights.battles.size, 0);
    assert.equal(game.context.fights.active.size, 0);
    const [code, started] = await client.asendCallback(FightMsgEnum.Start, { fightId: 361, waitRender: true });
    assert.equal(code, OK);
    const route = gate.fights.clients.get(client.getSocketId());
    assert(route);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361 }))[0], FAILED);
    assert.equal((await other.asendCallback(FightMsgEnum.Input, { fid: started.fid }))[0], FAILED);
    assert.equal((await client.asendCallback(FightMsgEnum.Input, { fid: -1 }))[0], FAILED);
    assert.deepEqual(await client.bcChat('战斗中仍可聊天'), [OK]);
    // 背包等非战斗业务继续交给 Game；客户端伪造战斗通知不能绕回 Game。
    let bagRequests = 0, forgedBattleRequests = 0;
    const bagMessage = 8100;
    game.gate.onClientCallback(bagMessage, clientId => { bagRequests++; return [OK, clientId, '背包内容']; });
    game.gate.onClientCallback(FightMsgEnum.Battle, () => { forgedBattleRequests++; return [OK]; });
    assert.deepEqual(await client.asendCallback(bagMessage), [OK, client.getSocketId(), '背包内容']);
    assert.equal(bagRequests, 1);
    assert.equal((await client.asendCallback(FightMsgEnum.Battle, []))[0], FAILED);
    assert.equal(forgedBattleRequests, 0);
    const wrongWorker = workers.find(worker => worker.id !== route.worker.id);
    assert.equal((await wrongWorker.gate.asendCallback(FightGateMsg.Finished, route.request.battleId, { fid: started.fid, result: 0, turn: 1, cancelled: false }))[0], FAILED);
    await waitUntil(() => workers.some(worker => worker.fights.sessions.get(route.request.battleId)?.task !== undefined), 'battle loop started');
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
    await waitUntil(() => game.context.fights.results.size === 1 && gate.fights.battles.size === 0, 'cancel returned to Game');
    assert.equal(game.context.fights.results.get(route.request.battleId).result.cancelled, true);
    assert.equal(gate.fights.battles.size, 0);
});

test('Fight断线将异常返回Game，存活Fight继续接受下一场', async context => {
    const { gate, game, workers, url } = await setup(context);
    const client = await connect(context, url, 123);
    const started = await client.asendCallback(FightMsgEnum.Start, { fightId: 361, waitRender: true });
    assert.equal(started[0], OK);
    const route = gate.fights.clients.get(client.getSocketId());
    workers.find(worker => worker.id === route.worker.id).close();
    await waitUntil(() => game.context.fights.results.size === 1, 'disconnected fight result');
    assert.match(game.context.players.findPlayer(123).lastBattle.result.error, /FightServer连接已断开/);
    assert.equal(game.context.fights.active.size, 0);
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361, waitRender: true }))[0], OK);
    const next = gate.fights.clients.get(client.getSocketId());
    assert.notEqual(next.worker.id, route.worker.id);
    client.destroy('玩家断线');
    await waitUntil(() => game.context.fights.results.size === 2 && gate.fights.battles.size === 0, 'disconnected player cleanup');
});

test('Game首次拒绝结算时重试，重复结果不重复结算', { timeout: 10000 }, async context => {
    const { gate, game, url } = await setup(context, 3, 1);
    const settle = game.context.fights.settle;
    let attempts = 0;
    context.mock.method(game.context.fights, 'settle', function (this: typeof game.context.fights, ...args: Parameters<typeof settle>) {
        if (++attempts === 1) return [FAILED, '暂时不能结算'];
        return settle.apply(this, args);
    });
    let text = '';
    const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
    const mud = new MudClient({ url, gameId: 10, playerId: 123, auto: true, lineMs: 0, color: false }, Readable.from(['fight 361\nquit\n']), output);
    assert.equal(await within(mud.run(), 'settlement retry', 8000), 0);
    assert(attempts >= 2);
    assert.equal(game.context.fights.results.size, 1, text);
    const result = [...game.context.fights.results.values()][0];
    assert.deepEqual(game.context.fights.settle(result), [OK]);
    assert.equal(game.context.fights.results.size, 1);
    assert.equal(gate.fights.battles.size, 0);
});

test('四个mudClient并发战斗，同一个Fight连接承载多个独立玩家', { timeout: 10000 }, async context => {
    const { gate, game, workers, url } = await setup(context);
    const outputs: string[] = [];
    const clients = [101, 102, 103, 104].map((playerId, index) => {
        outputs[index] = '';
        const output = new Writable({ write(chunk, _encoding, callback) { outputs[index] += chunk; callback(); } });
        return runMud({ url, gameId: 10, playerId, auto: true, lineMs: 0, color: false }, Readable.from(['fight 361\nquit\n']), output);
    });
    assert.deepEqual(await within(Promise.all(clients), 'concurrent mud battles', 8000), [0, 0, 0, 0]);
    assert.equal(game.context.fights.results.size, 4);
    const results = [...game.context.fights.results.values()];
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
    assert.equal(game.context.fights.active.size, 0);
    assert.equal(gate.fights.battles.size, 0);
    const worker = new FightWorker(1, createSliceLogger(), { globalId: 1, actionMs: 0, logger: createSliceLogger() });
    workers.push(worker);
    assert(await worker.start(`ws://127.0.0.1:${gate.fights.io.port}`));
    assert.equal((await client.asendCallback(FightMsgEnum.Start, { fightId: 361, waitRender: true }))[0], OK);
    // 即使紧接创建确认就退出，也必须最终清理Game和Fight两边的战斗状态。
    assert.deepEqual(await client.asendCallback(FightMsgEnum.Stop), [OK]);
    await waitUntil(() => game.context.fights.active.size === 0 && gate.fights.battles.size === 0, 'immediate stop cleanup');
    assert.equal(worker.fights.sessions.size, 0);
});

test('Mud手动退出后可立即再战，上一场结果不会污染下一场', { timeout: 10000 }, async context => {
    const { gate, game, url } = await setup(context);
    let text = '';
    const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
    const input = Readable.from(['fight 361\nbad-command\nleave\nfight 361\nleave\nquit\n']);
    assert.equal(await within(runMud({ url, gameId: 10, playerId: 123, lineMs: 0, color: false }, input, output), 'leave and restart', 8000), 0);
    assert.equal(game.context.fights.results.size, 2, text);
    assert([...game.context.fights.results.values()].every(result => result.result.cancelled));
    assert.doesNotMatch(text, /已有战斗进行中|当前没有进行中的战斗/);
    assert.equal(gate.fights.battles.size, 0);
});

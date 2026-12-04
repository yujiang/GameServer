import { strict as assert } from 'node:assert';
import { test, TestContext } from 'node:test';
import { ErrorEnum, SocketParamEnum } from '@mosnpm/litesocket';
import { GameClient } from '../src';
import { GameServer } from '../src';
import { GateServer } from '../src';
import { MsgClientEnum, MsgGameGateEnum } from '../src';
import { createSliceLogger } from '@mosnpm/litesocket';
import { deferred } from './helpers';
import { waitUntil, within } from './helpers';

const player1 = 123;
const player2 = 456;

async function setup(context: TestContext) {
    const logger = createSliceLogger();
    const gate = new GateServer(10, logger, logger);
    // 业务编号故意不同于游戏服的连接编号，验证路由使用正确的编号。
    const game = new GameServer(100, logger, { checktimeout: true });
    const c1 = new GameClient('client1', logger, { checktimeout: true });
    const c2 = new GameClient('client2', logger, { checktimeout: true });
    context.after(() => {
        c1.destroy('test cleanup');
        c2.destroy('test cleanup');
        game.gate.destroy('test cleanup');
        gate.clients.close();
        gate.games.close();
    });
    assert.deepStrictEqual(await within(gate.start(0, {}, 0, {}), 'gate start'), [true]);
    assert(await within(game.start(`ws://127.0.0.1:${gate.games.io.port}`), 'game registration'));
    assert(gate.games.findGame(game.id), 'start must wait for game registration');
    const url = `ws://127.0.0.1:${gate.clients.io.port}`;
    assert((await within(c1.connectServer(url, () => {}), 'client1 connect'))[0]);
    assert((await within(c2.connectServer(url, () => {}), 'client2 connect'))[0]);
    return { gate, game, c1, c2 };
}

test('gate example logs in, enters game and chats in both directions', async context => {
    const { game, c1, c2 } = await setup(context);
    for (const [client, playerid] of [[c1, player1], [c2, player2]] as const) {
        assert.deepStrictEqual(await within(client.login(), 'login'), [ErrorEnum.ErrorOk]);
        assert.deepStrictEqual(await within(client.enterGame(game.id, playerid), 'enter game'), [ErrorEnum.ErrorOk]);
        assert.equal(game.context.players.findPlayer(playerid)?.clientid, client.getSocketId());
        assert.equal(game.context.players.findClient(client.getSocketId())?.playerid, playerid);
    }
    for (const [sender, receiver] of [[c1, c2], [c2, c1]]) {
        const received = deferred<[number, string]>();
        receiver.onMessage(MsgClientEnum.c_chat, (id: number, msg: string) => received.resolve([id, msg]));
        assert.deepStrictEqual(await within(sender.chatDes(receiver.playerid, 'hello world'), 'chat RPC'), [ErrorEnum.ErrorOk]);
        assert.deepStrictEqual(await within(received.promise, 'chat delivery'), [sender.playerid, 'hello world']);
        // 连接编号不能作为目标玩家编号使用。
        assert.deepStrictEqual(await within(sender.chatDes(receiver.getSocketId(), 'wrong id'), 'connection id rejected'),
            [ErrorEnum.ErrorError, 'des not in game']);
        assert.deepStrictEqual(await within(sender.chatDes(999999, 'missing player'), 'chat error'),
            [ErrorEnum.ErrorError, 'des not in game']);
    }
});

test('gate rejects entering before login and routing before entering', async context => {
    const { game, c1 } = await setup(context);
    assert.deepStrictEqual(await within(c1.enterGame(game.id, player1), 'enter without login'), [ErrorEnum.ErrorError, 'not login']);
    assert.deepStrictEqual(await within(c1.chatDes(1, 'not in game'), 'route without game'), [ErrorEnum.ErrorError, 'game not found']);
    assert.deepStrictEqual(await within(c1.login(), 'login'), [ErrorEnum.ErrorOk]);
    assert.deepStrictEqual(await within(c1.enterGame(999, player1), 'missing game'), [ErrorEnum.ErrorError, 'game not found']);
    assert.deepStrictEqual(await within(c1.exit(), 'exit without game'), [ErrorEnum.ErrorOk]);
    assert.equal(c1.logined, false);
});

test('gate translates events and keeps RPC sessions separate in both directions', async context => {
    const { game, c1 } = await setup(context);
    await within(c1.login(), 'login');
    await within(c1.enterGame(game.id, player1), 'enter game');
    const echo = 910100;
    // 消息处理器接收到的尾部包含当前连接的 session，只移除这一项。
    game.gate.onClientCallback(echo, (id: number, ...args: any[]) => [ErrorEnum.ErrorOk, id, ...args.slice(0, -1)]);
    c1.cbHandle.register(echo, (...args: any[]) => [ErrorEnum.ErrorOk, ...args.slice(0, -1)],
        null, SocketParamEnum.noSocket, 'game RPC');
    assert.deepStrictEqual(await within(c1.asendCallback(echo, 'request', 42), 'client to game RPC'),
        [ErrorEnum.ErrorOk, c1.getSocketId(), 'request', 42]);
    assert.deepStrictEqual(await within(game.gate.asendClient(c1.getSocketId(), [echo, 'reply', 43]), 'game to client RPC'),
        [ErrorEnum.ErrorOk, 'reply', 43]);
    const received = deferred<[number, string]>();
    game.gate.onClientMessage(echo, (id: number, text: string) => received.resolve([id, text]));
    c1.sendMsg(echo, 'ordinary message');
    assert.deepStrictEqual(await within(received.promise, 'client to game message'), [c1.getSocketId(), 'ordinary message']);
    assert.deepStrictEqual(c1.callback.callbacks, {});
    assert.deepStrictEqual(game.gate.callback.callbacks, {});
});

test('exit confirms player cleanup before another client sends a chat', async context => {
    const { gate, game, c1, c2 } = await setup(context);
    for (const [client, playerid] of [[c1, player1], [c2, player2]] as const) {
        await within(client.login(), 'login');
        await within(client.enterGame(game.id, playerid), 'enter game');
    }
    const clientid = c2.getSocketId();
    assert.deepStrictEqual(await within(c2.exit(), 'exit'), [ErrorEnum.ErrorOk]);
    assert.equal(game.context.players.findPlayer(player2), undefined);
    assert.equal(game.context.players.findClient(clientid), undefined);
    await waitUntil(() => !gate.clients.findById(clientid), 'client disconnect after exit');
    assert.equal(c2.logined, false);
    assert.equal(c2.gameid, 0);
    assert.equal(c2.playerid, 0);
    assert.deepStrictEqual(await within(c1.chatDes(player2, 'after exit'), 'chat after exit'),
        [ErrorEnum.ErrorError, 'des not in game']);
    const replacement = new GameClient('replacement-client', c2.logger, { checktimeout: true });
    context.after(() => replacement.destroy('test cleanup'));
    assert((await within(replacement.connectServer(`ws://127.0.0.1:${gate.clients.io.port}`, () => {}),
        'replacement client connect'))[0]);
    assert.deepStrictEqual(await within(replacement.login(), 'login again'), [ErrorEnum.ErrorOk]);
    assert.deepStrictEqual(await within(replacement.enterGame(game.id, player2), 'enter again'), [ErrorEnum.ErrorOk]);
});

test('client disconnect notifies game and releases both player indexes', async context => {
    const { gate, game, c1, c2 } = await setup(context);
    await within(c1.login(), 'login');
    await within(c1.enterGame(game.id, player1), 'enter game');
    const clientid = c1.getSocketId();
    c1.destroy('simulate client disconnect');
    await waitUntil(() => !gate.clients.findById(clientid) && !game.context.players.findPlayer(player1), 'disconnect cleanup');
    assert.equal(game.context.players.findClient(clientid), undefined);
    // 同一个玩家可以从另一个连接重新进入。
    await within(c2.login(), 'replacement login');
    assert.deepStrictEqual(await within(c2.enterGame(game.id, player1), 'replacement enter'), [ErrorEnum.ErrorOk]);
    assert.equal(game.context.players.findPlayer(player1)?.clientid, c2.getSocketId());
});

test('顶号复用原玩家并通知、断开旧连接，非法玩家编号仍被拒绝', async context => {
    const { gate, game, c1, c2 } = await setup(context);
    await within(c1.login(), 'login1');
    await within(c2.login(), 'login2');
    await within(c1.enterGame(game.id, player1), 'enter1');
    const player = game.context.players.findPlayer(player1);
    const oldClientId = c1.getSocketId();
    player.fightWins = 7;
    const kicked = deferred<string>();
    c1.onMessage(MsgClientEnum.c_kicked, reason => kicked.resolve(reason));
    for (const playerid of [0, -1, 1.5]) {
        assert.deepStrictEqual(await within(c2.enterGame(game.id, playerid), 'invalid player'),
            [ErrorEnum.ErrorError, 'invalid playerid']);
    }
    assert.deepStrictEqual(await within(c2.enterGame(game.id, player1), 'replace player'), [ErrorEnum.ErrorOk]);
    assert.match(await within(kicked.promise, 'kick notification'), /顶号/);
    await waitUntil(() => !gate.clients.findById(oldClientId), 'old connection closed');
    assert.equal(game.context.players.findPlayer(player1), player);
    assert.equal(player.fightWins, 7);
    assert.equal(player.clientid, c2.getSocketId());
    assert.equal(player.disconnected, false);
    assert.equal(game.context.players.findClient(oldClientId), undefined);
    assert.equal(game.context.players.findClient(c2.getSocketId()), player);
    // 延迟到达的旧连接断线通知不能影响新连接。
    assert.equal(await game.context.players.disconnectClient(oldClientId), false);
    assert.equal(player.disconnected, false);
    const received = deferred<[number, string]>();
    c2.onBroadcast(MsgClientEnum.bc_chat, (id, text) => received.resolve([id, text]));
    game.context.players.bcChat(player1, 'after replacement');
    assert.deepEqual(await within(received.promise, 'new connection joined world'), [player1, 'after replacement']);
});

test('disconnect while entering does not leave a player in game', async context => {
    const { gate, game, c1 } = await setup(context);
    await within(c1.login(), 'login');
    const entered = deferred<void>();
    const release = deferred<void>();
    const clientid = c1.getSocketId();
    game.gate.onClientCallback(MsgGameGateEnum.gate2game_entergame, async (id: number, playerid: number) => {
        await game.context.players.enterGame(id, playerid);
        entered.resolve();
        await release.promise;
        return [ErrorEnum.ErrorOk];
    });
    const entering = c1.enterGame(game.id, player1);
    await within(entered.promise, 'game entered before reply');
    c1.destroy('disconnect during enter');
    await waitUntil(() => !gate.clients.findById(clientid), 'gate sees disconnect');
    release.resolve();
    assert.equal((await within(entering, 'enter cancelled'))[0], ErrorEnum.Callback_disconnect);
    await waitUntil(() => !game.context.players.findPlayer(player1), 'late entry cleanup');
    assert.equal(game.context.players.findClient(clientid), undefined);
});

test('concurrent enter and exit cannot leave one connection in two games', async context => {
    const { gate, game, c1 } = await setup(context);
    const other = new GameServer(200, c1.logger, { checktimeout: true });
    context.after(() => other.gate.destroy('test cleanup'));
    assert(await within(other.start(`ws://127.0.0.1:${gate.games.io.port}`), 'second game'));
    await within(c1.login(), 'login');
    const entered = deferred<void>();
    const release = deferred<void>();
    context.after(() => release.resolve());
    game.gate.onClientCallback(MsgGameGateEnum.gate2game_entergame, async (clientid: number, playerid: number) => {
        await game.context.players.enterGame(clientid, playerid);
        entered.resolve();
        await release.promise;
        return [ErrorEnum.ErrorOk];
    });
    const first = c1.enterGame(game.id, player1);
    await within(entered.promise, 'first entry pending');
    assert.deepStrictEqual(await within(c1.enterGame(other.id, player2), 'concurrent entry'),
        [ErrorEnum.ErrorError, 'already in game']);
    assert.deepStrictEqual(await within(c1.exit(), 'exit during entry'), [ErrorEnum.ErrorError, 'entering game']);
    release.resolve();
    assert.deepStrictEqual(await within(first, 'first entry result'), [ErrorEnum.ErrorOk]);
    assert(game.context.players.findPlayer(player1));
    assert.equal(other.context.players.findPlayer(player2), undefined);
    assert.equal(c1.gameid, game.id);
});

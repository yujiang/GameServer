import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { GameFights } from '../src/game/GameFights';
import { Player } from '../src/game/player/Player';
import type { GlobalContext } from '../src/game/GlobalContext';
import type { FightSettlement } from '../src/fight/shared/gate';
import { FAILED, OK } from '../src/fight/shared/protocol';

const settlement = (sessionId: number): FightSettlement => ({
    gameId: 1,
    sessionId,
    clientId: 2,
    playerId: 3,
    fightServerId: 1,
    result: { fid: 1, result: 0, turn: 0, cancelled: true },
});

test('startBattleAsync receives settlement before the start RPC returns', async () => {
    const result = settlement(7);
    const player = new Player({
        fights: {
            genSessionId: () => 7,
            startBattleId: async (owner: Player, _fightId: number, sessionId: number) => {
                assert.equal(sessionId, 7);
                owner.emit('over', result);
                return [OK];
            },
        },
    } as unknown as GlobalContext, 2, 3);

    assert.equal(await player.startBattleAsync(1), result);
    assert.equal(player.emitter.listenerCount('over'), 0);
});

test('startBattleAsync ignores another session and removes its listener on completion', async () => {
    const player = new Player({
        fights: {
            genSessionId: () => 7,
            startBattleId: async () => [OK],
        },
    } as unknown as GlobalContext, 2, 3);
    const pending = player.startBattleAsync(1);
    player.emit('over', settlement(8));
    const result = settlement(7);
    player.emit('over', result);

    assert.equal(await pending, result);
    assert.equal(player.emitter.listenerCount('over'), 0);
});

test('startBattleAsync removes listeners after rejection or exception', async () => {
    const context = {
        fights: {
            genSessionId: () => 7,
            startBattleId: async () => [FAILED],
        },
    };
    const player = new Player(context as unknown as GlobalContext, 2, 3);
    assert.equal(await player.startBattleAsync(1), undefined);
    assert.equal(player.emitter.listenerCount('over'), 0);

    context.fights.startBattleId = async () => {
        throw new Error('RPC failed');
    };
    await assert.rejects(player.startBattleAsync(1), /RPC failed/);
    assert.equal(player.emitter.listenerCount('over'), 0);
});

test('settlement retries are acknowledged after a new battle or player exit', () => {
    let player: Player | undefined;
    let exits = 0;
    const context = {
        gameid: 1,
        players: {
            findPlayer: () => player,
            exitDisconnected: () => {
                exits++;
            },
        },
    } as unknown as GlobalContext;
    const fights = Object.assign(Object.create(GameFights.prototype), {
        context,
        completedSessions: new Set<number>(),
    }) as GameFights;
    player = new Player(context, 2, 3);
    player.fightsession = 7;
    let events = 0;
    player.on('over', () => {
        events++;
        assert.deepEqual(fights.settle(settlement(7)), [OK]);
    });

    assert.deepEqual(fights.settle(settlement(7)), [OK]);
    assert.equal(player.fightsession, undefined);
    player.fightsession = 8;
    assert.deepEqual(fights.settle(settlement(7)), [OK]);
    assert.equal(player.fightsession, 8);
    player = undefined;
    assert.deepEqual(fights.settle(settlement(7)), [OK]);
    assert.equal(events, 1);
    assert.equal(exits, 1);
    assert.equal(fights.settle(settlement(9))[0], FAILED);
});

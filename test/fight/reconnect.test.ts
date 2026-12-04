import test from 'node:test';
import assert from 'node:assert/strict';
import { FightClient, FightResultEnum, removeFight } from '@mosnpm/tb';
import { FightServer } from '../../src/fight/server';
import type { BattleNotification } from '../../src/fight/peer';
import { OK } from '../../src/fight/shared/protocol';
import { waitUntil } from '../helpers';
import { globalIdFor } from './fixtures';

for (const mode of ['pc', 'west'] as const) {
    test(`${mode} 顶号先发当前 start/side，再重发有效输入窗口且不延长倒计时`, async t => {
        const events: BattleNotification[] = [];
        const server = new FightServer({ globalId: globalIdFor(mode), actionMs: 0, logger: { error: assert.fail } });
        t.after(() => server.close());
        assert.equal(server.startBattle({ id: 'reconnect', notify: event => events.push(event) }, {
            fightId: 361,
        })[0], OK);
        const session = server.sessions.get('reconnect')!;
        await waitUntil(() => Boolean(session.window?.units.length), 'waiting for input');
        const original = session.window!;
        const unit = session.fight.getUnitById(original.units[0].uid);
        unit.attr.point.hp = Math.max(1, unit.attr.point.hp - 1);
        if (mode === 'west') session.inputDeadline = Date.now() + 2000;

        const deadline = session.inputDeadline;
        const recorded = JSON.stringify(session.loop.record?.messages);
        events.length = 0;
        server.setOnline('reconnect');
        assert.deepEqual(events.map(event => event.type), ['battle', 'waiting']);
        const snapshot = events[0];
        assert(snapshot.type === 'battle');
        assert.equal(snapshot.snapshot, true);
        assert.deepEqual(snapshot.messages.map(message => message[0]), ['start', 'side', 'side', 'turn']);
        const view = new FightClient();
        view.onMsg(snapshot.messages);
        assert.equal(view.fid, session.fight.fid);
        assert.equal(view.turn, session.fight.turn);
        assert.deepEqual(view.sides, [0, 1].map(side =>
            structuredClone(session.fight.getSideUnits(side).map(value => value.getUnitMsg())),
        ));
        assert.equal(view.getUnitById(unit.uid)?.point.hp, unit.attr.point.hp);
        const waiting = events[1];
        assert(waiting.type === 'waiting');
        assert.equal(waiting.window.requestId, original.requestId);
        assert.equal(waiting.window.turn, original.turn);
        assert.deepEqual(waiting.window.units.map(value => value.uid), original.units.map(value => value.uid));
        assert.equal(session.inputDeadline, deadline);
        if (mode === 'west') {
            assert(waiting.window.remainingMs! > 0 && waiting.window.remainingMs! <= 2000);
            assert(waiting.window.remainingMs! < original.remainingMs!);
        }
        assert.equal(JSON.stringify(session.loop.record?.messages), recorded, '重连快照不进入录像');

        if (mode === 'west') {
            session.inputDeadline = Date.now() - 1;
            events.length = 0;
            server.setOnline('reconnect');
            assert.deepEqual(events.map(event => event.type), ['battle']);
        }

        // 已过期或空窗口只同步战况，不制造新的输入等待。
        session.window = { ...original, turn: original.turn - 1 };
        events.length = 0;
        server.setOnline('reconnect');
        assert.deepEqual(events.map(event => event.type), ['battle']);
        session.window = { ...original, units: [] };
        events.length = 0;
        server.setOnline('reconnect');
        assert.deepEqual(events.map(event => event.type), ['battle']);
    });
}

test('顶号将当前 waitDraw 视为完成，后续描写继续等待新确认', async t => {
    const events: BattleNotification[] = [];
    const server = new FightServer({ globalId: globalIdFor('pc'), actionMs: 0, logger: { error: assert.fail } });
    t.after(() => server.close());
    assert.equal(server.startBattle({ id: 'draw', notify: event => events.push(event) }, {
        fightId: 361,
        waitRender: true,
    })[0], OK);
    const session = server.sessions.get('draw')!;
    await waitUntil(() => Boolean(session.drawing), 'first draw pending');
    const original = session.drawing!;
    let completed = false;
    void original.promise.then(() => { completed = true; });
    events.length = 0;
    server.setOnline('draw');
    await original.promise;
    assert.equal(completed, true);
    assert.equal(session.waitRender, true);
    assert.equal(events[0].type, 'battle');
    await waitUntil(
        () => Boolean(session.drawing && session.drawing.renderId !== original.renderId),
        'next draw pending',
    );
    const next = session.drawing!;
    assert.equal(server.rendered('draw', { fid: session.fight.fid, renderId: original.renderId }), false);
    assert.equal(session.drawing, next);
    assert.equal(server.rendered('draw', { fid: session.fight.fid, renderId: next.renderId }), true);
    await next.promise;
});

test('战斗结束后的最后一次 waitDraw 也由顶号释放，正常发送结算', async t => {
    let finished = false;
    const server = new FightServer({ globalId: globalIdFor('pc'), logger: { error: assert.fail } });
    t.after(() => server.close());
    assert.equal(server.startBattle({
        id: 'final-draw',
        notify: event => { if (event.type === 'finished') finished = true; },
    }, { fightId: 361, waitRender: true })[0], OK);
    const session = server.sessions.get('final-draw')!;
    t.after(() => removeFight(session.fight.fid, session.fight));
    session.loop.run = async () => {
        session.fight.setWin(FightResultEnum.attack);
        return FightResultEnum.attack;
    };
    await waitUntil(() => Boolean(session.drawing), 'final draw pending');
    assert.equal(session.fight.isEnd(), true);
    server.setOnline('final-draw');
    await waitUntil(() => finished, 'settlement after final draw');
    assert.equal(server.sessions.has('final-draw'), false);
});

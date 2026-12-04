import { FightMsgEnum } from '../MsgGame';
import type { IOServer, IOClient, IOServerSocket } from '@mosnpm/litesocket';
import { FightRecord } from '@mosnpm/tb';
import { resolve } from 'node:path';
import { OK, FAILED, errorText } from './shared/protocol';
import type { FightServer } from './server';
import type { BattleNotification, BattleOwnerId, BattlePeer } from './peer';

function recordResult(read: () => unknown): [number, unknown] {
    try {
        return [OK, read()];
    } catch (error) {
        return [FAILED, errorText(error)];
    }
}

type SendMessage = (message: number, ...args: unknown[]) => void;
let nextBindingId = 1;

// 将战斗层事件翻译为现有线上协议，两种网络接入共用这一处映射。
export function sendNotification(send: SendMessage, event: BattleNotification): void {
    switch (event.type) {
        case 'battle':
            send(FightMsgEnum.Battle, event.fid, event.messages);
            break;
        case 'waiting':
            send(FightMsgEnum.Waiting, event.window);
            break;
        case 'hint':
            send(FightMsgEnum.Hint, event.hint);
            break;
        case 'finished':
            send(FightMsgEnum.Finished, event.result);
            break;
        case 'draw':
            send(FightMsgEnum.Draw, event.request);
            break;
    }
}

/** 为已有IOServer绑定战斗协议；返回函数供宿主在关闭此网络入口前回收其战斗。 */
export function bindFightServer(network: IOServer, fights: FightServer): () => void {
    const prefix = `ioserver:${nextBindingId++}:`;
    const owners = new Set<BattleOwnerId>();
    const ownerId = (socket: IOServerSocket) => prefix + socket.id;
    network.onCallback(FightMsgEnum.TopList, (_socket, fightId) =>
        recordResult(() => FightRecord.list(fightId, resolve(fights.recordDir, 'top'))),
    );
    network.onCallback(FightMsgEnum.TopRecord, (_socket, fightId, index) =>
        recordResult(() => FightRecord.load(fightId, index, resolve(fights.recordDir, 'top'))),
    );
    network.onCallback(FightMsgEnum.RecordList, (_socket, fightId) =>
        recordResult(() => FightRecord.list(fightId, fights.recordDir)),
    );
    network.onCallback(FightMsgEnum.Record, (_socket, fightId, index) =>
        recordResult(() => FightRecord.load(fightId, index, fights.recordDir)),
    );
    network.onCallback(FightMsgEnum.Catalog, () => [OK, fights.catalog()]);
    network.onCallback(FightMsgEnum.Start, (socket, options) => {
        const id = ownerId(socket);
        owners.add(id);
        const peer: BattlePeer = {
            id,
            notify: event => sendNotification((...args) => socket.sendMsg(...args), event),
        };
        return fights.startBattle(peer, options);
    });

    network.onCallback(FightMsgEnum.Input, (socket, request) => fights.submit(ownerId(socket), request));
    network.onMessage(FightMsgEnum.Rendered, (socket, request) => {
        fights.rendered(ownerId(socket), request);
    });
    network.onCallback(FightMsgEnum.Stop, socket => {
        fights.stopBattle(ownerId(socket), '已退出本场战斗');
        return [OK];
    });

    // 普通断线自动回收本连接的战斗，其他接入来源继续运行。
    network.onClient('client-disconnect', socket => {
        const id = ownerId(socket);
        owners.delete(id);
        fights.stopBattle(id, '连接已断开');
    });
    return () => {
        for (const id of owners) {
            fights.stopBattle(id, '网络入口已关闭');
        }
        owners.clear();
    };
}

/** 通过主动建立的IOClient接收上游RPC；返回的清理函数供宿主在断线时调用。 */
export function bindFightClient(client: IOClient, fights: FightServer, ownerId: BattleOwnerId): () => void {
    const peer: BattlePeer = {
        id: ownerId,
        notify: event => sendNotification((...args) => client.sendMsg(...args), event),
    };
    client.onCallback(FightMsgEnum.TopList, fightId =>
        recordResult(() => FightRecord.list(fightId, resolve(fights.recordDir, 'top'))),
    );
    client.onCallback(FightMsgEnum.TopRecord, (fightId, index) =>
        recordResult(() => FightRecord.load(fightId, index, resolve(fights.recordDir, 'top'))),
    );
    client.onCallback(FightMsgEnum.RecordList, fightId =>
        recordResult(() => FightRecord.list(fightId, fights.recordDir)),
    );
    client.onCallback(FightMsgEnum.Record, (fightId, index) =>
        recordResult(() => FightRecord.load(fightId, index, fights.recordDir)),
    );
    client.onCallback(FightMsgEnum.Catalog, () => [OK, fights.catalog()]);
    client.onCallback(FightMsgEnum.Start, options => fights.startBattle(peer, options));
    client.onCallback(FightMsgEnum.Input, request => fights.submit(ownerId, request));
    client.onMessage(FightMsgEnum.Rendered, request => {
        fights.rendered(ownerId, request);
    });
    client.onCallback(FightMsgEnum.Stop, () => {
        fights.stopBattle(ownerId, '已退出本场战斗');
        return [OK];
    });

    return () => fights.stopBattle(ownerId, '上游连接已断开');
}

import { IOServer, NetEventEnum, isCallbackMod } from '@mosnpm/litesocket';
import type { IOServerSocket, LiteLogger, FirstErrorRt, msgData } from '@mosnpm/litesocket';
import { FightGateMsg } from '../fight/shared/gate';
import type { FightDelegation, FightSettlement } from '../fight/shared/gate';
import { FAILED, OK } from '../fight/shared/protocol';
import type { BattleFinished, BattleStarted } from '../fight/shared/protocol';
import type { BattleNotification } from '../fight/peer';
import { sendNotification } from '../fight/network';
import { MsgGameGateEnum, FightMsgEnum } from '../MsgGame';
import type { GateClients, ClientData } from './GateClients';
import type { GateGames, GateGameData } from './GateGames';

interface WorkerConnection { id: number; globalId: number; socket: IOServerSocket }
export interface FightRoute {
    request: FightDelegation;
    worker: WorkerConnection;
    started?: BattleStarted;
    creating: boolean;
    done: Promise<void>;
    complete(): void;
    notifications: BattleNotification[];
    result?: BattleFinished;
    settling?: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

/** Gate 的战斗连接池；只在创建战斗时轮询，后续路由按 battleId 固定。 */
export class GateFights extends IOServer {
    readonly workers = new Map<number, WorkerConnection>();
    readonly battles = new Map<string, FightRoute>();
    readonly clients = new Map<number, FightRoute>();
    private readonly completed = new Set<string>();
    private next = 0;
    constructor(name: string, logger: LiteLogger, readonly clientServer: GateClients, readonly gameServer: GateGames) {
        super(name, logger, { checktimeout: true, checkIntervalMs: 50 });
        this.onCallback(FightGateMsg.Register, (socket, id: number, globalId: number) => {
            if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(globalId) || globalId < 0) return [FAILED, '非法Fight注册'];
            if (this.workers.has(id) || [...this.workers.values()].some(worker => worker.socket === socket)) return [FAILED, 'Fight编号已注册'];
            this.workers.set(id, { id, globalId, socket });
            return [OK];
        });
        gameServer.onCallback(MsgGameGateEnum.game2gate_fight_start, (socket, request) => this.delegate(socket, request));
        this.onMessage(FightGateMsg.Notification, (socket, battleId: string, event: BattleNotification) => {
            const route = this.battles.get(battleId);
            if (!route || route.worker.socket !== socket || event?.type === 'finished') return;
            if (route.creating) route.notifications.push(event);
            else this.forward(route, event);
        });
        this.onCallback(FightGateMsg.Finished, (socket, battleId: string, result: BattleFinished) => {
            const route = this.battles.get(battleId);
            if (!route) return this.completed.has(battleId) ? [OK] : [FAILED, '未知战斗'];
            if (route.worker.socket !== socket || !result || (route.started && result.fid !== route.started.fid)) return [FAILED, '战斗结果来源不匹配'];
            route.result ??= result;
            return this.settle(route);
        });
    }

    async delegate(game: IOServerSocket, request: FightDelegation): Promise<FirstErrorRt> {
        const client = this.clientServer.findById(request?.clientId);
        const owner = client?.customData as ClientData;
        const gameData = game.customData as GateGameData;
        if (!client?.connected || !owner?.gameid || gameData?.gameid !== owner.gameid || request.gameId !== owner.gameid || request.player?.playerId !== owner.playerid) return [FAILED, '战斗玩家归属不匹配'];
        if (typeof request.battleId !== 'string' || !request.battleId || this.battles.has(request.battleId) || this.completed.has(request.battleId) || this.clients.has(client.id)) return [FAILED, '重复开战'];
        const available = [...this.workers.values()].filter(worker => worker.socket.connected && worker.globalId === request.globalId);
        if (!available.length) return [FAILED, '没有可用的FightServer'];
        const worker = available[this.next++ % available.length];
        let complete!: () => void;
        const done = new Promise<void>(resolve => { complete = resolve; });
        const route: FightRoute = { request, worker, creating: true, notifications: [], done, complete };
        this.battles.set(request.battleId, route);
        this.clients.set(client.id, route);
        const result = await worker.socket.asendMod(NetEventEnum.eventCallback, [FightGateMsg.Create, request], 5000);
        if (result[0] !== OK || !client.connected || this.battles.get(request.battleId) !== route) {
            this.abort(route);
            return result[0] !== OK ? result : [FAILED, '创建战斗期间连接已断开'];
        }
        route.started = result[1];
        route.creating = false;
        for (const event of route.notifications.splice(0)) this.forward(route, event);
        if (route.result) void this.settle(route);
        return [OK, route.started];
    }


    /** Returns false only when this fight request must continue to Game. */
    async routeClient(socket: IOServerSocket, stype: string, data: msgData): Promise<boolean> {
        // 开战必须由 Game 生成权威委托；目录和录像查询仍由 Game 处理。
        switch (data[0]) {
            case FightMsgEnum.Catalog:
            case FightMsgEnum.Start:
            case FightMsgEnum.RecordList:
            case FightMsgEnum.Record:
            case FightMsgEnum.TopList:
            case FightMsgEnum.TopRecord:
                return false;
        }
        const callback = isCallbackMod(stype);
        const session = data[data.length - 1];
        const reply = (result: FirstErrorRt) => { if (callback) socket.emit(NetEventEnum.eventCallbacked, [session, result]); };
        if (data[0] !== FightMsgEnum.Input && data[0] !== FightMsgEnum.Stop && data[0] !== FightMsgEnum.Rendered) {
            reply([FAILED, '不支持的客户端战斗消息']);
            return true;
        }
        const route = this.clients.get(socket.id);
        if (!route || route.creating || route.result || !route.worker.socket.connected) { reply([FAILED, '当前没有进行中的战斗']); return true; }
        const owner = socket.customData as ClientData;
        if (owner.gameid !== route.request.gameId || owner.playerid !== route.request.player.playerId) { reply([FAILED, '战斗玩家归属不匹配']); return true; }
        const [message] = data;
        if (message === FightMsgEnum.Rendered) {
            route.worker.socket.sendMsg(FightGateMsg.Rendered, route.request.battleId, data[1]);
            reply([OK]);
            return true;
        }
        if (!callback) return true;
        if (owner.pending >= (this.clientServer.param.pendingMax || 10)) { reply([FAILED, 'too many pending']); return true; }
        owner.pending++;
        try {
            const result = await route.worker.socket.asendMod(NetEventEnum.eventCallback, [FightGateMsg.Command, route.request.battleId, message, data.slice(1, -1)], 5000);
            if (message === FightMsgEnum.Stop && result[0] === OK) {
                // 返回大厅前等待 Game 结算，避免马上再战仍撞上上一场状态。
                let timer: ReturnType<typeof setTimeout>;
                try {
                    const settled = await Promise.race([
                        route.done.then(() => true),
                        new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(false), 5000); }),
                    ]);
                    if (!settled) { reply([FAILED, '等待Game确认战斗结束']); return true; }
                } finally { clearTimeout(timer); }
            }
            reply(result);
        } finally { owner.pending--; }
        return true;
    }

    private forward(route: FightRoute, event: BattleNotification): void {
        const client = this.clientServer.findById(route.request.clientId);
        if (client?.connected) sendNotification((message, ...args) => client.sendMsg(message, ...args), event);
    }

    private async settle(route: FightRoute): Promise<FirstErrorRt> {
        if (route.creating || route.settling) return [FAILED, '等待Game结算'];
        route.settling = true;
        try {
            const game = this.gameServer.io && this.gameServer.findGame(route.request.gameId);
            if (!game) return [FAILED, 'Game暂不可用'];
            const settlement: FightSettlement = {
                battleId: route.request.battleId, gameId: route.request.gameId,
                clientId: route.request.clientId, playerId: route.request.player.playerId,
                fightServerId: route.worker.id, result: route.result,
            };
            const accepted = await game.asendMod(NetEventEnum.eventCallback, [MsgGameGateEnum.gate2game_fight_result, settlement], 5000);
            if (accepted[0] !== OK) return accepted;
            this.remove(route);
            // Game 完成结算再通知客户端结束，下一次开战不会撞上旧状态。
            this.forward(route, { type: 'finished', result: route.result });
            return [OK];
        } finally {
            route.settling = false;
            if (this.battles.get(route.request.battleId) === route && route.result) {
                clearTimeout(route.timer);
                route.timer = setTimeout(() => { void this.settle(route); }, 1000);
                route.timer.unref();
            }
        }
    }

    private remove(route: FightRoute): void {
        clearTimeout(route.timer);
        this.battles.delete(route.request.battleId);
        if (this.clients.get(route.request.clientId) === route) this.clients.delete(route.request.clientId);
        this.completed.add(route.request.battleId);
        route.complete();
    }
    private abort(route: FightRoute): void {
        this.remove(route);
        void route.worker.socket.asendCallback(FightGateMsg.Command, route.request.battleId, FightMsgEnum.Stop, []);
    }
    disconnectClient(clientId: number): void {
        const route = this.clients.get(clientId);
        if (!route) return;
        if (route.creating) return; // 创建确认后由 delegate 检查连接状态并回收。
        void route.worker.socket.asendCallback(FightGateMsg.Command, route.request.battleId, FightMsgEnum.Stop, []);
    }
    override onClientDisconnected(socket: IOServerSocket): void {
        super.onClientDisconnected(socket);
        for (const [id, worker] of this.workers) if (worker.socket === socket) this.workers.delete(id);
        for (const route of this.battles.values()) {
            if (route.worker.socket !== socket || route.creating) continue;
            route.result ??= { fid: route.started.fid, result: -1, turn: 0, cancelled: true, error: 'FightServer连接已断开' };
            void this.settle(route);
        }
    }
    override close(): void {
        for (const route of this.battles.values()) { clearTimeout(route.timer); route.complete(); }
        this.battles.clear();
        this.clients.clear();
        this.workers.clear();
        super.close();
    }
}

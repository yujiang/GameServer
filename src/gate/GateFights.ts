import { IOServer, NetEventEnum, isCallbackMod } from '@mosnpm/litesocket';
import type { IOServerSocket, LiteLogger, FirstErrorRt, msgData } from '@mosnpm/litesocket';
import { FightGateMsg, fightSessionKey } from '../fight/shared/gate';
import type { FightDelegation, FightSettlement } from '../fight/shared/gate';
import { FAILED, OK } from '../fight/shared/protocol';
import type { BattleFinished, BattleStarted } from '../fight/shared/protocol';
import type { BattleNotification } from '../fight/peer';
import { sendNotification } from '../fight/network';
import { MsgGameGateEnum, FightMsgEnum } from '../MsgGame';
import type { GateClients, ClientData } from './GateClients';
import type { GateGames, GateGameData } from './GateGames';

/** 已注册的 Fight 连接：id 是配置中的业务编号，socket 是 Fight 主动连接 Gate 的内网连接。 */
interface WorkerConnection {
    id: number;
    globalId: number;
    socket: IOServerSocket;
}

/** 一场战斗在 Gate 上的路由状态；不保存战斗循环或参与计算。 */
export interface FightRoute {
    /** 保存 Game、玩家和会话归属；顶号时仅更新 clientId，后续转发都以它为准。 */
    request: FightDelegation;
    worker: WorkerConnection;

    /** Fight 创建成功后的运行编号等信息，用于校验返回的结果。 */
    started?: BattleStarted;

    /** 创建 RPC 尚未确认时为 true：暂不接收客户端行动，先缓存 Fight 发来的通知。 */
    creating: boolean;

    /** 玩家连接已断开；保留路由让战斗继续，创建完成后也要通知 Fight 切为离线行动。 */
    disconnected?: boolean;

    /** 顶号后先等 Fight 的当前快照，避免把旧连接的输入/描写通知发给新连接。 */
    reconnecting?: boolean;

    /** 路由回收时完成；正常结束需等 Game 确认，创建失败和 Gate 关闭也会释放等待。 */
    done: Promise<void>;
    complete(): void;
    notifications: BattleNotification[];

    /** Fight 已结束但 Game 可能还未确认，保留首份结果用于结算重试。 */
    result?: BattleFinished;

    /** 防止 Fight 重发与 Gate 定时重试同时向 Game 发起结算。 */
    settling?: boolean;
    timer?: ReturnType<typeof setTimeout>;
}

/**
 * Gate 负责连接和路由，Game 按配置选定 FightServer 后，本场始终发往同一连接。
 *
 * 创建：Game -> Gate -> 指定 Fight；成功后启用客户端行动路由。
 * 战斗：Client -> Gate -> Fight；Fight 的战斗通知经 Gate 返回 Client。
 * 结束：Fight -> Gate -> 原 Game；Game 确认结算后回收路由，再通知 Client 结束。
 *
 * 玩家断线只通知 Fight 继续离线战斗；Fight 断线则把异常结果交回 Game 解除会话。
 */
export class GateFights extends IOServer {
    /** FightServer 业务编号 -> 已注册连接，供 Game 指定服务器时查找。 */
    readonly workers = new Map<number, WorkerConnection>();

    /** gameId:sessionId -> 路由，用于处理 Fight 发来的通知和结算。 */
    readonly battles = new Map<string, FightRoute>();

    /** 客户端连接编号 -> 同一路由，用于直接转发玩家行动，并限制同一连接重复开战。 */
    readonly clients = new Map<number, FightRoute>();

    /** 已回收的 gameId:sessionId；Fight 未收到确认而重发结果时，可以再次返回 OK。 */
    private readonly completed = new Set<string>();

    constructor(
        name: string,
        logger: LiteLogger,
        readonly clientServer: GateClients,
        readonly gameServer: GateGames,
    ) {
        super(name, logger, { checktimeout: true, checkIntervalMs: 50 });

        // 同一业务编号只能注册一次，同一 socket 也不能冒充多个 Fight。
        this.onCallback(FightGateMsg.Register, (socket, id: number, globalId: number) => {
            if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(globalId) || globalId < 0) {
                return [FAILED, '非法Fight注册'];
            }

            if (this.workers.has(id) || [...this.workers.values()].some(worker => worker.socket === socket)) {
                return [FAILED, 'Fight编号已注册'];
            }

            this.workers.set(id, { id, globalId, socket });
            return [OK];
        });

        gameServer.onCallback(MsgGameGateEnum.game2gate_fight_start, (socket, request) =>
            this.delegate(socket, request),
        );

        // 普通通知可以直接发给客户端；结束通知必须走下面有确认、可重试的结算 RPC。
        this.onMessage(
            FightGateMsg.Notification,
            (socket, gameId: number, sessionId: number, event: BattleNotification) => {
                const route = this.battles.get(fightSessionKey(gameId, sessionId));
                if (!route || route.worker.socket !== socket || event?.type === 'finished') return;

                if (route.reconnecting) {
                    if (event.type !== 'battle' || !event.snapshot) return;

                    route.reconnecting = false;
                    route.notifications.length = 0;
                }

                if (route.creating) route.notifications.push(event);
                else this.forward(route, event);
            },
        );

        // 逃跑、取消和正常结束共用回收流程；血蓝回写和奖惩由 Game 按结果类型处理。
        for (const message of [FightGateMsg.Finished, FightGateMsg.Runaway]) {
            this.onCallback(message, (socket, gameId: number, sessionId: number, result: BattleFinished) => {
                const key = fightSessionKey(gameId, sessionId);
                const route = this.battles.get(key);
                if (!route) return this.completed.has(key) ? [OK] : [FAILED, '未知战斗'];

                if (
                    route.worker.socket !== socket ||
                    !result ||
                    (route.started && result.fid !== route.started.fid)
                ) {
                    return [FAILED, '战斗结果来源不匹配'];
                }

                route.result ??= result;
                return this.settle(route);
            });
        }
    }

    /** 校验委托归属 -> 预占路由 -> 请求 Fight 创建 -> 确认后释放缓存的通知和结果。 */
    async delegate(game: IOServerSocket, request: FightDelegation): Promise<FirstErrorRt> {
        const client = this.clientServer.findById(request?.clientId);
        const owner = client?.customData as ClientData;
        const gameData = game.customData as GateGameData;

        // 发送委托的 Game、客户端当前所在的 Game，以及玩家编号必须一致。
        if (
            !client?.connected ||
            !owner?.gameid ||
            gameData?.gameid !== owner.gameid ||
            request.gameId !== owner.gameid ||
            request.player?.playerId !== owner.playerid
        ) {
            return [FAILED, '战斗玩家归属不匹配'];
        }

        const key = fightSessionKey(request.gameId, request.sessionId);
        if (
            !Number.isSafeInteger(request.sessionId) ||
            request.sessionId <= 0 ||
            this.battles.has(key) ||
            this.completed.has(key) ||
            this.clients.has(client.id)
        ) {
            return [FAILED, '重复开战'];
        }

        const worker = this.workers.get(request.fightServerId);
        if (!worker?.socket.connected || worker.globalId !== request.globalId) {
            return [FAILED, '指定的FightServer不可用'];
        }

        // 第一次 await 前登记两个索引：防止重复开战，也能接住先于创建回包到达的通知。
        let complete!: () => void;
        const done = new Promise<void>(resolve => {
            complete = resolve;
        });
        const route: FightRoute = { request, worker, creating: true, notifications: [], done, complete };
        this.battles.set(key, route);
        this.clients.set(client.id, route);
        const result = await worker.socket.asendMod(
            NetEventEnum.eventCallback,
            [FightGateMsg.Create, request],
            5000,
        );
        if (result[0] !== OK || this.battles.get(key) !== route) {
            this.abort(route);
            return result[0] !== OK ? result : [FAILED, '创建战斗期间连接已断开'];
        }

        route.started = result[1];
        route.creating = false;

        // 创建等待期间玩家可能断线；仍保留战斗，由 Fight 自动行动直到结束。
        const currentClient = this.clientServer.findById(route.request.clientId);
        if (route.disconnected || !currentClient?.connected) {
            worker.socket.sendMsg(FightGateMsg.Disconnected, request.gameId, request.sessionId);
        }
        for (const event of route.notifications.splice(0)) {
            this.forward(route, event);
        }

        // 极短战斗可能已经返回结果，创建确认完成后才能把它交给 Game 结算。
        if (route.result) this.settle(route);
        return [OK, route.started];
    }

    /** 返回 true 表示 Gate 已处理；返回 false 则由 GateClients 继续转发给 Game。 */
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

        // 客户端 RPC 的 session 在消息末尾；Gate->Fight 使用独立 session，回包时还原客户端的编号。
        const session = data[data.length - 1];
        const reply = (result: FirstErrorRt) => {
            if (callback) socket.emit(NetEventEnum.eventCallbacked, [session, result]);
        };
        if (
            data[0] !== FightMsgEnum.Input &&
            data[0] !== FightMsgEnum.Stop &&
            data[0] !== FightMsgEnum.Rendered
        ) {
            reply([FAILED, '不支持的客户端战斗消息']);
            return true;
        }

        const route = this.clients.get(socket.id);
        if (!route || route.creating || route.result || !route.worker.socket.connected) {
            reply([FAILED, '当前没有进行中的战斗']);
            return true;
        }

        const owner = socket.customData as ClientData;
        if (owner.gameid !== route.request.gameId || owner.playerid !== route.request.player.playerId) {
            reply([FAILED, '战斗玩家归属不匹配']);
            return true;
        }

        const [message] = data;

        // 描写确认通常是单向消息，不占用等待响应的 RPC 名额。
        if (message === FightMsgEnum.Rendered) {
            route.worker.socket.sendMsg(
                FightGateMsg.Rendered,
                route.request.gameId,
                route.request.sessionId,
                data[1],
            );
            reply([OK]);
            return true;
        }

        if (!callback) return true;

        // 战斗输入和普通 Game 业务共用客户端 pending 计数，避免绕过 Gate 的并发限制。
        if (owner.pending >= (this.clientServer.param.pendingMax || 10)) {
            reply([FAILED, 'too many pending']);
            return true;
        }

        owner.pending++;
        try {
            // 去掉外层消息 ID 和客户端 session，只转发业务参数；gameId/sessionId 从 Gate 路由取得。
            const result = await route.worker.socket.asendMod(
                NetEventEnum.eventCallback,
                [
                    FightGateMsg.Command,
                    route.request.gameId,
                    route.request.sessionId,
                    message,
                    data.slice(1, -1),
                ],
                5000,
            );
            if (message === FightMsgEnum.Stop && result[0] === OK) {
                // 返回大厅前等待 Game 结算，避免马上再战仍撞上上一场状态。
                let timer: ReturnType<typeof setTimeout>;
                try {
                    const settled = await Promise.race([
                        route.done.then(() => true),
                        new Promise<boolean>(resolve => {
                            timer = setTimeout(() => resolve(false), 5000);
                        }),
                    ]);
                    if (!settled) {
                        reply([FAILED, '等待Game确认战斗结束']);
                        return true;
                    }
                } finally {
                    clearTimeout(timer);
                }
            }
            reply(result);
        } finally {
            owner.pending--;
        }
        return true;
    }

    /** 给当前在线客户端发送通知；离线时丢弃展示消息，战斗和结算继续。 */
    private forward(route: FightRoute, event: BattleNotification): void {
        const client = this.clientServer.findById(route.request.clientId);
        if (client?.connected) {
            sendNotification((message, ...args) => client.sendMsg(message, ...args), event);
        }
    }

    /** 将已保存的战斗结果交回原 Game；只有 Game 返回 OK 才回收路由。 */
    private async settle(route: FightRoute): Promise<FirstErrorRt> {
        if (route.creating || route.settling) return [FAILED, '等待Game结算'];

        route.settling = true;
        try {
            const game = this.gameServer.io && this.gameServer.findGame(route.request.gameId);
            if (!game) return [FAILED, 'Game暂不可用'];

            // 玩家与会话归属取原始委托，结果内容取 Fight，Gate 不自行回写属性或执行奖惩。
            const settlement: FightSettlement = {
                gameId: route.request.gameId,
                sessionId: route.request.sessionId,
                clientId: route.request.clientId,
                playerId: route.request.player.playerId,
                fightServerId: route.worker.id,
                result: route.result,
            };
            const message =
                route.result.runaway || route.result.cancelled
                    ? FightMsgEnum.f2g_runaway
                    : FightMsgEnum.f2g_fightover;
            const accepted = await game.asendMod(NetEventEnum.eventCallback, [message, settlement], 5000);
            if (accepted[0] !== OK) return accepted;

            this.remove(route);

            // Game 完成结算再通知客户端结束，下一次开战不会撞上旧状态。
            this.forward(route, { type: 'finished', result: route.result });
            return [OK];
        } finally {
            route.settling = false;

            // Game 不在线、拒绝或 RPC 超时时保留结果，1 秒后重试；Fight 也可能重发，Game 负责去重。
            if (
                this.battles.get(fightSessionKey(route.request.gameId, route.request.sessionId)) === route &&
                route.result
            ) {
                clearTimeout(route.timer);
                route.timer = setTimeout(() => {
                    void this.settle(route);
                }, 1000);
                route.timer.unref();
            }
        }
    }

    /** 统一回收索引和重试计时器，同时唤醒等待本场结束的 Stop 请求。 */
    private remove(route: FightRoute): void {
        clearTimeout(route.timer);
        this.battles.delete(fightSessionKey(route.request.gameId, route.request.sessionId));
        if (this.clients.get(route.request.clientId) === route) {
            this.clients.delete(route.request.clientId);
        }
        this.completed.add(fightSessionKey(route.request.gameId, route.request.sessionId));
        route.complete();
    }

    /** 创建未确认成功时撤销路由，并尝试停止 Fight 侧可能已创建的战斗。 */
    private abort(route: FightRoute): void {
        this.remove(route);
        void route.worker.socket.asendCallback(
            FightGateMsg.Command,
            route.request.gameId,
            route.request.sessionId,
            FightMsgEnum.Stop,
            [],
        );
    }

    /** 顶号复用战斗和会话，仅迁移客户端索引；旧连接断线不能影响新连接。 */
    replaceClient(
        gameId: number,
        playerId: number,
        previousId: number,
        clientId: number,
        sessionId?: number,
    ): void {
        const route = sessionId === undefined
            ? this.clients.get(previousId)
            : this.battles.get(fightSessionKey(gameId, sessionId));
        if (
            !route ||
            route.request.gameId !== gameId ||
            route.request.player.playerId !== playerId ||
            route.request.clientId !== previousId
        ) {
            return;
        }

        this.clients.delete(previousId);
        route.request.clientId = clientId;
        route.disconnected = false;
        route.reconnecting = true;
        route.notifications.length = 0;
        this.clients.set(clientId, route);
        route.worker.socket.sendMsg(FightGateMsg.Reconnected, gameId, route.request.sessionId, clientId);
    }

    /** 由 GateClients 在玩家断线时调用：不删除路由、不停止战斗，只通知离线状态。 */
    disconnectClient(clientId: number): void {
        const route = this.clients.get(clientId);
        if (!route) return;

        route.disconnected = true;
        if (!route.creating) {
            route.worker.socket.sendMsg(
                FightGateMsg.Disconnected,
                route.request.gameId,
                route.request.sessionId,
            );
        }
    }

    /** 此 IOServer 监听的是 Fight 连接；这里处理战斗服断线，不是玩家断线。 */

    // 几乎不会发生
    override onClientDisconnected(socket: IOServerSocket): void {
        super.onClientDisconnected(socket);
        for (const [id, worker] of this.workers) {
            if (worker.socket === socket) this.workers.delete(id);
        }
        for (const route of this.battles.values()) {
            // 创建中的路由由 delegate 的 RPC 失败分支处理；已开战的路由生成异常结算。
            if (route.worker.socket !== socket || route.creating) continue;

            route.result ??= {
                fid: route.started.fid,
                result: -1,
                turn: 0,
                cancelled: true,
                error: 'FightServer连接已断开',
            };
            void this.settle(route);
        }
    }

    /** Gate 关闭时释放本地计时器和等待者；不把进程关闭当作 Game 已完成业务结算。 */
    override close(): void {
        for (const route of this.battles.values()) {
            clearTimeout(route.timer);
            route.complete();
        }
        this.battles.clear();
        this.clients.clear();
        this.workers.clear();
        super.close();
    }
}

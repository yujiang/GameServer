import { FightMsgEnum } from '../MsgGame';
import { IOClient, NetEventEnum } from '@mosnpm/litesocket';
import type { LiteLogger } from '@mosnpm/litesocket';
import { FightServer } from './server';
import type { ServerOptions } from './server';
import type { BattleNotification } from './peer';
import { FightGateMsg, fightSessionKey } from './shared/gate';
import type { FightDelegation } from './shared/gate';
import { FAILED, OK } from './shared/protocol';
import type { BattleFinished, BattleStarted } from './shared/protocol';

/** 一场委托在网络层的状态；战斗运行会话由 FightServer 单独管理。 */
interface AssignedBattle {
    /** 原始委托，包含 Game、玩家和会话归属。 */
    request: FightDelegation;
    started?: BattleStarted;
    /** 战斗结束后保留结果，直到 Gate 确认 Game 已接收结算。 */
    result?: BattleFinished;
    timer?: ReturnType<typeof setTimeout>;
    /** 防止同一场战斗同时发起多个结果 RPC。 */
    sending?: boolean;
}

/**
 * FightServer 的网络宿主：主动连接 Gate，同一连接可以承载多场独立战斗。
 * 接受 Game 经 Gate 转来的委托，把行动交给 FightServer，并把战斗事件送回 Gate。
 * 普通通知直接转发；最终结果使用带确认的 RPC，Game 完成结算后才删除本地记录。
 */
export class FightWorker {
    /** 与 Gate 的内网连接，不直接连接玩家客户端。 */
    readonly gate: IOClient;

    /** 本地战斗管理器，负责读表、建队、运行循环和处理行动。 */
    readonly fights: FightServer;

    /** gameId:sessionId -> 委托记录；不同 Game 可以使用相同的数字会话号。 */
    readonly battles = new Map<string, AssignedBattle>();

    /** 主动关闭后禁止继续通知 Gate 或安排结果重试。 */
    private closed = false;

    constructor(
        readonly id: number,
        logger: LiteLogger,
        options: ServerOptions = {},
    ) {
        this.gate = new IOClient(`FightWorker${id}`, logger, { checktimeout: true, checkIntervalMs: 50 });
        this.fights = new FightServer(options);

        // 先登记委托再创建战斗，确保创建期间产生的事件也能找到对应记录。
        this.gate.onCallback(FightGateMsg.Create, (request: FightDelegation) => {
            if (!request || request.globalId !== this.fights.globalId) {
                return [FAILED, 'Fight规则不匹配'];
            }

            const key = fightSessionKey(request.gameId, request.sessionId);
            if (this.battles.has(key)) return [FAILED, '重复委托战斗'];

            const battle: AssignedBattle = { request };
            this.battles.set(key, battle);

            // 玩家快照来自 Game，战斗配置由 FightServer 按 fightId 从本地资源读取。
            const started = this.fights.startBattle(
                {
                    id: key,
                    notify: event => this.notify(key, event),
                },
                request.fightId,
                request,
            );

            if (started[0] !== OK) this.battles.delete(key);
            else battle.started = started[1] as BattleStarted;

            return started;
        });

        // Gate 已校验玩家归属；本层按 Game 和会话号找战斗，具体行动由 FightServer 校验。
        this.gate.onCallback(
            FightGateMsg.Command,
            (gameId: number, sessionId: number, message: number, args: unknown[]) => {
                const key = fightSessionKey(gameId, sessionId);
                if (!this.battles.has(key)) return [FAILED, '战斗不存在'];

                if (message === FightMsgEnum.Input) {
                    return this.fights.submit(key, args?.[0]);
                }

                if (message === FightMsgEnum.Stop) {
                    // 这里只确认停止请求；结束事件会另走结果 RPC，交给 Game 解除会话。
                    this.fights.stopBattle(key, '已退出本场战斗');
                    return [OK];
                }

                return [FAILED, '不支持的战斗消息'];
            },

        );

        // 描写确认只释放本场对应的渲染等待，不提交玩家行动。
        this.gate.onMessage(FightGateMsg.Rendered, (gameId: number, sessionId: number, request: unknown) => {
            this.fights.rendered(fightSessionKey(gameId, sessionId), request);
        });

        // 玩家断线不停止战斗，通知管理器释放描写等待并继续离线行动。
        this.gate.onMessage(FightGateMsg.Disconnected, (gameId: number, sessionId: number) => {
            this.fights.setOffline(fightSessionKey(gameId, sessionId));
        });

        this.gate.onMessage(FightGateMsg.Reconnected, (gameId: number, sessionId: number, clientId: number) => {
            const key = fightSessionKey(gameId, sessionId);
            const battle = this.battles.get(key);
            if (!battle) return;

            battle.request.clientId = clientId;
            this.fights.setOnline(key);
        });
    }

    /** 连接 Gate 后注册业务编号和规则；只有 Gate 确认注册，才算启动成功。 */
    async start(url: string): Promise<boolean> {
        const [connected] = await this.gate.connectServer(url, () => this.clearBattles());
        if (!connected) return false;

        const registered = await this.gate.asendCallback(
            FightGateMsg.Register,
            this.id,
            this.fights.globalId,
        );
        return registered[0] === OK;
    }

    /** 将战斗层事件分为普通通知和需要确认、重试的最终结果。 */
    private notify(key: string, event: BattleNotification): void {
        const battle = this.battles.get(key);
        if (this.closed || !battle) return;

        if (event.type === 'finished') {
            battle.result = event.result;
            void this.sendResult(key);
        } else {
            this.gate.sendMsg(
                FightGateMsg.Notification,
                battle.request.gameId,
                battle.request.sessionId,
                event,
            );
        }
    }

    /** 经 Gate 把结果交回 Game；失败时保留结果并重试，按 Game 和 sessionId 去重。 */
    private async sendResult(key: string): Promise<void> {
        const battle = this.battles.get(key);
        if (!battle?.result || battle.sending || this.closed) return;

        battle.sending = true;
        try {
            const message =
                battle.result.runaway || battle.result.cancelled
                    ? FightGateMsg.Runaway
                    : FightGateMsg.Finished;
            const result = await this.gate.asendMod(
                NetEventEnum.eventCallback,
                [message, battle.request.gameId, battle.request.sessionId, battle.result],
                5000,
            );
            if (result[0] === OK) {
                // Gate 等 Game 确认后才返回 OK，此时可以释放本场委托和结果。
                this.battles.delete(key);
                return;
            }
        } finally {
            battle.sending = false;

            // RPC 失败或超时后每秒重试；若期间断线或关闭，记录已被清理，不再安排重试。
            if (this.battles.get(key) === battle && !this.closed) {
                battle.timer = setTimeout(() => {
                    void this.sendResult(key);
                }, 1000);
                battle.timer.unref();
            }
        }
    }

    /** Gate 连接断开或 Worker 关闭时，取消重试并结束本地所有战斗。 */
    private clearBattles(): void {
        for (const battle of this.battles.values()) {
            clearTimeout(battle.timer);
        }

        // 先移除委托，再关闭战斗；关闭产生的结束事件会被 notify 忽略。
        this.battles.clear();
        this.fights.close();
    }

    /** 主动关闭：先禁止后续发送，再清理战斗，最后销毁 Gate 连接。 */
    close(): void {
        this.closed = true;
        this.clearBattles();
        this.gate.destroy('FightWorker关闭');
    }
}

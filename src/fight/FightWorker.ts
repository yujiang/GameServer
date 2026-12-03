import { FightMsgEnum } from '../MsgGame';
import { IOClient, NetEventEnum } from '@mosnpm/litesocket';
import type { LiteLogger } from '@mosnpm/litesocket';
import { FightServer } from './server';
import type { ServerOptions } from './server';
import type { BattleNotification } from './peer';
import { FightGateMsg } from './shared/gate';
import type { FightDelegation } from './shared/gate';
import { FAILED, OK } from './shared/protocol';
import type { BattleFinished, BattleStarted } from './shared/protocol';

interface AssignedBattle {
    request: FightDelegation;
    started?: BattleStarted;
    result?: BattleFinished;
    timer?: ReturnType<typeof setTimeout>;
    sending?: boolean;
}

/** 一个 FightWorker 主动连接 Gate；同一连接可承载多场独立战斗。 */
export class FightWorker {
    readonly gate: IOClient;
    readonly fights: FightServer;
    readonly battles = new Map<string, AssignedBattle>();
    private closed = false;
    constructor(readonly id: number, logger: LiteLogger, options: ServerOptions = {}) {
        this.gate = new IOClient(`FightWorker${id}`, logger, { checktimeout: true, checkIntervalMs: 50 });
        this.fights = new FightServer(options);
        this.gate.onCallback(FightGateMsg.Create, (request: FightDelegation) => {
            if (!request || request.globalId !== this.fights.globalId) return [FAILED, 'Fight规则不匹配'];
            if (this.battles.has(request.battleId)) return [FAILED, '重复委托战斗'];
            const battle: AssignedBattle = { request };
            this.battles.set(request.battleId, battle);
            const started = this.fights.startBattle({
                id: request.battleId,
                notify: event => this.notify(request.battleId, event),
            }, request.fightId, request);
            if (started[0] !== OK) this.battles.delete(request.battleId);
            else battle.started = started[1] as BattleStarted;
            return started;
        });
        this.gate.onCallback(FightGateMsg.Command, (battleId: string, message: number, args: unknown[]) => {
            if (!this.battles.has(battleId)) return [FAILED, '战斗不存在'];
            if (message === FightMsgEnum.Input) return this.fights.submit(battleId, args?.[0]);
            if (message === FightMsgEnum.Stop) {
                this.fights.stopBattle(battleId, '已退出本场战斗');
                return [OK];
            }
            return [FAILED, '不支持的战斗消息'];
        });
        this.gate.onMessage(FightGateMsg.Rendered, (battleId: string, request: unknown) => {
            this.fights.rendered(battleId, request);
        });
        this.gate.onMessage(FightGateMsg.Disconnected, (battleId: string) => this.fights.setOffline(battleId));
    }

    async start(url: string): Promise<boolean> {
        const [connected] = await this.gate.connectServer(url, () => this.clearBattles());
        if (!connected) return false;
        const registered = await this.gate.asendCallback(FightGateMsg.Register, this.id, this.fights.globalId);
        return registered[0] === OK;
    }

    private notify(battleId: string, event: BattleNotification): void {
        const battle = this.battles.get(battleId);
        if (this.closed || !battle) return;
        if (event.type === 'finished') {
            battle.result = event.result;
            void this.sendResult(battleId);
        } else this.gate.sendMsg(FightGateMsg.Notification, battleId, event);
    }

    // Game 确认结算后才删除结果；重复发送由 Gate/Game 按 battleId 去重。
    private async sendResult(battleId: string): Promise<void> {
        const battle = this.battles.get(battleId);
        if (!battle?.result || battle.sending || this.closed) return;
        battle.sending = true;
        try {
            const message = battle.result.runaway || battle.result.cancelled ? FightGateMsg.Runaway : FightGateMsg.Finished;
            const result = await this.gate.asendMod(NetEventEnum.eventCallback, [message, battleId, battle.result], 5000);
            if (result[0] === OK) { this.battles.delete(battleId); return; }
        } finally {
            battle.sending = false;
            if (this.battles.get(battleId) === battle && !this.closed) {
                battle.timer = setTimeout(() => { void this.sendResult(battleId); }, 1000);
                battle.timer.unref();
            }
        }
    }

    private clearBattles(): void {
        for (const battle of this.battles.values()) clearTimeout(battle.timer);
        this.battles.clear();
        this.fights.close();
    }
    close(): void {
        this.closed = true;
        this.clearBattles();
        this.gate.destroy('FightWorker关闭');
    }
}

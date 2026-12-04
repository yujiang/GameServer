import { msgData } from '@mosnpm/litesocket';
import { GlobalContext } from '../GlobalContext';

import type { FightSettlement } from '../../fight/shared/gate';
import { SoldierObj } from './SoldierObj';
import { SummonObj } from './SummonObj';
import { AttrObj } from './AttrObj';
import { UserFightData } from './playerStruct';
import { FAILED, OK, type BattleFinished, type FightHpMp } from '../../fight/shared/protocol';
import { PlayerAttr } from './PlayerAttr';
import EventEmitter from 'node:events';

/** 持久化数据只包含养成和结算状态，不包含连接、context 或当前战斗会话。 */
export interface PlayerSaveData {
    fightWins: number;
    fightLosses: number;
    attr?: ReturnType<AttrObj['saveData']>;
    solider?: ReturnType<SoldierObj['saveData']>;
    summon?: ReturnType<SummonObj['saveData']>;
}

/** Game 持有的玩家对象；Fight 只接收其战斗快照，结算后按自有数据 ID 回写。 */
export class Player {
    /** 创建中与战斗中的数字会话 ID，未战斗时为空，创建失败或结算后清理。 */
    fightsession?: number;

    canExit(){
        return !this.fightsession;
    }

    canFight() {
        if (this.exiting) return '玩家正在退出';

        if (this.fightsession) return  '已有战斗进行中';

        if (!this.attr || !this.summon || !this.solider) {
            return '无法战斗，请 init_fight id 初始化';
        }
        return 'ok';
    }

    async startBattleAsync(fightId: number): Promise<FightSettlement | undefined> {
        const sessionId = this.context.fights.genSessionId();
        let finish: (result: FightSettlement) => void;
        const finished = new Promise<FightSettlement>(resolve => {
            finish = resolve;
        });
        const onOver = (result: FightSettlement) => {
            if (result.sessionId === sessionId) finish(result);
        };

        // RPC 回包前也可能结束；先监听，并仅接收本次会话的结果。
        this.on('over', onOver);
        try {
            const rt = await this.context.fights.startBattleId(this, fightId, sessionId);
            if (rt[0] !== OK) return undefined;

            return await finished;
        } finally {
            // 创建失败、抛错和正常结束都移除监听，避免影响后续战斗。
            this.emitter.off('over', onOver);
        }
    }

    fightWins = 0;

    fightLosses = 0;

    /** 保存退出期间阻止重新初始化或开战，避免保存旧状态后又发生修改。 */
    exiting = false;

    /** 连接断开后仍可留在战斗中，结算完成后由 Players 保存退出。 */
    disconnected = false;

    // level = 0;
    clientid = 0;

    playerid = 0;

    emitter: EventEmitter = new EventEmitter();

    emit(event: string, ...args: any[]) {
        this.emitter.emit(event, ...args);
    }

    on(event: string, listener: (...args: any[]) => void) {
        this.emitter.on(event, listener);
    }

    once(event: string, listener: (...args: any[]) => void) {
        this.emitter.once(event, listener);
    }

    context: GlobalContext;

    constructor(context: GlobalContext, clientid: number, playerid: number) {
        this.context = context;
        this.clientid = clientid;
        this.playerid = playerid;
    }

    sendClient(...msg: msgData) {
        this.context.gate.sendClient(this.clientid, msg);
    }

    exit() {
        this.context = undefined;
    }

    /** 构建独立的玩家及出战部位快照，不携带本对象的业务引用。 */
    buildFightUnit(): UserFightData {
        return {
            attr: this.attr.getFightData(),

            fightSummon: this.summon.fightSummon,
            summons: this.summon.getFightSummons(),

            fightSoldiers: [...this.solider.fightSoldiers],
            soliders: this.solider.getFightSoldiers(),
            zhenPos: this.solider.zhenPos ? [...this.solider.zhenPos] : undefined,
            zhen: this.solider.zhen,
        };
    }

    /** 先构建全部部位，全部成功后再替换，防止表格错误破坏原有数据。 */
    initFightData(user: number) {
        const tables = this.context.fights.tables;
        const xls = tables.user[user];
        if (!xls) throw new Error('未知 user：' + user);

        const attr = new PlayerAttr(this);
        attr.initFightData(user, tables, 'user');
        attr.data.id = this.playerid;

        const solider = new SoldierObj(this);
        solider.initFightData(xls.fightSoldiers ?? [], tables);
        solider.zhen = xls.zhen;
        solider.zhenPos = xls.zhenPos ? [...xls.zhenPos] : undefined;

        const summon = new SummonObj(this);
        summon.initFightData(xls.summons ?? [], xls.fightSummon, tables);

        this.attr = attr;
        this.solider = solider;
        this.summon = summon;
    }

    /** 结算使用自有 ID 对应部位，与战斗中分配的运行 uid 无关。 */
    applyFightHpMp(hpmp: FightHpMp): void {
        this.attr.setHpMp(hpmp.user.hp, hpmp.user.mp);
        for (const value of hpmp.summons) {
            this.summon.summons.find(s => s.getId() === value.id)?.setHpMp(value.hp, value.mp);
        }
        for (const value of hpmp.soldiers) {
            this.solider.getSoliderById(value.id)?.setHpMp(value.hp, value.mp);
        }
    }

    // 业务奖惩入口；具体掉落、经验和扣除规则以后在此扩展。
    onWin(result: BattleFinished): void {
        this.fightWins++;
        this.emit("win", result);
    }

    onLost(result: BattleFinished): void {
        this.fightLosses++;
        this.emit("lost", result);
    }

    onFightOver(result: FightSettlement){
        const outcome = result.result;
        // 逃跑与正常结束都回写各部位 HP/MP；取消、异常只解除会话。
        // 只有正常结束才根据 win 执行奖惩，逃跑不算失败惩罚。
        
        const fightover = !outcome.cancelled && !outcome.error && !outcome.runaway;
        if (!outcome.cancelled && !outcome.error) {
            if (outcome.hpmp) {
                this.applyFightHpMp(outcome.hpmp);
            }
        }    
        if (fightover) {
            if (outcome.win){
                this.onWin(outcome);
            }
            else {
                this.onLost(outcome);
            }
        }
        this.emit("over", result);
    }


    attr: AttrObj;

    solider: SoldierObj;

    summon: SummonObj;

    save(): Promise<void> {
        return this.context.db.savePlayer(this.playerid, this.saveData());
    }

    /** 保存前固定快照；未初始化的部位允许为空，新玩家也能正常存档。 */
    saveData(): PlayerSaveData {
        return structuredClone({
            fightWins: this.fightWins,
            fightLosses: this.fightLosses,
            attr: this.attr?.saveData(),
            solider: this.solider?.saveData(),
            summon: this.summon?.saveData(),
        });
    }

    /** 没有存档返回 false，文件读取或解析错误继续向上交给进入流程处理。 */
    async load() {
        const data = await this.context.db.loadPlayer(this.playerid);
        if (!data) return false;

        this.loadData(data);
        return true;
    }

    /** JSON 不保留类方法，需要重建部位对象及其 player 引用后恢复字段。 */
    loadData(data: PlayerSaveData) {
        this.fightWins = data.fightWins ?? 0;
        this.fightLosses = data.fightLosses ?? 0;
        if (data.attr) {
            this.attr = new PlayerAttr(this);
            this.attr.loadData(data.attr);
        }
        if (data.solider) {
            this.solider = new SoldierObj(this);
            this.solider.loadData(data.solider);
        }
        if (data.summon) {
            this.summon = new SummonObj(this);
            this.summon.loadData(data.summon);
        }
    }


}

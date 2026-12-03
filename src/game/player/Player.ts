import { msgData } from "@mosnpm/litesocket";
import { GlobalContext } from "../GlobalContext";

import type { FightSettlement } from '../../fight/shared/gate';
import { SoldierObj } from "./SoldierObj";
import { SummonObj } from "./SummonObj";
import { AttrObj } from "./AttrObj";
import { UserFightData } from "./playerStruct";
import type { FightSession } from '../FightSession';
import type { FightHpMp } from '../../fight/shared/protocol';
import { PlayerAttr } from "./PlayerAttr";
import { loadPlayer, savePlayer } from "../db";

export interface PlayerSaveData {
    fightWins: number;
    fightLosses: number;
    attr?: ReturnType<AttrObj['saveData']>;
    solider?: ReturnType<SoldierObj['saveData']>;
    summon?: ReturnType<SummonObj['saveData']>;
}

export class Player {
    lastBattle?: FightSettlement;
    fightsession?: FightSession;
    fightWins = 0;
    fightLosses = 0;
    exiting = false;
    disconnected = false;
    // level = 0;
    clientid = 0;
    playerid = 0;

    context: GlobalContext;
    
    constructor(context: GlobalContext, clientid: number, playerid: number) {
        this.context = context;
        this.clientid = clientid;
        this.playerid = playerid;
    }

    sendClient(...msg: msgData){
        this.context.gate.sendClient(this.clientid, msg);
    }

    exit() {
        this.context = undefined;
    }

    // 构建战斗单位数据
    buildFightUnit() : UserFightData{
        return {
            attr: this.attr.getFightData(),

            fightSummon: this.summon.fightSummon,
            summons: this.summon.getFightSummons(),

            fightSoldiers: [...this.solider.fightSoldiers],
            soliders: this.solider.getFightSoldiers(),
            zhenPos: this.solider.zhenPos ? [...this.solider.zhenPos] : undefined,
            zhen: this.solider.zhen
        }
    }

    initFightData(user: number){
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

    applyFightHpMp(hpmp: FightHpMp): void {
        this.attr.setHpMp(hpmp.user.hp, hpmp.user.mp);
        for (const value of hpmp.summons) this.summon.summons.find(s => s.getId() === value.id)?.setHpMp(value.hp, value.mp);
        for (const value of hpmp.soldiers) this.solider.getSoliderById(value.id)?.setHpMp(value.hp, value.mp);
    }

    // 业务奖惩入口；具体掉落、经验和扣除规则以后在此扩展。
    reward(): void { this.fightWins++; }
    punish(): void { this.fightLosses++; }

    attr: AttrObj;
    solider: SoldierObj;
    summon: SummonObj; 

    save(): Promise<void> {
        return savePlayer(this.context.gameid, this.playerid, this.saveData(), this.context.dbDirectory);
    }

    saveData(): PlayerSaveData {
        return structuredClone({
            fightWins: this.fightWins,
            fightLosses: this.fightLosses,
            attr: this.attr?.saveData(),
            solider: this.solider?.saveData(),
            summon: this.summon?.saveData()
        });
    }

    async load(){
        const data = await loadPlayer(this.context.gameid, this.playerid, this.context.dbDirectory);
        if (!data) return false;
        this.loadData(data);
        return true;
    }

    loadData(data: PlayerSaveData){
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

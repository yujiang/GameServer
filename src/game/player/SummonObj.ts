import type { AllDatas } from '@mosnpm/tb';
import { AttrObj } from './AttrObj';
import type { GameFightData } from './playerStruct';
import { Player } from './Player';

export class Summon extends AttrObj {
    initSummonData(id: number, tables: AllDatas): void { this.initFightData(id, tables, 'summon'); }
}

export class SummonObj {
    player: Player;
    constructor(p:Player) {
        this.player = p;
    }

    genId = 1;
    
    fightSummon?: number;
    summons: Summon[] = [];
    getFightSummons(): GameFightData[] { return this.summons.map(s => s.getFightData()); }
    initFightData(ids: readonly number[], fightSummon: number | undefined, tables: AllDatas): void {
        this.genId = 1;
        let fid;
        this.summons = ids.map(id => {
            const summon = new Summon();
            if (id === fightSummon) fid = this.genId;
            summon.initSummonData(id, tables);
            summon.data.id = this.genId++;
            return summon;
        });
        this.fightSummon = fid;
    }

    saveData(){
        return {
            genId: this.genId,
            fightSummon: this.fightSummon,
            summons: this.summons.map(s => s.saveData()),
        }
    }

    loadData(data: ReturnType<SummonObj['saveData']>){
        this.genId = data.genId;
        this.fightSummon = data.fightSummon;
        this.summons = data.summons.map(s => {
            const summon = new Summon();
            summon.loadData(s);
            return summon;
        });
    }
}

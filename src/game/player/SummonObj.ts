import type { AllDatas } from '@mosnpm/tb';
import { AttrObj } from './AttrObj';
import type { GameFightData } from './playerStruct';
import { Player } from './Player';

export class Summon extends AttrObj {
    initSummonData(id: number, tables: AllDatas): void {
        this.initFightData(id, tables, 'summon');
    }
}

/** 管理自有宠物及初始出战宠物；库存 ID 独立于 XLS 模板 ID 和战斗 uid。 */
export class SummonObj {
    player: Player;

    constructor(p: Player) {
        this.player = p;
    }

    /** 下一只自有宠物的 ID，与宠物数据一起保存、恢复。 */
    genId = 1;

    fightSummon?: number;

    summons: Summon[] = [];

    getFightSummons(): GameFightData[] {
        return this.summons.map(s => s.getFightData());
    }

    /** 配置中的出战模板 ID 在初始化时转换为对应的自有宠物 ID。 */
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

    saveData() {
        return {
            genId: this.genId,
            fightSummon: this.fightSummon,
            summons: this.summons.map(s => s.saveData()),
        };
    }

    /** 保留存档中的自有 ID，不能重新分配，否则出战引用和结算映射会失效。 */
    loadData(data: ReturnType<SummonObj['saveData']>) {
        this.genId = data.genId;
        this.fightSummon = data.fightSummon;
        this.summons = data.summons.map(s => {
            const summon = new Summon();
            summon.loadData(s);
            return summon;
        });
    }
}

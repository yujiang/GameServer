import type { AllDatas } from '@mosnpm/tb';
import { AttrObj } from './AttrObj';
import type { GameFightData } from './playerStruct';
import { Player } from '../..';

export class Solider extends AttrObj {
    initSoldierData(id: number, tables: AllDatas): void {
        this.initFightData(id, tables, 'soldier');
    }
}

/** 战士库存、出战顺序和阵法；出战列表保存自有 ID，允许同模板生成多个实例。 */
export class SoldierObj {
    player: Player;

    constructor(p: Player) {
        this.player = p;
    }

    genId = 1;

    soldiers: Solider[] = [];

    fightSoldiers: number[] = [];

    zhenPos?: number[];

    zhen?: number;

    getSoliderById(id: number): Solider | undefined {
        return this.soldiers.find(s => s.getId() === id);
    }

    getSolidersByIds(ids: number[]): Solider[] {
        return ids.map(id => this.getSoliderById(id)).filter(s => s !== undefined);
    }

    /** 保持出战列表顺序，保证战士快照与阵法槽位顺序对应。 */
    getFightSoldiers(): GameFightData[] {
        return this.getSolidersByIds(this.fightSoldiers).map(s => s.getFightData());
    }

    initFightData(ids: readonly number[], tables: AllDatas): void {
        this.soldiers = [];
        this.genId = 1;
        for (const id of ids) {
            const soldier = new Solider();
            soldier.initSoldierData(id, tables);
            // 同模板的多个战士使用独立自有 ID。
            soldier.data.id = this.genId++;
            this.soldiers.push(soldier);
        }
        this.fightSoldiers = this.soldiers.map(s => s.getId());
    }

    saveData() {
        return {
            genId: this.genId,
            soldiers: this.soldiers.map(s => s.saveData()),
            fightSoldiers: this.fightSoldiers,
            zhenPos: this.zhenPos,
            zhen: this.zhen,
        };
    }

    /** 重建属性对象，恢复原自有 ID、分配计数器和出战配置。 */
    loadData(data: ReturnType<SoldierObj['saveData']>) {
        this.genId = data.genId;
        this.soldiers = data.soldiers.map(s => {
            const soldier = new Solider();
            soldier.loadData(s);
            return soldier;
        });

        this.fightSoldiers = data.fightSoldiers;
        this.zhenPos = data.zhenPos;
        this.zhen = data.zhen;
    }
}

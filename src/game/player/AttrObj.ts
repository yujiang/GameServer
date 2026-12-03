import { resolveXlsAttr } from '@mosnpm/tb';
import type { AllDatas, XlsUnitType } from '@mosnpm/tb';
import type { GameFightData } from './playerStruct';

export class AttrObj {       
    data: GameFightData;
    getId(): number { return this.data.id; }
    getFightData(): GameFightData { return structuredClone(this.data); }
    initFightData(id: number, tables: AllDatas, type: XlsUnitType): void {
        const xls = tables[type][id];
        if (!xls) throw new Error('未知 ' + type + '：' + id);
        this.data = structuredClone({ ...xls,
            attr: resolveXlsAttr(tables, type, xls, () => 0),
            ai: xls.aiId === undefined ? undefined : tables.ai[xls.aiId],
        });
    }
    setHpMp(hp: number, mp: number): void {
        this.data.attr.point.hp = hp;
        this.data.attr.point.mp = mp;
    }

    saveData(){
        return this.data;
    }        
    loadData(data: GameFightData){
        this.data = data;
    }
}


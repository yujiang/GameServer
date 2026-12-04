import { resolveXlsAttr } from '@mosnpm/tb';
import type { AllDatas, XlsUnitType } from '@mosnpm/tb';
import type { GameFightData } from './playerStruct';

/** 本人、宠物和战士共用的属性部位，持有玩家自有的可修改数据。 */
export class AttrObj {
    data: GameFightData;

    getId(): number {
        return this.data.id;
    }

    /** 调用者可修改返回的战斗快照，不会影响此部位的养成数据。 */
    getFightData(): GameFightData {
        return structuredClone(this.data);
    }

    /** 从只读模板展开属性后复制到部位，后续 HP/MP 修改不会污染共享资源。 */
    initFightData(id: number, tables: AllDatas, type: XlsUnitType): void {
        const xls = tables[type][id];
        if (!xls) throw new Error('未知 ' + type + '：' + id);

        this.data = structuredClone({
            ...xls,
            attr: resolveXlsAttr(tables, type, xls, () => 0),
            ai: xls.aiId === undefined ? undefined : tables.ai[xls.aiId],
        });
    }

    setHpMp(hp: number, mp: number): void {
        this.data.attr.point.hp = hp;
        this.data.attr.point.mp = mp;
    }

    saveData() {
        return this.data;
    }

    loadData(data: GameFightData) {
        this.data = data;
    }
}

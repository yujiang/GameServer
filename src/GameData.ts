import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { initAllDatas, setFightGlobalData } from '@mosnpm/tb';
import type { AllDatas } from '@mosnpm/tb';

const defaultData = resolve(__dirname, '../resource/assets/json');

function freezeTables<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        for (const item of Object.values(value)) {
            freezeTables(item);
        }
        Object.freeze(value);
    }
    return value;
}

/** 每个进程按真实资源目录加载一次；基础表只读，运行状态不放在这里。 */
export class GameData {
    private static readonly instances = new Map<string, GameData>();

    readonly tables: AllDatas;

    private constructor(readonly directory: string) {
        // 注册、格式化和校验在冻结前完成，之后所有宿主共享这份基础表。
        this.tables = freezeTables(initAllDatas(directory));
    }

    static init(dataDir = defaultData): GameData {
        const directory = realpathSync(resolve(dataDir));
        const key = process.platform === 'win32' ? directory.toLowerCase() : directory;
        let data = this.instances.get(key);
        if (!data) {
            data = new GameData(directory);
            this.instances.set(key, data);
        }
        return data;
    }

    useGlobal(globalId: number): AllDatas['fight_global'][number] {
        const global = this.tables.fight_global[globalId];
        if (!global) throw new Error(`未知 fight_global：${globalId}`);

        setFightGlobalData(global);
        return global;
    }
}

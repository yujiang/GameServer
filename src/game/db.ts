import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PlayerSaveData } from './player/Player';

/** 单个 Game 的存储接口；数据库实现只需替换读写方法，业务层不关心存储介质。 */
export abstract class DB {
    abstract load<T = unknown>(key: string): Promise<T | undefined>;
    abstract save(key: string, value: unknown): Promise<void>;

    loadPlayer(id: number): Promise<PlayerSaveData | undefined> {
        return this.load<PlayerSaveData>('player_' + id);
    }

    savePlayer(id: number, value: PlayerSaveData): Promise<void> {
        return this.save('player_' + id, value);
    }
}

/** 当前使用 JSON 文件；每个实例固定 Game 和目录，上线可注入数据库实现。 */
export class FileDB extends DB {
    readonly directory: string;

    constructor(readonly gameid: number, directory = process.env.GAME_DB_DIR ?? './db') {
        super();
        if (!Number.isSafeInteger(gameid) || gameid <= 0) throw new Error('非法数据库键');

        this.directory = resolve(directory);
    }

    private file(key: string): string {
        if (!/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('非法数据库键');

        return resolve(this.directory, String(this.gameid), key + '.json');
    }

    /** 只有文件不存在才视为无记录，权限和 JSON 解析错误必须由调用者处理。 */
    async load<T = unknown>(key: string): Promise<T | undefined> {
        try {
            return JSON.parse(await readFile(this.file(key), 'utf8')) as T;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;

            throw error;
        }
    }

    /** 同目录写临时文件再替换，避免写入中断破坏原存档。 */
    async save(key: string, value: unknown): Promise<void> {
        const file = this.file(key);
        // 首次 await 前序列化，固定本次保存内容。
        const json = JSON.stringify(value, null, 2);
        if (json === undefined) throw new Error('存档数据不能为空');

        const temporary = file + '.' + randomUUID() + '.tmp';
        await mkdir(dirname(file), { recursive: true });
        try {
            await writeFile(temporary, json, { encoding: 'utf8', flag: 'wx' });
            await rename(temporary, file);
        } finally {
            // 成功后临时文件已不存在；失败时只清理本次残留。
            await unlink(temporary).catch(error => {
                if (error.code !== 'ENOENT') throw error;
            });
        }
    }
}

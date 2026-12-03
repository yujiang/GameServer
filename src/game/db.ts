import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { PlayerSaveData } from './player/Player';

// 先使用文件存储；GAME_DB_DIR 可覆盖默认的 ./db。
function dbFile(gameid: number, key: string, directory = process.env.GAME_DB_DIR ?? './db'): string {
    if (!Number.isSafeInteger(gameid) || gameid <= 0 || !/^[a-zA-Z0-9_-]+$/.test(key)) throw new Error('非法数据库键');
    return resolve(directory, String(gameid), key + '.json');
}

export async function loadDb<T = unknown>(gameid: number, key: string, directory?: string): Promise<T | undefined> {
    try { return JSON.parse(await readFile(dbFile(gameid, key, directory), 'utf8')) as T; }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
}

// 为何saveDB时先写临时文件再rename呢
// 为了避免保存中途出错，把原存档损坏。
export async function saveDb(gameid: number, key: string, value: unknown, directory?: string): Promise<void> {
    const file = dbFile(gameid, key, directory);
    const json = JSON.stringify(value, null, 2);
    if (json === undefined) throw new Error('存档数据不能为空');
    const temporary = file + '.' + randomUUID() + '.tmp';
    await mkdir(dirname(file), { recursive: true });
    try {
        await writeFile(temporary, json, { encoding: 'utf8', flag: 'wx' });
        await rename(temporary, file);
    } finally {
        await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
}

export function loadPlayer(gameid: number, id: number, directory?: string): Promise<PlayerSaveData | undefined> {
    return loadDb<PlayerSaveData>(gameid, `player_${id}`, directory);
}

export function savePlayer(gameid: number, id: number, value: PlayerSaveData, directory?: string): Promise<void> {
    return saveDb(gameid, `player_${id}`, value, directory);
}

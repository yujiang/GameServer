import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { FightRecord } from '@mosnpm/tb';
import { GameData } from '../GameData';
import type { AllDatas } from '@mosnpm/tb';
import type { FirstErrorRt } from '@mosnpm/litesocket';
import { MsgGameGateEnum } from '../MsgGame';
import { loadGlobalId } from '../fight/config';
import { FAILED, OK, errorText, integer, isRecord } from '../fight/shared/protocol';
import type { BattleCatalog, StartOptions } from '../fight/shared/protocol';
import type { FightDelegation, FightSettlement } from '../fight/shared/gate';
import type { GlobalContext } from './GlobalContext';

export interface GameFightOptions { dataDir?: string; globalId?: number; recordDir?: string }

/** Game 保留玩家归属，生成战斗快照并接收最终结算。 */
export class GameFights {
    readonly tables: AllDatas;
    readonly active = new Map<number, string>();
    readonly results = new Map<string, FightSettlement>();
    constructor(readonly context: GlobalContext, readonly options: GameFightOptions = {}) {
        // 创建 Game 时取得进程内共享表，不把初始化推迟到玩家登录或首次开战。
        this.tables = GameData.init(options.dataDir).tables;
    }
    get globalId(): number { return this.options.globalId ?? loadGlobalId(); }
    catalog(): BattleCatalog {
        const global = this.tables.fight_global[this.globalId];
        if (!global) throw new Error('未知 fight_global：' + this.globalId);
        const rows = (table: AllDatas['fight'] | AllDatas['side']) => Object.values(table).map(row => ({
            id: row.id, name: row.name, type: 'type' in row ? row.type : undefined,
            aSide: 'aSide' in row ? row.aSide : undefined, dSide: 'dSide' in row ? row.dSide : undefined,
        }));
        return { globalId: this.globalId, mode: global.loopType ?? 'pc', fights: rows(this.tables.fight), sides: rows(this.tables.side) };
    }

    async startBattle(clientId: number, input: unknown): Promise<FirstErrorRt> {
        const player = this.context.players.findClient(clientId);
        if (!player) return [FAILED, '玩家未进入Game'];
        if (this.active.has(clientId)) return [FAILED, '已有战斗进行中'];
        let battleId: string;
        try {
            if (!isRecord(input)) throw new Error('战斗参数格式错误');
            const fightId = integer(input.fightId ?? 361, 'fightId');
            const fightXls = this.tables.fight[fightId];
            if (!fightXls) throw new Error('未知 fight：' + fightId);
            const aside = integer(input.aside ?? fightXls.aSide, 'aside');
            const dside = integer(input.dside ?? fightXls.dSide, 'dside');
            const side = this.tables.side[aside];
            if (!side || !this.tables.side[dside]) throw new Error('未知 side');
            if (input.waitRender !== undefined && typeof input.waitRender !== 'boolean') throw new Error('waitRender必须是布尔值');
            const options: StartOptions = { fightId, aside, dside, seed: integer(input.seed ?? 0, 'seed', true), waitRender: input.waitRender === true };
            battleId = randomUUID();
            this.active.set(clientId, battleId);
            const request: FightDelegation = structuredClone({
                battleId, gameId: this.context.gameid, clientId, globalId: this.globalId,
                player: { playerId: player.playerid, side, users: player.fightUsers },
                fightXls, tables: this.tables, options,
            });
            const result = await this.context.gate.asendCallback(MsgGameGateEnum.game2gate_fight_start, request);
            if (result[0] !== OK) this.active.delete(clientId);
            return result;
        } catch (error) {
            if (battleId) this.active.delete(clientId);
            return [FAILED, errorText(error)];
        }
    }

    settle(result: FightSettlement): FirstErrorRt {
        if (!result || result.gameId !== this.context.gameid) return [FAILED, '结算目标Game不匹配'];
        // 同一 battleId 只结算一次；网络重试仅确认，不重复更新玩家。
        if (this.results.has(result.battleId)) return [OK];
        if (this.active.get(result.clientId) !== result.battleId) return [FAILED, '结算战斗不匹配'];
        this.results.set(result.battleId, structuredClone(result));
        this.active.delete(result.clientId);
        const player = this.context.players.findPlayer(result.playerId);
        if (player) player.lastBattle = structuredClone(result);
        return [OK];
    }

    records(top: boolean, fightId: number, index?: number): FirstErrorRt {
        try {
            const directory = resolve(this.options.recordDir ?? './record', top ? 'top' : '.');
            return [OK, index === undefined ? FightRecord.list(fightId, directory) : FightRecord.load(fightId, index, directory)];
        } catch (error) { return [FAILED, errorText(error)]; }
    }
}

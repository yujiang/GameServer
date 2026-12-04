import { resolve } from 'node:path';
import { FightRecord } from '@mosnpm/tb';
import { GameData } from '../GameData';
import type { AllDatas } from '@mosnpm/tb';
import type { FirstErrorRt } from '@mosnpm/litesocket';
import { MsgGameGateEnum } from '../MsgGame';
import { loadGlobalId } from '../fight/config';
import { FAILED, OK, errorText, integer, isRecord } from '../fight/shared/protocol';
import type { BattleCatalog } from '../fight/shared/protocol';
import type { FightDelegation, FightSettlement } from '../fight/shared/gate';
import type { GlobalContext } from './GlobalContext';
import { Player } from './player/Player';

export interface GameFightOptions {
    dataDir?: string;
    globalId?: number;
    recordDir?: string;
    FightServerNum?: number;
}

/**
 * Game 侧战斗管理：校验开战条件、委托 FightServer、接收结算并更新玩家。
 * 战斗循环和行动输入由 FightServer 处理，玩家对象始终留在原 Game。
 *
 * 会话生命周期：
 * 1. 空闲：player.fightsession 为空。
 * 2. 创建中：RPC 前挂上会话，等待期间也禁止重复开战和退出。
 * 3. 创建成功：保留同一会话，等待 Fight 返回结果。
 * 4. 创建失败或结算完成：清理玩家会话；玩家已断线时，再触发存档退出。
 */
export class GameFights {
// 进程内递增的战斗会话编号；协议只传 sessionId，跨 Game 的路由由 gameId 区分。
    g_sessionid = 1;
    genSessionId() {
        return this.g_sessionid++;
    }    

    /** 进程共享的只读基础表，用于校验和查询；Game、Fight 各自加载同一份资源，不传表。 */
    readonly tables: AllDatas;

    /** 配置的 FightServer 数量，编号固定为 1..FightServerNum，由 Gate 检查连接是否可用。 */
    readonly FightServerNum: number;

    /** 已接受的 sessionId；即使玩家已退出或进入下一场，结算重试仍直接确认。 */
    private readonly completedSessions = new Set<number>();

    /** 本 Game 的轮询游标，只在选择战斗服时递增，不按负载评分。 */
    private nextFightServer = 0;

    constructor(
        readonly context: GlobalContext,
        readonly options: GameFightOptions = {},
    ) {
        this.FightServerNum = options.FightServerNum ?? 0;
        if (!Number.isSafeInteger(this.FightServerNum) || this.FightServerNum < 0) {
            throw new Error('FightServerNum必须是非负安全整数');
        }

        // 创建 Game 时取得进程内共享表，不把初始化推迟到玩家登录或首次开战。
        this.tables = GameData.init(options.dataDir).tables;
    }

    get globalId(): number {
        return this.options.globalId ?? loadGlobalId();
    }

    /** 给客户端大厅展示战斗和队伍目录，不创建或占用战斗会话。 */
    catalog(): BattleCatalog {
        const global = this.tables.fight_global[this.globalId];
        if (!global) throw new Error('未知 fight_global：' + this.globalId);

        const rows = (table: AllDatas['fight'] | AllDatas['side']) =>
            Object.values(table).map(row => ({
                id: row.id,
                name: row.name,
                type: 'type' in row ? row.type : undefined,
                aSide: 'aSide' in row ? row.aSide : undefined,
                dSide: 'dSide' in row ? row.dSide : undefined,
            }));
        return {
            globalId: this.globalId,
            mode: global.loopType ?? 'pc',
            fights: rows(this.tables.fight),
            sides: rows(this.tables.side),
        };
    }

    /** init_fight 的 id 是 user 表模板 ID；复制到玩家本人及宠物、战士等部位。 */
    initFightData(clientId: number, id: unknown): FirstErrorRt {
        const player = this.context.players.findClient(clientId);
        if (!player) return [FAILED, '玩家未进入Game'];

        if (player.exiting) return [FAILED, '玩家正在退出'];

        if (player.fightsession) return [FAILED, '战斗中不能初始化战斗数据'];

        try {
            player.initFightData(integer(id, 'userId'));
            return [OK];
        } catch (error) {
            return [FAILED, errorText(error)];
        }
    }

    /** start_fight：校验 -> 预占会话 -> 选择 Fight -> 发送快照 -> 确认或回滚。 */
    async startBattle(clientId: number, input: unknown): Promise<FirstErrorRt> {
        if (!this.FightServerNum) [FAILED, 'not FightServerNum'];

        const player = this.context.players.findClient(clientId);
        if (!player) return [FAILED, '玩家未进入Game'];

        const fightId = integer(isRecord(input) ? input.fightId : input, 'fightId');
        return this.startBattleId(player, fightId);
    }

    async startBattleId(
        player: Player,
        fightId: number,
        sessionId = this.genSessionId(),
    ): Promise<FirstErrorRt> {
        const str = player.canFight();
        if (str !== 'ok'){
            return [FAILED, str];
        }
        try {
            // Game 只检查战斗 ID；玩家固定为攻击方，敌方配置交给 FightServer 读表校验。
            // 兼容旧客户端的 { fightId } 请求，其他字段不进入委托协议。
            // if (!this.tables.fight[fightId]) throw new Error('未知 fight：' + fightId);

            // 玩家上的数字会话 ID 是唯一忙碌状态；第一次 await 前赋值，覆盖创建中和战斗中。
            player.fightsession = sessionId;

            // 直接按配置轮询，不额外向 Gate 查询列表；目标离线时由委托 RPC 返回失败。

            const fightServerId = (this.nextFightServer++ % this.FightServerNum) + 1;

            // 仅发送 Game 的权威玩家快照和战斗 ID；Fight 根据 ID 读取本地配置。
            const request: FightDelegation = {
                sessionId,
                fightServerId,
                gameId: this.context.gameid,
                clientId : player.clientid,
                globalId: this.globalId,
                player: { playerId: player.playerid, unit: player.buildFightUnit() },
                fightId,
            };
            const result = await this.context.gate.asendCallback(
                MsgGameGateEnum.game2gate_fight_start,
                request,
            );
            if (result[0] !== OK && player.fightsession === sessionId) {
                // 只清理本次创建失败的会话，不能影响之后发起的新战斗。
                player.fightsession = undefined;
            }

            // 不在成功回包时重新赋值：极短战斗可能已经提前结算并清理会话。
            return result;
        } catch (error) {
            if (player.fightsession === sessionId) player.fightsession = undefined;

            return [FAILED, errorText(error)];
        } finally {
            // 创建期间也可能断线：创建失败后可以存档退出；会话仍在时此方法会保留玩家。
            this.context.players.exitDisconnected(player);
        }
    }

    /** Fight 经 Gate 回传的统一结算入口；返回 OK 后 Gate/Fight 才能清理本场路由和结果。 */
    settle(result: FightSettlement): FirstErrorRt {
        if (!result || result.gameId !== this.context.gameid) return [FAILED, '结算目标Game不匹配'];

        // 同一 sessionId 只结算一次；网络重试仅确认，不重复更新玩家。
        if (this.completedSessions.has(result.sessionId)) return [OK];

        // 玩家管理器已按 playerId 索引；直接读取玩家当前会话，无需再维护战斗索引。
        const player = this.context.players.findPlayer(result.playerId);
        const sessionId = player?.fightsession;
        // 不判断clientid, 玩家可能断线，然后从另一个clientid重连。
        if (!sessionId || sessionId !== result.sessionId){ 
            return [FAILED, '结算玩家或会话不匹配'];
        }

        const outcome = result.result;
        if (!outcome) return [FAILED, '缺少战斗结果'];

        //const fightover = !outcome.cancelled && !outcome.error && !outcome.runaway;
        //if (fightover && typeof outcome.win !== 'boolean') return [FAILED, '缺少战斗胜负结果'];

        if (player.fightsession === sessionId) player.fightsession = undefined;
        // 先登记，防止业务事件监听器同步触发同一结算的重入。
        this.completedSessions.add(sessionId);
        player.onFightOver(result);

        // 此时血蓝和胜负次数都已更新，离线玩家存档才能包含最终结算数据。
        this.context.players.exitDisconnected(player);
        return [OK];
    }

    /** 大厅录像查询：top 选择首通目录；不传 index 列出录像，传 index 读取对应录像。 */
    async records(top: boolean, fightId: number, index?: number): Promise<FirstErrorRt> {
        try {
            const directory = resolve(
                this.options.recordDir ?? './record',
                top ? 'top' : '.',
            );
            return [
                OK,
                index === undefined
                    ? await FightRecord.list(this.context.gameid, fightId, directory)
                    : await FightRecord.load(this.context.gameid, fightId, index, directory),
            ];
        } catch (error) {
            return [FAILED, errorText(error)];
        }
    }
}

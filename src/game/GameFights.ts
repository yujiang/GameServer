import { randomUUID } from 'node:crypto';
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
import { FightSession } from './FightSession';

// 进程内递增的会话编号；跨服路由和结算去重另外使用 UUID battleId。
let g_sessionid = 0;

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
 * 1. 空闲：active、sessions 和 player.fightsession 均无本场记录。
 * 2. 创建中：先写 active / sessions 占位，RPC 等待期间也禁止重复开战和退出。
 * 3. 创建成功：把同一会话挂到 player.fightsession，等待 Fight 返回结果。
 * 4. 创建失败或结算完成：清理占位；玩家已断线时，再触发存档退出。
 */
export class GameFights {
    /** 进程共享的只读基础表，用于校验和查询；Game、Fight 各自加载同一份资源，不传表。 */
    readonly tables: AllDatas;

    /** 配置的 FightServer 数量，编号固定为 1..FightServerNum，由 Gate 检查连接是否可用。 */
    readonly FightServerNum: number;

    /** clientId -> battleId，覆盖创建中和战斗中，供开战、退出和断线流程检查。 */
    readonly active = new Map<number, string>();

    /** battleId -> 已接受的结算；Fight/Gate 重试时直接确认，避免重复回写和奖惩。 */
    readonly results = new Map<string, FightSettlement>();

    /** battleId -> 会话及原玩家引用；创建确认前也能校验、接收提前到达的结算。 */
    private readonly sessions = new Map<string, FightSession>();

    /** 本 Game 的轮询游标，只在选择战斗服时递增，不按负载评分。 */
    private nextFightServer = 0;

    constructor(readonly context: GlobalContext, readonly options: GameFightOptions = {}) {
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

        const rows = (table: AllDatas['fight'] | AllDatas['side']) => Object.values(table).map(row => ({
            id: row.id, name: row.name, type: 'type' in row ? row.type : undefined,
            aSide: 'aSide' in row ? row.aSide : undefined, dSide: 'dSide' in row ? row.dSide : undefined,
        }));
        return { globalId: this.globalId, mode: global.loopType ?? 'pc', fights: rows(this.tables.fight), sides: rows(this.tables.side) };
    }

    /** init_fight 的 id 是 user 表模板 ID；复制到玩家本人及宠物、战士等部位。 */
    initFightData(clientId: number, id: unknown): FirstErrorRt {
        const player = this.context.players.findClient(clientId);
        if (!player) return [FAILED, '玩家未进入Game'];

        if (player.exiting) return [FAILED, '玩家正在退出'];

        if (this.active.has(clientId) || player.fightsession) return [FAILED, '战斗中不能初始化战斗数据'];

        try {
            player.initFightData(integer(id, 'userId'));
            return [OK];
        } catch (error) {
            return [FAILED, errorText(error)];
        }
    }

    /** start_fight：校验 -> 预占会话 -> 选择 Fight -> 发送快照 -> 确认或回滚。 */
    async startBattle(clientId: number, input: unknown): Promise<FirstErrorRt> {
        const player = this.context.players.findClient(clientId);
        if (!player) return [FAILED, '玩家未进入Game'];

        if (player.exiting) return [FAILED, '玩家正在退出'];

        if (this.active.has(clientId) || player.fightsession) return [FAILED, '已有战斗进行中'];

        if (!player.attr || !player.summon || !player.solider) {
            return [FAILED, '无法战斗，请 init_fight id 初始化'];
        }

        let battleId: string;
        let session: FightSession;

        try {
            // Game 只检查战斗 ID；玩家固定为攻击方，敌方配置交给 FightServer 读表校验。
            // 兼容旧客户端的 { fightId } 请求，其他字段不进入委托协议。
            const fightId = integer(isRecord(input) ? input.fightId : input, 'fightId');
            if (!this.tables.fight[fightId]) throw new Error('未知 fight：' + fightId);

            battleId = randomUUID();
            const sessionId = ++g_sessionid;
            session = new FightSession(sessionId, battleId, player);

            // 必须在第一次 await 前预占：等待创建确认时，其他请求仍会进入。
            // player.fightsession 等创建成功才赋值，所以这段时间由 active / sessions 判断忙碌。
            this.active.set(clientId, battleId);
            this.sessions.set(battleId, session);

            // 直接按配置轮询，不额外向 Gate 查询列表；目标离线时由委托 RPC 返回失败。
            if (!this.FightServerNum) throw new Error('未配置FightServer');

            const fightServerId = this.nextFightServer++ % this.FightServerNum + 1;

            // 仅发送 Game 的权威玩家快照和战斗 ID；Fight 根据 ID 读取本地配置。
            const request: FightDelegation = {
                battleId, sessionId, fightServerId,
                gameId: this.context.gameid,
                clientId,
                globalId: this.globalId,
                player: { playerId: player.playerid, unit: player.buildFightUnit() },
                fightId,
            };
            const result = await this.context.gate.asendCallback(MsgGameGateEnum.game2gate_fight_start, request);
            if (result[0] !== OK) {
                // Fight 未接受委托，释放预占，允许玩家修正参数或等服务器恢复后重试。
                this.active.delete(clientId);
                this.sessions.delete(battleId);
            } else if (this.sessions.get(battleId) === session) {
                // 结算可能早于创建 RPC 的回包到达；仅会话仍在时挂到 player，避免复活已结束的会话。
                player.fightsession = session;
            }

            return result;
        } catch (error) {
            if (battleId) {
                this.active.delete(clientId);
                this.sessions.delete(battleId);
            }
            return [FAILED, errorText(error)];
        } finally {
            // 创建期间也可能断线：创建失败后可以存档退出；会话仍在时此方法会保留玩家。
            this.context.players.exitDisconnected(player);
        }
    }

    /** Fight 经 Gate 回传的统一结算入口；返回 OK 后 Gate/Fight 才能清理本场路由和结果。 */
    settle(result: FightSettlement): FirstErrorRt {
        if (!result || result.gameId !== this.context.gameid) return [FAILED, '结算目标Game不匹配'];

        // 同一 battleId 只结算一次；网络重试仅确认，不重复更新玩家。
        if (this.results.has(result.battleId)) return [OK];

        // 同时核对当前战斗、会话编号和玩家归属，防止旧会话或其他玩家的结果串入。
        if (this.active.get(result.clientId) !== result.battleId) return [FAILED, '结算战斗不匹配'];

        const session = this.sessions.get(result.battleId);
        if (!session || session.sessionId !== result.sessionId || session.player.playerid !== result.playerId || session.player.clientid !== result.clientId) {
            return [FAILED, '结算玩家或会话不匹配'];
        }

        const player = session.player;
        const outcome = result.result;
        if (!outcome) return [FAILED, '缺少战斗结果'];

        // 逃跑与正常结束都回写各部位 HP/MP；取消、异常只解除会话。
        // 只有正常结束才根据 win 执行奖惩，逃跑不算失败惩罚。
        const fightover = !outcome.cancelled && !outcome.error && !outcome.runaway;
        if (fightover && typeof outcome.win !== 'boolean') return [FAILED, '缺少战斗胜负结果'];

        if (!outcome.cancelled && !outcome.error) {
            if (!outcome.hpmp) return [FAILED, '缺少战斗血蓝结果'];

            player.applyFightHpMp(outcome.hpmp);
        }

        // 登记去重并清除本场会话后，再调用业务奖惩和离线退出。
        // player 上也核对对象身份，避免清掉不属于本次结算的会话。
        this.results.set(result.battleId, structuredClone(result));
        this.active.delete(result.clientId);
        this.sessions.delete(result.battleId);
        if (player.fightsession === session) player.fightsession = undefined;
        player.lastBattle = structuredClone(result);
        if (fightover) {
            if (outcome.win) player.reward();
            else player.punish();
        }

        // 此时血蓝和胜负次数都已更新，离线玩家存档才能包含最终结算数据。
        this.context.players.exitDisconnected(player);
        return [OK];
    }

    /** 大厅录像查询：top 选择首通目录；不传 index 列出录像，传 index 读取对应录像。 */
    records(top: boolean, fightId: number, index?: number): FirstErrorRt {
        try {
            const directory = resolve(this.options.recordDir ?? './record', top ? 'top' : '.');
            return [OK, index === undefined ? FightRecord.list(fightId, directory) : FightRecord.load(fightId, index, directory)];
        } catch (error) {
            return [FAILED, errorText(error)];
        }
    }
}

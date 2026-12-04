import { FightMsgEnum } from '../../MsgGame';

// FightServer / FightMud 共用的宿主协议，战斗增量消息原样使用 tb 协议。
export const OK = 0;
export const FAILED = 1;
export function integer(value: unknown, label: string, signed = false): number {
    if (
        !/^-?\d+$/.test(String(value)) ||
        !Number.isSafeInteger(Number(value)) ||
        (!signed && Number(value) < 0)
    ) {
        throw new Error(`${label}必须是${signed ? '' : '非负'}安全整数`);
    }
    return Number(value);
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export type LoopMode = 'pc' | 'west' | 'yanyu';
export interface CatalogRow {
    id: number;
    name?: string;
    type?: string;
    aSide?: number;
    dSide?: number;
}
export interface BattleCatalog {
    globalId: number;
    mode: LoopMode;
    fights: CatalogRow[];
    sides: CatalogRow[];
}
/** 独立 Fight 网络入口使用的启动参数；Game 委托只发送 fightId 和玩家快照。 */
export interface StartOptions {
    fightId?: number;
    aside?: number;
    dside?: number;
    seed?: number;
    /** 客户端支持渲染确认时开启；服务端等待描写播放完成后继续循环。 */
    waitRender?: boolean;
}
/** renderId 只确认本次描写等待，不能用旧编号释放下一次等待。 */
export interface RenderRequest {
    fid: number;
    renderId: number;
}
/** fid 是引擎本场运行编号，fightId 是配置表 ID，均不同于Game 分配的 sessionId。 */
export interface BattleStarted {
    fid: number;
    fightId: number;
    aside: number;
    dside: number;
    seed: number;
    mode: LoopMode;
    /** 双方共用的地图尺寸[nx, ny]，用于客户端还原站位。 */
    map?: readonly [number, number];
}
export interface InputCommand {
    cmd: number;
    skill?: number;
    target?: number;
    summon?: number;
}
/** 请求绑定当前窗口和回合，uid 指战斗运行单位，防止旧指令或越权操作。 */
export interface InputRequest {
    fid: number;
    requestId: number;
    turn: number;
    uid: number;
    input: InputCommand;
}
export interface WaitingUnit {
    uid: number;
    name: string;
    skills: {
        id: number;
        name: string;
        cd: number;
        cost: { hp?: number; mp?: number; sp?: number; jp?: number };
    }[];
    summons: { id: number; name: string }[];
}
export interface InputWindow {
    fid: number;
    requestId: number;
    turn: number;
    mode: LoopMode;
    units: WaitingUnit[];
    /** 西游本轮还可输入的毫秒数；服务端按同一截止时间计算，逐单位提交不重置。 */
    remainingMs?: number;
}
export interface BattleFinished {
    fid: number;
    result: number;
    turn: number;
    cancelled: boolean;
    error?: string;
    reason?: string;
    runaway?: boolean;
    win?: boolean;
    hpmp?: FightHpMp;
}
/** id 是玩家自有数据 ID，用于 Game 找回部位，不是战斗运行 uid。 */
export interface UnitHpMp {
    id: number;
    hp: number;
    mp: number;
}
export interface FightHpMp {
    user: UnitHpMp;
    summons: UnitHpMp[];
    soldiers: UnitHpMp[];
}
export interface BattleHint {
    fid: number;
    uid: number;
    message: string;
}
export type RpcResult<T = undefined> = [typeof OK, T] | [typeof FAILED, string];
export interface RpcArguments {
    [FightMsgEnum.TopList]: [number];
    [FightMsgEnum.TopRecord]: [number, number];
    [FightMsgEnum.RecordList]: [number];
    [FightMsgEnum.Record]: [number, number];
    [FightMsgEnum.Catalog]: [];
    [FightMsgEnum.Start]: [StartOptions];
    [FightMsgEnum.Input]: [InputRequest];
    [FightMsgEnum.Stop]: [];
}
export interface RpcResponses {
    [FightMsgEnum.TopList]: string[];
    [FightMsgEnum.TopRecord]: unknown;
    [FightMsgEnum.RecordList]: string[];
    [FightMsgEnum.Record]: unknown;
    [FightMsgEnum.Catalog]: BattleCatalog;
    [FightMsgEnum.Start]: BattleStarted;
    [FightMsgEnum.Input]: undefined;
    [FightMsgEnum.Stop]: undefined;
}
export function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

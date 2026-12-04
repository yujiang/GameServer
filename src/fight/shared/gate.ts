import type { BattleFinished } from './protocol';
import type { UserFightData } from '../../game/player/playerStruct';
import { FightMsgEnum } from '../../MsgGame';

// Game/Gate/Fight 的内部协议，不接受客户端直接调用。
export enum FightGateMsg {
    Register = 1200,
    Create = FightMsgEnum.g2f_start,
    Command = 1202,
    Rendered,
    Notification,
    Finished,
    Runaway,
    Disconnected,
    Reconnected,
}

/** sessionId 由各 Game 分配；Gate/Fight 同时服务多个 Game，按二者组合建立内存索引。 */
export function fightSessionKey(gameId: number, sessionId: number): string {
    return `${gameId}:${sessionId}`;
}

/** 委托只携带玩家快照、战斗 ID 和会话信息；配置表由 Fight 从本地资源读取。 */
export interface FightDelegation {
    sessionId: number;
    fightServerId: number;
    gameId: number;
    clientId: number;
    globalId: number;
    fightId: number;
    player: {
        playerId: number;
        unit: UserFightData;
    };
}

export interface FightSettlement {
    sessionId: number;
    gameId: number;
    clientId: number;
    playerId: number;
    fightServerId: number;
    result: BattleFinished;
}

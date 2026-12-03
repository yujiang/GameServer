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
}

/** 委托只携带玩家快照、战斗 ID 和会话信息；配置表由 Fight 从本地资源读取。 */
export interface FightDelegation {
    battleId: string;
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
    battleId: string;
    sessionId: number;
    gameId: number;
    clientId: number;
    playerId: number;
    fightServerId: number;
    result: BattleFinished;
}

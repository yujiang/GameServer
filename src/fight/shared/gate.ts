import type { AllDatas } from '@mosnpm/tb';
import type { BattleFinished, StartOptions } from './protocol';

// Game/Gate/Fight 的内部协议，不接受客户端直接调用。
export enum FightGateMsg {
    Register = 1200,
    Create,
    Command,
    Rendered,
    Notification,
    Finished,
}

/** Game 生成的权威快照；客户端只能提交 StartOptions。 */
export interface FightDelegation {
    battleId: string;
    gameId: number;
    clientId: number;
    globalId: number;
    player: {
        playerId: number;
        side: AllDatas['side'][number];
        users: AllDatas['user'];
    };
    fightXls: AllDatas['fight'][number];
    tables: AllDatas;
    options: StartOptions;
}

export interface FightSettlement {
    battleId: string;
    gameId: number;
    clientId: number;
    playerId: number;
    fightServerId: number;
    result: BattleFinished;
}

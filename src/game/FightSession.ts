import type { Player } from './player/Player';

/** Game 只保存会话归属，战斗运行状态由 FightServer 持有。 */
export class FightSession {
    constructor(readonly sessionId: number, readonly battleId: string, readonly player: Player) {}
}

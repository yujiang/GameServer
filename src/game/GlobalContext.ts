// 单个 Game 实例共享的业务上下文，不是跨 Game 的全局状态。
import { Players } from './player/Players';
import type { GameGate } from './GameGate';

import { GameFights } from './GameFights';
import type { GameFightOptions } from './GameFights';
import { DB, FileDB } from './db';

//每个game不会超过100w个玩家
const maxPlayerId = 100 * 10000;
//game不会超过10000个
const maxGameId = 10000;

/** 集中保存玩家管理器、战斗管理器、Gate 连接和可替换的存储服务。 */
export class GlobalContext {
    readonly fights: GameFights;

    gameid: number;

    playerid = 1;

    gate: GameGate;

    constructor(
        gameid: number,
        gate: GameGate,
        fightOptions: GameFightOptions = {},
        readonly db: DB = new FileDB(gameid),
    ) {
        this.gameid = gameid;
        this.gate = gate;
        this.players = new Players(this);
        this.fights = new GameFights(this, fightOptions);
    }

    players: Players;

    /** 先保存下一分配序号，再返回“序号 × 10000 + Game 编号”的角色 ID。 */
    async genPlayerId(): Promise<number | undefined> {
        if (this.playerid >= maxPlayerId) return; // 不允许再创建角色了

        const id = this.playerid++;
        await this.db.save('playerid', this.playerid);
        return id * 10000 + this.gameid;
    }

    /** 连接 Gate 前恢复 ID 计数器；首次启动没有记录时从 1 开始。 */
    async initData(): Promise<void> {
        this.playerid = (await this.db.load<number>('playerid')) ?? 1;
    }
}

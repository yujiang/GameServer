// 此文件放所有的全局变量, 
import { Players } from "./player/Players";
import type { GameGate } from "./GameGate";

import { GameFights } from './GameFights';
import type { GameFightOptions } from './GameFights';
import { loadDb, saveDb } from "./db";
import { resolve } from 'node:path';

//每个game不会超过100w个玩家
const maxPlayerId = 100 * 10000; 
//game不会超过10000个
const maxGameId = 10000; 

export class GlobalContext {
    readonly dbDirectory = resolve(process.env.GAME_DB_DIR ?? './db');
    readonly fights: GameFights;
    gameid: number;
    
    playerid = 1;
    gate: GameGate;
    constructor(gameid: number, gate: GameGate, fightOptions: GameFightOptions = {}) {
        this.gameid = gameid;
        this.gate = gate;
        this.players = new Players(this);
        this.fights = new GameFights(this, fightOptions);
        //this.playerid = await loadDb(this.playerid);
    }
    players: Players;

    async genPlayerId(): Promise<number | undefined> {
        if (this.playerid >= maxPlayerId) return; // 不允许再创建角色了
        const id = this.playerid++;
        await saveDb(this.gameid, "playerid", this.playerid, this.dbDirectory);
        return id * 10000 + this.gameid;
    }

    async initData(): Promise<void> {
        this.playerid = await loadDb<number>(this.gameid, "playerid", this.dbDirectory) ?? 1;
    }
}

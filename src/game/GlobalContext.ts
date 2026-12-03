// 此文件放所有的全局变量, 
import { Players } from "./Players";
import type { GameGate } from "./GameGate";

import { GameFights } from './GameFights';
import type { GameFightOptions } from './GameFights';

export class GlobalContext {
    readonly fights: GameFights;
    gameid: number;
    gate: GameGate;
    constructor(gameid: number, gate: GameGate, fightOptions: GameFightOptions = {}) {
        this.gameid = gameid;
        this.gate = gate;
        this.players = new Players(this);
        this.fights = new GameFights(this, fightOptions);
    }
    players: Players;
}

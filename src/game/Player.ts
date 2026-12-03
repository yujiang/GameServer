import { msgData } from "@mosnpm/litesocket";
import { GlobalContext } from "./GlobalContext";

import type { AllDatas } from '@mosnpm/tb';
import type { FightSettlement } from '../fight/shared/gate';

export class Player {
    // 玩家实际养成数据可覆盖表中的玩家模板，只由 Game 提供给 Fight。
    fightUsers: AllDatas['user'] = {};
    lastBattle?: FightSettlement;
    // level = 0;
    clientid = 0;
    playerid = 0;

    context: GlobalContext;
    
    constructor(context: GlobalContext, clientid: number, playerid: number) {
        this.context = context;
        this.clientid = clientid;
        this.playerid = playerid;
    }

    sendClient(...msg: msgData){
        this.context.gate.sendClient(this.clientid, msg);
    }

    exit() {
        this.context = undefined;
    }
}

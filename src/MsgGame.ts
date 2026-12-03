// 先随便写点消息

export enum MsgGameGateEnum{
    start = 1000,
    game2gate_info = start,  // 我的id
    gate2game_entergame,    // 进入游戏 
    gate2game_exit,         // 退出
    gate2game_disconnect,   // 断线了
    game2gate_exit,         // game主动通知gate退出，可能是gm kickoff等

    game2gate_fight_start, // Game 委托 Gate 分配战斗服
    gate2game_fight_result, // Fight 经 Gate 返回结算结果
    end,
}

export enum MsgClientEnum{
    start = 2000,
    gate_login = start,
    gate_entergame,
    gate_exit,

    game_chat,    
    game_bcchat,
    c_chat,
    bc_chat,

    end,
}


export enum FightMsgEnum {
  start = 9000,
  //msg server handle
  Catalog, Start, Input, Stop, Rendered,
  RecordList, Record,
  TopList, TopRecord,
  
  //msg client handle
  Battle, Waiting, Hint, Finished, Draw,
  end,
};

export function isFightMsg(id: number): boolean {
  return id >= FightMsgEnum.start && id < FightMsgEnum.end;
}

export function getGameMsgName(id: number): string {
    // console.log('getMsgName:', id);
    if (isFightMsg(id)) {
        return FightMsgEnum[id];
    }
    if (id >= MsgGameGateEnum.start && id < MsgGameGateEnum.end) {
        return MsgGameGateEnum[id];
    }
    if (id >= MsgClientEnum.start && id < MsgClientEnum.end) {
        return MsgClientEnum[id];
    }
}

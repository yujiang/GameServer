// 通过独立数值区间区分 Game/Gate、客户端业务和战斗协议；start/end 用于范围判断。

export enum MsgGameGateEnum {
    start = 1000,
    game2gate_info = start, // 我的id
    gate2game_entergame, // 进入游戏
    gate2game_exit, // 退出
    gate2game_disconnect, // 断线了
    game2gate_exit, // game主动通知gate退出，可能是gm kickoff等

    game2gate_fight_start, // Game 委托指定战斗服，Gate 建立路由
    gate2game_fight_result, // Fight 经 Gate 返回结算结果
    end,
}

/** 客户端登录、聊天及开战业务；init_fight 与 start_fight 仍由 Game 处理。 */
export enum MsgClientEnum {
    start = 2000,
    gate_login = start,
    gate_entergame,
    gate_exit,

    game_chat,
    game_bcchat,
    c_chat,
    bc_chat,

    init_fight, // 用 user 表 ID 初始化玩家战斗数据
    start_fight, // 用 fight 表 ID 发起战斗

    c_kicked, // 当前角色已被其他连接登录

    end,
}

export enum FightMsgEnum {
    start = 9000,
    //msg server handle
    Catalog,
    Start,
    Input,
    Stop,
    Rendered,
    RecordList,
    Record,
    TopList,
    TopRecord,

    //msg client handle
    Battle,
    Waiting,
    Hint,
    Finished,
    Draw,

    //msg game2fight
    g2f_start,
    //msg fight2game
    f2g_runaway,
    f2g_fightover,

    end,
}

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

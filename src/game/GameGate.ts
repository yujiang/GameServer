import {
    ErrorEnum,
    EventReturn,
    FirstErrorRt,
    IOClient,
    msgData,
    NetEventEnum,
    SocketParamEnum,
} from '@mosnpm/litesocket';

export type GameMessageHandler = (clientid: number, ...arg1: any[]) => void;
export type GameCallbackHandler = (clientid: number, ...arg1: any[]) => EventReturn;

/** Game 主动连接 Gate 的适配器，封装携带 clientid 的客户端业务消息。 */
export class GameGate extends IOClient {
    /** 原地添加目标连接编号，由 Gate 去掉编号并转给客户端。 */
    sendClient(clientid: number, data: msgData) {
        data.unshift(clientid);
        this.sendMod(NetEventEnum.eventGateMod, data);
    }

    async asendClient(clientid: number, data: msgData, timeoutms = 0): Promise<FirstErrorRt> {
        if (!this.callback) return [ErrorEnum.Net_notconnect, null];

        data.unshift(clientid);
        return this.callback.asendMod(NetEventEnum.eventGateCallback, data, timeoutms);
    }

    // Gate 已把 clientid 插在消息 ID 后面；处理函数接收 clientid，无需接收内网 socket。
    onClientMessage(msg: number, callback: GameMessageHandler) {
        this.modHandle.register(msg, callback, null, SocketParamEnum.noSocket, 'noraml');
    }

    onClientCallback(msg: number, callback: GameCallbackHandler) {
        this.cbHandle.register(msg, callback, null, SocketParamEnum.noSocket, 'noraml');
    }
}

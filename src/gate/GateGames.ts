import { NetEventEnum, msgData, isCallbackMod } from '@mosnpm/litesocket';
import { IOServer } from '@mosnpm/litesocket';
import { IOServerSocket } from '@mosnpm/litesocket';
import { GateClients } from './GateClients';

/** Gate 持有的 Game 连接信息，业务 gameid 与 socket 自身的连接编号不同。 */
export class GateGameData {
    clients: GateClients;

    games: GateGames;

    constructor(clients: GateClients, game: GateGames) {
        this.clients = clients;
        this.games = game;
    }

    close() {
        this.clients = undefined;
        this.games = undefined;
    }

    gameid: number;
}

/** Game 的内网监听入口，负责把带客户端编号的反向消息转回指定客户端。 */
export class GateGames extends IOServer {
    route: GateClients;

    override initSocketData(socket: IOServerSocket): void {
        socket.customData = new GateGameData(this.route, this);
    }

    override bindSocketMsg(socket: IOServerSocket): void {
        //处理aoi, 广播的消息
        super.bindSocketMsg(socket);
        this.bindRoute(socket);
    }

    // Game 的普通协议由父类处理，发给客户端的专用事件进入反向路由。
    bindRoute(socket: IOServerSocket): void {
        const msgs = [NetEventEnum.eventGateMod, NetEventEnum.eventGateCallback];
        for (const msg of msgs) {
            socket.on(msg, data => this.routeMsg(socket, msg, data));
        }
    }

    // game的消息转发到client
    // 对应GameGate.sendClient
    async routeMsg(socket: IOServerSocket, stype: string, data: msgData) {
        let clientid = data.shift(); // [client,msgid, ...]  => [msgid, ...]
        if (isCallbackMod(stype)) {
            // 两段 RPC 各自分配 session，最终响应必须带回原 Game 的 session。
            const session = data.pop();
            const rt = await this.route.asendMod(clientid, NetEventEnum.eventCallback, data);
            socket.emit(NetEventEnum.eventCallbacked, [session, rt]);
        } else {
            this.route.sendMod(clientid, NetEventEnum.eventMod, data);
        }
    }

    /** 按注册的业务编号寻找连接，不能直接把 gameid 当 socket.id 使用。 */
    findGame(gameid: number): IOServerSocket {
        const clients = this.io.clients;
        for (const client of clients.values()) {
            const custom: GateGameData = client.customData;
            if (custom.gameid == gameid) {
                return client as IOServerSocket;
            }
        }
    }
}

// gateServer 和 clients 连接

import { ErrorEnum, isCallbackMod, msgData, NetEventEnum, W10 } from "@mosnpm/litesocket";
import { IOServer } from "@mosnpm/litesocket";
import { IOServerSocket } from "@mosnpm/litesocket";
import { GateGames } from "./GateGames";
import { MsgGameGateEnum, isFightMsg } from "../MsgGame";

export class ClientData {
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

	logined = false;
	gameid = 0;
	playerid = 0;
	entering = false;
	pending = 0;
    exit(reason: string) {
        // console.log("ClientData.exit", this.gameid, this.playerid, reason)
        (this.clients?.businessLogger ?? this.clients?.logger)?.info(`game ${this.gameid} exit`, this.playerid, reason);
        this.logined = false;
        this.gameid = 0;
	    this.playerid = 0;
		this.close();
    }
}

// 一个Gate连接多个Client
import type { GateFights } from './GateFights';

export class GateClients extends IOServer {
    businessLogger?: import("@mosnpm/litesocket").LiteLogger;
    fights?: GateFights;
	route: GateGames;

	override initSocketData(socket: IOServerSocket): void{
		socket.customData = new ClientData(this,this.route);
	}

    override bindSocketMsg(socket: IOServerSocket): void {
        // 客户端业务消息走路由，Gate 自身消息由 bindRoute 单独分发。
        this.bindRoute(socket);
    }

	override onClientDisconnected(socket: IOServerSocket): void {
		super.onClientDisconnected(socket);
        this.fights?.disconnectClient(socket.id); 

		const custom: ClientData = socket.customData as ClientData;
		if (custom.gameid && custom.playerid) {
			const game = this.route.findGame(custom.gameid);
			game?.sendMsg(MsgGameGateEnum.gate2game_disconnect, socket.id);
		}
	}
    
    // 改变了常规的流程
    bindRoute(socket: IOServerSocket): void {
		const msgs = [NetEventEnum.eventMod, NetEventEnum.eventCallback];
		for (const msg of msgs) {
			socket.on(msg, (data) => this.routeMsg(socket as IOServerSocket, msg, data));
		}
		// socket.on(NetEventEnum.eventPack, (data) => this.unpackMsg(socket, data));

		//处理进入游戏前的消息, 登录,选角色等等~
		socket.on(NetEventEnum.eventGate, (data) => this.modHandle.handleMsg(socket, data));
		socket.on(NetEventEnum.eventGateCallback, (data) => this.cbHandle.handleCallback(socket, data));
	}

    routeMsgNum = 0;
	// 把客户端的消息转发给gameserver
	async routeMsg(hsocket: IOServerSocket, stype: string, data: msgData): Promise<void> {
		this.routeMsgNum++;
		if (this.routeMsgNum % W10 === 0) {
			this.logger.warn(`${this.name} routeMsg ${this.routeMsgNum}`);
		}

        // 只有战斗消息进入 Fight 分流；背包、聊天等普通业务继续走 Game。
        if (isFightMsg(data[0]) && this.fights) {
            const handled = await this.fights.routeClient(hsocket, stype, data);
            if (handled) return;
        }
        const clientId = hsocket.id;
		const socket = this.findById(clientId);
		if (!socket) return;
		
		// gameid 是业务编号，需要先找到对应的游戏服连接。
		const custom: ClientData = socket.customData as ClientData;
		const game = custom?.gameid ? this.route.findGame(custom.gameid) : undefined;
		if (!game) {
			if (isCallbackMod(stype)) {
				socket.emit(NetEventEnum.eventCallbacked, [data[data.length - 1], [ErrorEnum.ErrorError, "game not found"]]);
			}
			return;
		}

		data.splice(1, 0, clientId); // [msgid, ...]  => [msgid, clientid, ...]
		if (isCallbackMod(stype)) {
			// 路由的作用！
			// client --> gate --> game --> gate --> client!
			// session放在末尾！
			// 每一段连接使用独立 session，先取出上一段的 session。
			const session = data.pop();
			const max = this.param.pendingMax || 10;
			if (custom.pending >= max){
				socket.emit(NetEventEnum.eventCallbacked, [session, [ErrorEnum.ErrorError, "too many pending"]]);
				return
			}
			custom.pending++;
			const rt = await game.asendMod(stype, data);
			custom.pending--;
			this.onSendCallback();
			socket.emit(NetEventEnum.eventCallbacked, [session, rt]);
		} else {
			game.sendMod(stype, data);
		}
	}

	sendCbNum = 0;
	onSendCallback() {
		this.sendCbNum++;
		if (this.sendCbNum % W10 === 0) {
			this.logger.warn(`${this.name} onSendCb ${this.sendCbNum}`);
		}
	}

}

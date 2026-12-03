import { msgData, MsgId } from "@mosnpm/litesocket";
import { MsgGameGateEnum, MsgClientEnum } from "../../MsgGame";
import type { GlobalContext } from "../GlobalContext";
import { Player } from "./Player";

export const ROOM_WORLD = "world"

export class Players{
    context: GlobalContext;

    constructor(context: GlobalContext){
        this.context = context;
    }

    //一下都是临时数据
    Players:Record<number,Player> = {}
    Clients:Record<number,Player> = {}
    private readonly loadingPlayers = new Set<number>();
    private readonly loadingClients = new Set<number>();
    private readonly leaving = new Map<Player, Promise<void>>();

    findPlayer(id: number){
        return this.Players[id];
    }
    findClient(id: number){
        return this.Clients[id];
    }

    async enterGame(clientid: number, playerid: number): Promise<boolean> {
        if (this.findPlayer(playerid) || this.findClient(clientid) || this.loadingPlayers.has(playerid) || this.loadingClients.has(clientid)) return false;
        this.loadingPlayers.add(playerid);
        this.loadingClients.add(clientid);
        try {
            const player = new Player(this.context, clientid, playerid);
            await player.load();
            this.Players[playerid] = player;
            this.Clients[clientid] = player;
            this.opRoom('join', ROOM_WORLD, clientid);
            return true;
        } finally {
            this.loadingPlayers.delete(playerid);
            this.loadingClients.delete(clientid);
        }
    }

    private async exit(p: Player): Promise<void> {
        const existing = this.leaving.get(p);
        if (existing) return existing;
        if (this.context.fights.active.has(p.clientid) || p.fightsession) throw new Error('战斗中无法退出');
        p.exiting = true;
        const task = (async () => {
            await p.save();
            delete this.Clients[p.clientid];
            delete this.Players[p.playerid];
            this.opRoom('leave', ROOM_WORLD, p.clientid);
            p.exit();
        })();
        this.leaving.set(p, task);
        try { await task; }
        finally { this.leaving.delete(p); p.exiting = false; }
    }

    async exitClient(clientid: number): Promise<boolean> {
        let p = this.findClient(clientid);
        if(!p) return false;
        await this.exit(p);
        return true;
    }

    async disconnectClient(clientid: number): Promise<boolean> {
        const player = this.findClient(clientid);
        if (!player) return false;
        player.disconnected = true;
        if (this.context.fights.active.has(clientid) || player.fightsession) return false;
        return this.exitClient(clientid);
    }

    exitDisconnected(player: Player): void {
        if (!player.disconnected || this.context.fights.active.has(player.clientid) || player.fightsession) return;
        void this.exitClient(player.clientid).catch(error => this.context.gate.logger.error('离线玩家存档失败', player.playerid, error));
    }

    // why = kickoff ...
    async exitGame(playerid: number, why: string): Promise<boolean> {
        let p = this.findPlayer(playerid);
        if(!p) return false;
        await this.exit(p);
        this.context.gate.sendMsg(MsgGameGateEnum.game2gate_exit, p.clientid, why);
        return true;
    }

    // 广播消息到全服entergame的玩家
    bcChat(playerid: number, msg: string){
        this.bcRoom(ROOM_WORLD, MsgClientEnum.bc_chat, playerid, msg);
    }

    bcRoom(room: string, ...msg: msgData){
        this.context.gate.sendMsg(MsgId.MSG_C2S_ROOM_BC, room, msg);
    }    

    opRoom(op: string, room: string, clientid: number){
        this.context.gate.sendMsg(MsgId.MSG_C2S_ROOM_OP, op, room, clientid);
    }    
}

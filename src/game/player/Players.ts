import { msgData, MsgId } from '@mosnpm/litesocket';
import { MsgGameGateEnum, MsgClientEnum } from '../../MsgGame';
import type { GlobalContext } from '../GlobalContext';
import { Player } from './Player';

export const ROOM_WORLD = 'world';

/** 单个 Game 的玩家生命周期：加载后登记，保存成功后移除，战斗中的离线玩家暂时保留。 */
export class Players {
    context: GlobalContext;

    constructor(context: GlobalContext) {
        this.context = context;
    }

    /** 两个索引指向同一玩家对象，分别按角色编号和当前 Gate 连接编号查找。 */
    Players: Record<number, Player> = {};

    Clients: Record<number, Player> = {};

    /** 异步加载前先预占角色和连接，防止相同玩家或连接同时进入两次。 */
    private readonly loadingPlayers = new Set<number>();

    private readonly loadingClients = new Set<number>();

    /** 重复退出共用同一个保存任务，避免主动退出与断线同时保存、清理。 */
    private readonly leaving = new Map<Player, Promise<void>>();

    findPlayer(id: number) {
        return this.Players[id];
    }

    findClient(id: number) {
        return this.Clients[id];
    }

    /** 无存档可以进入；读取或恢复失败时释放预占，但不登记半加载的玩家。 */
    async enterGame(clientid: number, playerid: number): Promise<boolean> {
        if (
            this.findClient(clientid) ||
            this.loadingPlayers.has(playerid) ||
            this.loadingClients.has(clientid)
        ) {
            return false;
        }

        const existing = this.findPlayer(playerid);
        if (existing) {
            // 保存退出中的对象不能换连接，否则保存完成会误删新连接。
            if (existing.exiting) return false;

            const previousClientId = existing.clientid;
            existing.sendClient(MsgClientEnum.c_kicked, '顶号：角色已在其他连接登录');
            delete this.Clients[previousClientId];
            existing.clientid = clientid;
            existing.disconnected = false;
            this.Clients[clientid] = existing;
            this.opRoom('leave', ROOM_WORLD, previousClientId);
            this.opRoom('join', ROOM_WORLD, clientid);
            return true;
        }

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

    /** 存档失败时保留两个索引及玩家数据，并在 finally 解除退出锁，允许重试。 */
    private async exit(p: Player): Promise<void> {
        const existing = this.leaving.get(p);
        if (existing) return existing;

        if (p.fightsession) throw new Error('战斗中无法退出');

        p.exiting = true;
        const task = (async () => {
            await p.save();
            delete this.Clients[p.clientid];
            delete this.Players[p.playerid];
            this.opRoom('leave', ROOM_WORLD, p.clientid);
            p.exit();
        })();
        this.leaving.set(p, task);
        try {
            await task;
        } finally {
            this.leaving.delete(p);
            p.exiting = false;
        }
    }

    async exitClient(clientid: number): Promise<boolean> {
        let p = this.findClient(clientid);
        if (!p) return false;

        await this.exit(p);
        return true;
    }

    /** 断线只是连接状态变化；有战斗时由结算流程在结束后触发退出。 */
    async disconnectClient(clientid: number): Promise<boolean> {
        const player = this.findClient(clientid);
        if (!player) return false;

        player.disconnected = true;
        if (player.fightsession) return false;

        return this.exitClient(clientid);
    }

    /** 开战失败或结算完成后调用；离线且无战斗才发起保存退出。 */
    exitDisconnected(player: Player): void {
        if (!player.disconnected || !player.canExit()) {
            return;
        }

        this.exitClient(player.clientid).catch(error =>
            this.context.gate.logger.error('离线玩家存档失败', player.playerid, error),
        );
    }

    /** Game 主动踢出：先保存、移除玩家，再通知 Gate 关闭对应连接。 */
    async exitGame(playerid: number, why: string): Promise<boolean> {
        let p = this.findPlayer(playerid);
        if (!p) return false;

        await this.exit(p);
        this.context.gate.sendMsg(MsgGameGateEnum.game2gate_exit, p.clientid, why);
        return true;
    }

    // 广播消息到全服entergame的玩家
    bcChat(playerid: number, msg: string) {
        this.bcRoom(ROOM_WORLD, MsgClientEnum.bc_chat, playerid, msg);
    }

    bcRoom(room: string, ...msg: msgData) {
        this.context.gate.sendMsg(MsgId.MSG_C2S_ROOM_BC, room, msg);
    }

    opRoom(op: string, room: string, clientid: number) {
        this.context.gate.sendMsg(MsgId.MSG_C2S_ROOM_OP, op, room, clientid);
    }
}

import { ErrorEnum, IOClient, NetEventEnum } from '@mosnpm/litesocket';
import { MsgClientEnum } from '../MsgGame';
import { bindGameMessage } from './msghandle/game';

/** 复用一条客户端连接；登录和进出游戏走 Gate 专用事件，玩家业务走普通路由。 */
export class GameClient extends IOClient {
    override createHandle() {
        super.createHandle();
        this.fillMessage();
    }

    logined = false;

    async login() {
        const rt = await this.asendMod(NetEventEnum.eventGateCallback, [MsgClientEnum.gate_login]);
        if (rt[0] == ErrorEnum.ErrorOk) {
            this.logined = true;
        }
        return rt;
    }

    gameid = 0;

    playerid = 0;

    initFightData(userId: number) {
        return this.asendCallback(MsgClientEnum.init_fight, userId);
    }

    startFight(fightId: number) {
        return this.asendCallback(MsgClientEnum.start_fight, fightId);
    }

    async enterGame(gameid: number, playerid: number) {
        const rt = await this.asendMod(NetEventEnum.eventGateCallback, [
            MsgClientEnum.gate_entergame,
            gameid,
            playerid,
        ]);
        if (rt[0] == ErrorEnum.ErrorOk) {
            this.gameid = gameid;
            this.playerid = playerid;
        }
        return rt;
    }

    async bcChat(msg: string) {
        const rt = await this.asendCallback(MsgClientEnum.game_bcchat, msg);
        if (rt[0] == ErrorEnum.ErrorOk) {
            // .. nothing
        } else {
            console.log(`chat error`, rt);
        }
        return rt;
    }

    async chatDes(desid: number, msg: string) {
        const rt = await this.asendCallback(MsgClientEnum.game_chat, desid, msg);
        if (rt[0] == ErrorEnum.ErrorOk) {
            // .. nothing
        } else {
            console.log(`chat error`, rt);
        }
        return rt;
    }

    /** 等 Game 完成保存并确认后再清理客户端状态；退出被拒绝时保持原连接。 */
    async exit() {
        const rt = await this.asendMod(NetEventEnum.eventGateCallback, [MsgClientEnum.gate_exit]);
        if (rt[0] === ErrorEnum.ErrorOk) {
            this.logined = false;
            this.gameid = 0;
            this.playerid = 0;

            this.socket.disconnect();
        }
        return rt;
    }

    logId() {
        return `[${this.playerid}]`;
    }

    fillMessage() {
        bindGameMessage(this);
    }
}

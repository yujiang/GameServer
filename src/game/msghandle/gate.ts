import { ErrorEnum, FirstErrorRt } from '@mosnpm/litesocket';
import { MsgGameGateEnum } from '../../MsgGame';
import { GameGate } from '../GameGate';
import type { GlobalContext } from '../GlobalContext';
import { errorText } from '../../fight/shared/protocol';

/** 只有异步加载并登记完成才确认进入；加载错误保留为失败响应。 */
async function onEnterGame(this: GlobalContext, clientid: number, playerid: number): Promise<FirstErrorRt> {
    try {
        const previousClientId = this.players.findPlayer(playerid)?.clientid;
        const rt = await this.players.enterGame(clientid, playerid);
        if (rt && previousClientId !== undefined) {
            // Gate 收到进入结果后先切换战斗路由，再关闭旧连接。
            return [ErrorEnum.ErrorOk, {
                previousClientId,
                sessionId: this.players.findPlayer(playerid)?.fightsession,
            }];
        }

        return rt ? [ErrorEnum.ErrorOk] : [ErrorEnum.ErrorError, 'not enterGame'];
    } catch (error) {
        return [ErrorEnum.ErrorError, 'loadPlayer失败：' + errorText(error)];
    }
}

async function onExit(this: GlobalContext, clientid: number): Promise<FirstErrorRt> {
    try {
        await this.players.exitClient(clientid);
        return [ErrorEnum.ErrorOk];
    } catch (error) {
        return [ErrorEnum.ErrorError, '退出失败：' + errorText(error)];
    }
}

/** 断线通知没有 RPC 回包，保存异常记录日志；战斗中的离线玩家由结算流程继续持有。 */
async function onDisconnect(this: GlobalContext, clientid: number): Promise<void> {
    try {
        if (await this.players.disconnectClient(clientid)) {
            this.gate.sendMsg(MsgGameGateEnum.game2gate_exit, clientid, 'disconnect');
        }
    } catch (error) {
        this.gate.logger.error('断线存档失败', clientid, errorText(error));
    }
}

export function bindGateMessage(gate: GameGate, context: GlobalContext) {
    gate.onClientCallback(MsgGameGateEnum.gate2game_entergame, onEnterGame.bind(context));
    gate.onClientCallback(MsgGameGateEnum.gate2game_exit, onExit.bind(context));
    gate.onMessage(MsgGameGateEnum.gate2game_disconnect, onDisconnect.bind(context));
}

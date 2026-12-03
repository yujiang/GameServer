import { ErrorEnum, FirstErrorRt } from "@mosnpm/litesocket";
import { MsgGameGateEnum } from "../../MsgGame";
import { GameGate } from "../GameGate";
import type { GlobalContext } from "../GlobalContext";
import { errorText } from '../../fight/shared/protocol';

async function onEnterGame(this: GlobalContext, clientid:number, playerid: number): Promise<FirstErrorRt> {
    try {
        const rt = await this.players.enterGame(clientid, playerid);
        return rt ? [ErrorEnum.ErrorOk] : [ErrorEnum.ErrorError, 'not enterGame'];
    } catch (error) { return [ErrorEnum.ErrorError, 'loadPlayer失败：' + errorText(error)]; }
}
        
async function onExit(this: GlobalContext, clientid:number): Promise<FirstErrorRt> {
    try { await this.players.exitClient(clientid); return [ErrorEnum.ErrorOk]; }
    catch (error) { return [ErrorEnum.ErrorError, '退出失败：' + errorText(error)]; }
}
        
async function onDisconnect(this: GlobalContext, clientid: number): Promise<void> {
    try {
        if (await this.players.disconnectClient(clientid)) this.gate.sendMsg(MsgGameGateEnum.game2gate_exit, clientid, 'disconnect');
    } catch (error) { this.gate.logger.error('断线存档失败', clientid, errorText(error)); }
}

export function bindGateMessage(gate: GameGate, context: GlobalContext) {
    gate.onClientCallback(MsgGameGateEnum.gate2game_entergame,onEnterGame.bind(context));
    gate.onClientCallback(MsgGameGateEnum.gate2game_exit,onExit.bind(context));
    gate.onMessage(MsgGameGateEnum.gate2game_disconnect,onDisconnect.bind(context));
}

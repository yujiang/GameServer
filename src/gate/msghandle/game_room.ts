import { msgData, MsgId } from '@mosnpm/litesocket';
import { IOServerSocket } from '@mosnpm/litesocket';
import { GateGameData, GateGames } from '../GateGames';

/** 相同房间名按 Game 隔离，防止不同 Game 的 world 等房间串广播。 */
function getGameRoomName(gameid: number, room: string): string {
    return `${gameid}:${room}`;
}

function onRoomOP(socket: IOServerSocket, op: string, room: string, clientid: number) {
    const custom: GateGameData = socket.customData;
    const sroom = getGameRoomName(custom.gameid, room);
    custom.clients.io.opRoomId(op, sroom, clientid);
}

function onRoomBC(socket: IOServerSocket, room: string, msg: msgData) {
    const custom: GateGameData = socket.customData;
    const sroom = getGameRoomName(custom.gameid, room);
    custom.clients.bc(sroom, msg);
}

export function bindRoomMessage(games: GateGames) {
    games.onMessage(MsgId.MSG_C2S_ROOM_OP, onRoomOP);
    games.onMessage(MsgId.MSG_C2S_ROOM_BC, onRoomBC);
}

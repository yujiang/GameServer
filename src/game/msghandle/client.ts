import { GameGate } from "../GameGate";
import { GlobalContext } from "../GlobalContext";
import { bindChatMessage } from "./client_chat";

import { bindFightMessage } from './client_fight';

export function bindClientMessage(gate: GameGate, context: GlobalContext) {
    bindChatMessage(gate, context);
    bindFightMessage(gate, context);
}

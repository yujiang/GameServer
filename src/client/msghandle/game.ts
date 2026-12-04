import type { GameClient } from '../GameClient';
import { bindChatMessage } from './game_chat';
import { MsgClientEnum } from '../../MsgGame';

export function bindGameMessage(client: GameClient) {
    bindChatMessage(client);
    client.onMessage(MsgClientEnum.c_kicked, (reason: string) => {
        client.logger.warn(reason);
    });
}

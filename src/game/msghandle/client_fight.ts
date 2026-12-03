import { OK, FAILED, errorText } from '../../fight/shared/protocol';
import { MsgGameGateEnum, FightMsgEnum } from '../../MsgGame';
import type { GameGate } from '../GameGate';
import type { GlobalContext } from '../GlobalContext';

export function bindFightMessage(gate: GameGate, context: GlobalContext): void {
    gate.onClientCallback(FightMsgEnum.Catalog, clientId => {
        if (!context.players.findClient(clientId)) return [FAILED, '玩家未进入Game'];
        try { return [OK, context.fights.catalog()]; }
        catch (error) { return [FAILED, errorText(error)]; }
    });
    gate.onClientCallback(FightMsgEnum.Start, (clientId, options) => context.fights.startBattle(clientId, options));
    gate.onCallback(MsgGameGateEnum.gate2game_fight_result, result => context.fights.settle(result));
    gate.onClientCallback(FightMsgEnum.RecordList, (_client, fightId) => context.fights.records(false, fightId));
    gate.onClientCallback(FightMsgEnum.TopList, (_client, fightId) => context.fights.records(true, fightId));
    gate.onClientCallback(FightMsgEnum.Record, (_client, fightId, index) => context.fights.records(false, fightId, index));
    gate.onClientCallback(FightMsgEnum.TopRecord, (_client, fightId, index) => context.fights.records(true, fightId, index));
}

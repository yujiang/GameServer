import type { fightMsg } from '@mosnpm/tb';
import type { BattleFinished, BattleHint, InputWindow, RenderRequest } from './shared/protocol';

/** 宿主分配的来源标识；可代表客户端连接、上游服务或本地调用者。 */
export type BattleOwnerId = string | number;

export type BattleNotification =
    | { type: 'battle'; fid: number; messages: fightMsg[]; snapshot?: boolean }
    | { type: 'waiting'; window: InputWindow }
    | { type: 'hint'; hint: BattleHint }
    | { type: 'draw'; request: RenderRequest }
    | { type: 'finished'; result: BattleFinished };

/** 战斗层只向宿主回调事件，不接触IOServer、IOClient或socket。 */
export interface BattlePeer {
    id: BattleOwnerId;
    notify(event: BattleNotification): void;
}

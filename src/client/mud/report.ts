import { FightMud } from '@mosnpm/tb';
import type { fightMsg } from '@mosnpm/tb';

export class MudReport extends FightMud {
    // 怒气和集气仍由公共流程同步，只省略增长和消耗的文字描写。
    protected override describe(msg: fightMsg): boolean {
        if (msg[0] === 'costSp' || msg[0] === 'costJp') return true;

        if (msg[0] === 'addPoint' && (msg[2] === 'sp' || msg[2] === 'jp')) return true;

        return super.describe(msg);
    }
}

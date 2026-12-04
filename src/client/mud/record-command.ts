import { integer } from '../../fight/shared/protocol';

const simple2cmd: Record<string, string> = {
    r: 'record',
    tr: 'toprecord',
    tl: 'toplist',
    rl: 'rlist',
};

export function parseRecordCommand(
    line: string,
): { command: 'rlist' | 'record' | 'toplist' | 'toprecord'; fightId: number; index?: number } | undefined {
    const [_command, ...args] = line.trim().toLowerCase().split(/\s+/);
    const command: string = simple2cmd[_command] || _command;
    if (!['rlist', 'record', 'toplist', 'toprecord'].includes(command)) return;

    const list = command === 'rlist' || command === 'toplist';
    if (args.length !== (list ? 1 : 2)) {
        throw new Error('用法：rlist[rl]/toplist[tl] 战斗ID | record[r]/toprecord[tr] 战斗ID 序号');
    }
    const fightId = integer(args[0], '战斗ID');
    if (command === 'rlist' || command === 'toplist') return { command, fightId };

    const index = integer(args[1], '录像序号');
    if (index < 1) throw new Error('录像序号必须大于0');

    return { command: command === 'toprecord' ? 'toprecord' : 'record', fightId, index };
}

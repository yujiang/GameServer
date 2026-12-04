import { resolve } from 'node:path';
import { runMud } from '../mudClient';
import { parseMudArgs, resolveMudUrl } from './config';
import { errorText } from '../../fight/shared/protocol';

async function main() {
    const { values, positionals } = parseMudArgs();
    if (values.help) {
        console.log(
            '用法：pnpm start:mud [-p 2000] [--url ws://127.0.0.1:2000] [--game 1] [--player 1] [--auto] [--list] [--no-color] [--line-ms 200] [--data JSON目录]\n端口参数：-p / -port / --port；默认连接本机2000端口，与--url同时使用时覆盖URL端口。\n连接后输入 fight 战斗ID [攻方队伍ID] [守方队伍ID] [seed] 才进入战斗，fight可简写为f。',
        );
        return;
    }

    if (positionals.length) throw new Error('请在连接后输入 fight 战斗ID 进入战斗');

    process.exitCode = await runMud({
        url: resolveMudUrl(values),
        gameId: Number(values.game),
        playerId: Number(values.player),
        auto: values.auto,
        list: values.list,
        color: !values['no-color'] && Boolean(process.stdout.isTTY),
        dataDir: values.data ? resolve(values.data) : undefined,
        lineMs: values['line-ms'],
    });
}
if (require.main === module) {
    main().catch(error => {
        console.error(errorText(error));
        process.exitCode = 1;
    });
}

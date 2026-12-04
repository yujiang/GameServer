import { resolve } from 'node:path';
import { FightServer } from './server';
import { IOServer, createSliceLogger } from '@mosnpm/litesocket';
import { bindFightServer } from './network';
import { startServerConsole } from './console';
import { loadGlobalId, parseServerArgs } from './config';
import type { Interface } from 'node:readline';
import { integer, errorText } from './shared/protocol';

async function main() {
    const { values } = parseServerArgs();
    if (values.help) {
        console.log(
            '用法：pnpm start:fight [--port 8080] [--global 371] [--env 配置文件] [--data JSON目录] [--action-ms 150]\n参数别名：-g / -global / --global；-p / -port / --port。\n全局规则由fight_global表ID指定；修改规则需重启服务端。\n优先级：--global > 环境变量GLOBAL > GameServer/.env中的GLOBAL > 默认371。',
        );
        return;
    }

    const port = integer(values.port, 'port');
    if (port > 65535) throw new Error('端口范围为0～65535');

    const server = new FightServer({
        dataDir: values.data ? resolve(values.data) : undefined,
        globalId: loadGlobalId(values),
        actionMs: values['action-ms'],
    });
    const network = new IOServer('FightNetwork', createSliceLogger());
    const stopNetworkBattles = bindFightServer(network, server);
    const [ok, error] = await network.listen(port);
    if (!ok) {
        stopNetworkBattles();
        network.close();
        server.close();
        throw error;
    }
    const address = network.io.wss.address();
    if (typeof address === 'string') throw new Error('服务端未监听TCP端口');

    console.log(
        `FightServer 已启动 ws://127.0.0.1:${address.port} global=${server.globalId} mode=${server.mode}`,
    );
    let terminal: Interface | undefined;
    let stopped = false;
    const stop = () => {
        if (stopped) return;

        stopped = true;
        terminal?.close();
        // Windows管道的stdin在readline关闭后仍可能保留句柄，显式关闭以完成退出。
        process.stdin.destroy();
        stopNetworkBattles();
        network.close();
        server.close();
        process.off('SIGINT', stop);
        process.off('SIGTERM', stop);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);
    terminal = startServerConsole(
        server,
        stop,
        process.stdin,
        process.stdout,
        () => network.io?.clients.size ?? 0,
    );
}
if (require.main === module) {
    main().catch(error => {
        console.error(errorText(error));
        process.exitCode = 1;
    });
}

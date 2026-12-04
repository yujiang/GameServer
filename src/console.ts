import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { StartedServers } from './start';
import type { LogLevel } from './config/log';

const help = `日志控制台：
loglist                          列出所有logger的名字和level
loglevel <logger名字> <级别>     按名字修改单个logger
log                              查看全局及全部服务的配置
log <目标> <级别> [类型]         立即修改日志级别
log reset [目标|all]             恢复启动配置，默认all
目标：global / all / gate / game:编号 / fight:编号
级别：debug / info / warn / error / off
类型：level / network / all（默认all）
例如：log all debug；log game:1 debug network；log global warn
help                             查看帮助
quit                             关闭本进程服务`;

/** CLI自动开启；程序调用可传入自己的输入输出流。EOF只关闭控制台，不停止服务。 */
export function startConsole(
    servers: StartedServers,
    input: Readable = process.stdin,
    output: Writable = process.stdout,
    shutdown: () => void = () => servers.stop(),
): Interface {
    if (servers.rl) return servers.rl;

    const rl = createInterface({
        input,
        output,
        terminal: Boolean('isTTY' in input && input.isTTY && 'isTTY' in output && output.isTTY),
        prompt: 'GameServer > ',
    });
    servers.rl = rl;
    let closed = false;
    const print = (text: string) => output.write(text + '\n');
    const list = () => {
        for (const state of servers.logs.configs()) {
            print(
                `${state.target.padEnd(12)} level=${state.effective.level.padEnd(5)} network=${state.effective.network.padEnd(5)} overrides=${JSON.stringify(state.overrides)}`,
            );
        }
    };
    rl.on('line', line => {
        if (closed) return;

        const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
        try {
            if (!command) return;

            switch (command) {
                case 'loglist':
                    if (args.length) throw new Error('loglist不需要参数');

                    for (const logger of servers.logs.list()) {
                        print(`${logger.name.padEnd(20)} ${logger.level}`);
                    }
                    break;
                case 'loglevel':
                    if (args.length !== 2) throw new Error('用法：loglevel <logger名字> <级别>');

                    servers.logs.setLevel(args[0], args[1] as LogLevel);
                    print('logger级别已生效。');
                    break;
                case 'log':
                    if (!args.length || (args.length === 1 && args[0] === 'list')) {
                        list();
                        break;
                    }
                    if (args[0] === 'reset') {
                        if (args.length > 2) throw new Error('用法：log reset [目标|all]');

                        servers.logs.reset(args[1] ?? 'all');
                    } else {
                        if (args.length < 2 || args.length > 3) {
                            throw new Error('用法：log <目标> <级别> [level|network|all]');
                        }

                        servers.logs.set(
                            args[0],
                            args[1] as LogLevel,
                            (args[2] ?? 'all') as 'level' | 'network' | 'all',
                        );
                    }
                    print('日志配置已生效（仅当前进程，不修改配置文件）。');
                    list();
                    break;
                case 'help':
                case '?':
                    if (args.length) throw new Error('help不需要参数');

                    print(help);
                    break;
                case 'quit':
                case 'exit':
                    if (args.length) throw new Error('quit不需要参数');

                    shutdown();
                    print('GameServer 已关闭。');
                    break;
                default:
                    throw new Error('未知指令，输入help查看帮助');
            }
        } catch (error) {
            print(error instanceof Error ? error.message : String(error));
        } finally {
            if (!closed) rl.prompt();
        }
    });
    rl.on('close', () => {
        closed = true;
        if (servers.rl === rl) servers.rl = undefined;
    });
    rl.on('SIGINT', shutdown);
    print(help);
    rl.prompt();
    return rl;
}

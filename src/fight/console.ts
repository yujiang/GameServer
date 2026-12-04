import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { FightLoopPC, FightLoopWest } from '@mosnpm/tb';
import type { FightUnit } from '@mosnpm/tb';
import type { BattleSession, FightServer } from './server';
import { errorText, integer } from './shared/protocol';

const help = `服务端指令：
  fights / list   查看当前所有战斗（运行fid、配置ID、来源ID、回合、等待输入）
  fight fid       查看一场战斗的详情和双方单位，例如 fight 1
  status          查看连接数、战斗数和当前规则
  help            查看帮助
  quit / exit     关闭服务端并清理战斗
这里的fid为运行编号，与FightMud发起战斗时使用的配置ID不同。`;

/** 本地管理终端只查询当前实例，关闭输入流不会停止网络服务。 */
export function startServerConsole(
    server: FightServer,
    shutdown: () => void,
    input: Readable = process.stdin,
    output: Writable = process.stdout,
    connectionCount: () => number = () => 0,
): Interface {
    const rl = createInterface({
        input,
        output,
        terminal: Boolean('isTTY' in input && input.isTTY && 'isTTY' in output && output.isTTY),
        prompt: 'FightServer > ',
    });
    let closed = false;
    const print = (line: string) => output.write(`${line}\n`);
    const unitsText = (units: FightUnit[]) =>
        units.map(unit => `${unit.getName()}(#${unit.uid})`).join('、') || '无';
    const fightName = (id: number) => server.catalog().fights.find(row => row.id === id)?.name ?? '';
    // 按循环模式查询真实等待状态，区分尚未启动、等待单位和正在执行。
    const waitingText = (session: BattleSession): string => {
        if (!session.task) return '尚未启动';

        const loop = session.loop;
        if (loop instanceof FightLoopPC) return loop.inputUnit ? unitsText([loop.inputUnit]) : '执行中';

        if (loop instanceof FightLoopWest) {
            const waiting = session.fight
                .getAllUnits()
                .filter(unit => unit.needInput() && unit.input == null);
            return loop.input > 0 ? unitsText(waiting) : '执行中';
        }

        return '自动普攻 / 接受即时技能';
    };

    const list = () => {
        print(`当前战斗：${server.sessions.size}场`);
        for (const session of server.sessions.values()) {
            const fight = session.fight;
            print(
                `fid=${fight.fid} 配置=${fight.xls.id} ${fightName(fight.xls.id)} 来源=${session.peer.id} 模式=${server.mode} 回合=${fight.turn} 等待=${waitingText(session)}`,
            );
        }
    };
    // 分发本地查询与退出命令，输入错误只打印提示，不影响正在运行的战斗。
    rl.on('line', line => {
        if (closed) return;

        const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
        try {
            if (!command) return;

            if (command === 'fight') {
                if (args.length !== 1) throw new Error('用法：fight 运行fid；输入fights查看当前战斗');

                const fid = integer(args[0], '运行fid');
                const session = [...server.sessions.values()].find(entry => entry.fight.fid === fid);
                if (!session) throw new Error(`当前没有运行中的战斗：${fid}`);

                const fight = session.fight;
                print(
                    `战斗 fid=${fid} 配置=${fight.xls.id} ${fightName(fight.xls.id)} 来源=${session.peer.id} 模式=${server.mode} 回合=${fight.turn} seed=${fight.seed}`,
                );
                print(`等待输入：${waitingText(session)}`);
                for (const side of [0, 1]) {
                    print(side === 0 ? '攻击方' : '防守方');
                    for (const unit of fight.getSide(side).units) {
                        const data = unit.getUnitMsg();
                        const point = data.point;
                        print(
                            `#${unit.uid} ${unit.getName()} 配置=${data.dataId} 位置=${data.pos} HP ${point.hp}/${point.hpMax} MP ${point.mp}/${point.mpMax}${data.dead ? ' [死亡]' : ''}`,
                        );
                    }
                }
            } else {
                if (args.length) throw new Error('此指令不需要参数，输入help查看帮助');

                switch (command) {
                    case 'fights':
                    case 'list':
                        list();
                        break;
                    case 'status':
                        print(
                            `连接数=${connectionCount()} 战斗数=${server.sessions.size} global=${server.globalId} 模式=${server.mode}`,
                        );
                        break;
                    case 'help':
                    case '?':
                        print(help);
                        break;
                    case 'quit':
                    case 'exit':
                        rl.close();
                        shutdown();
                        print('FightServer 已关闭。');
                        break;
                    default:
                        throw new Error('未知服务端指令，输入help查看帮助');
                }
            }
        } catch (error) {
            print(errorText(error));
        } finally {
            if (!closed) rl.prompt();
        }
    });
    rl.on('close', () => {
        closed = true;
    });
    rl.on('SIGINT', () => {
        rl.close();
        shutdown();
    });
    print(help);
    rl.prompt();
    return rl;
}

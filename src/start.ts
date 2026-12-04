import { GameData } from './GameData';
// 用于开启进程
// release: 线上我们一般gate一个进程，每个game一个进程
// dev: 这里我们为了方便测试，直接在一个进程里一个gate+多个game
// 但是必然是在同一台机器上，不能跨机器

import { readFile } from 'node:fs/promises';
import { setMsgNameFunc } from '@mosnpm/litesocket';
import { GateServer } from './gate/GateServer';
import { GameServer } from './game/GameServer';
import { getGameMsgName } from './MsgGame';
import { FightWorker } from './fight/FightWorker';
import { loadGlobalId } from './fight/config';
import { LogManager, validateLogConfig } from './config/log';
import type { Interface } from 'node:readline';
import { startConsole } from './console';
export { startConsole } from './console';
import type { LogConfig } from './config/log';

// config同时支持dev and release模式
export interface StartConfig {
    mode: 'dev' | 'release';
    log?: LogConfig; // 所有服务的日志默认配置
    gate: {
        open: boolean; // 是否开启gate
        portGame: number;
        portClient: number;
        portFight: number;
        log?: LogConfig; // Gate单独覆盖
    };
    games: { id: number; log?: LogConfig }[];
    fights?: { id: number; log?: LogConfig }[]; // 显式配置每个Fight，未提供时使用fightNum
    fightNum?: number; // fightServer的数量
    fightIdStart?: number; // 本进程战斗服的起始编号
    fightGlobalId?: number; // Game 和 Fight 共用的战斗规则
    FightServerNum?: number; // Game 可委托的战斗服总数，编号为1..N；省略时沿用本进程fightNum
}

export interface StartedServers {
    logs: LogManager;
    rl?: Interface;
    gate?: GateServer;
    games: GameServer[];
    fights: FightWorker[];
    /** Stops local game connections and the local gate. Safe to call repeatedly. */
    stop(): void;
}

function validateConfig(value: unknown): asserts value is StartConfig {
    const fail = (message: string): never => {
        throw new Error(`Invalid start config: ${message}`);
    };
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('expected an object');
    const config = value as StartConfig;
    if (config.mode !== 'dev' && config.mode !== 'release') fail('mode must be dev or release');
    if (!config.gate || typeof config.gate !== 'object' || typeof config.gate.open !== 'boolean') {
        fail('gate.open must be a boolean');
    }
    const { open, portGame, portClient } = config.gate;
    // GateServer reserves ports below 1000 for game connections. Port 0 is useful for local tests.
    if (!Number.isInteger(portGame) || portGame < (open ? 0 : 1) || portGame >= 1000) {
        fail('gate.portGame must be 1-999 (0 is allowed when starting a local gate)');
    }
    if (!Number.isInteger(portClient) || (portClient !== 0 && (portClient < 1000 || portClient > 65535))) {
        fail('gate.portClient must be 1000-65535 or 0');
    }
    validateLogConfig(config.log, 'log');
    validateLogConfig(config.gate.log, 'gate.log');
    if (config.fights !== undefined) {
        if (!Array.isArray(config.fights)) fail('fights must be an array');
        const fightIds = new Set<number>();
        for (const fight of config.fights) {
            if (!fight || !Number.isSafeInteger(fight.id) || fight.id <= 0 || fightIds.has(fight.id)) {
                fail('Fight ids must be unique positive integers');
            }
            fightIds.add(fight.id);
            validateLogConfig(fight.log, `fights[${fight.id}].log`);
        }
        config.fightNum = config.fights.length;
    }
    config.fightNum ??= 0;
    if (!Number.isSafeInteger(config.fightNum) || config.fightNum < 0) {
        fail('fightNum must be a non-negative integer');
    }
    if (
        config.fightIdStart !== undefined &&
        (!Number.isSafeInteger(config.fightIdStart) ||
            config.fightIdStart <= 0 ||
            !Number.isSafeInteger(config.fightIdStart + config.fightNum))
    ) {
        fail('invalid fightIdStart');
    }
    if (
        config.fightGlobalId !== undefined &&
        (!Number.isSafeInteger(config.fightGlobalId) || config.fightGlobalId < 0)
    ) {
        fail('invalid fightGlobalId');
    }
    if (
        config.FightServerNum !== undefined &&
        (!Number.isSafeInteger(config.FightServerNum) || config.FightServerNum < 0)
    ) {
        fail('FightServerNum must be a non-negative safe integer');
    }
    const portFight = config.gate.portFight;
    if (portFight !== undefined && (!Number.isInteger(portFight) || portFight < 0 || portFight > 65535)) {
        fail('invalid gate.portFight');
    }
    const ports = [portGame, portClient, portFight].filter(port => port !== undefined && port !== 0);
    if (new Set(ports).size !== ports.length) fail('gate ports must be different');
    if (!open && config.fightNum > 0 && !portFight) fail('Fight process requires gate.portFight');
    if (!Array.isArray(config.games)) fail('games must be an array');
    const ids = new Set<number>();
    for (const game of config.games) {
        if (!game || !Number.isSafeInteger(game.id) || game.id <= 0) {
            fail('each game.id must be a positive safe integer');
        }
        if (ids.has(game.id)) fail(`duplicate game.id: ${game.id}`);
        ids.add(game.id);
        validateLogConfig(game.log, `games[${game.id}].log`);
    }
    if (config.mode === 'dev' && !open) fail('dev mode must start a local gate');
    if (config.mode === 'release' && Number(open) + config.games.length + config.fightNum !== 1) {
        fail('release mode must start one gate, one game or one fight per process');
    }
}

/**
 * Reads a JSON configuration relative to the working directory and starts local servers.
 * Resolves after every game has registered with the gate. On failure, closes resources
 * created by this call before rejecting. The caller owns shutdown through stop().
 */
export async function start(configFile: string): Promise<StartedServers> {
    const config: unknown = JSON.parse(await readFile(configFile, 'utf8'));
    validateConfig(config);
    setMsgNameFunc(getGameMsgName);

    const logs = new LogManager(config.log);
    const servers: StartedServers = {
        logs,
        games: [],
        fights: [],
        stop() {
            servers.rl?.close();
            for (const fight of servers.fights) {
                fight.close();
            }
            for (const game of servers.games) {
                game.gate.destroy('server shutdown');
            }
            servers.gate?.close();
        },
    };
    try {
        // 先完成数据加载、校验与全局规则选择，再创建任何服务连接。
        const hasGameData = config.games.length > 0 || config.fightNum > 0;
        const globalId = hasGameData ? (config.fightGlobalId ?? loadGlobalId()) : undefined;
        if (hasGameData) GameData.init().useGlobal(globalId);
        let portGame = config.gate.portGame;
        let portFight = config.gate.portFight;
        if (config.gate.open) {
            logs.register('gate', config.gate.log);
            const gate = new GateServer(
                1,
                logs.logger('GateClients', 'gate', 'network'),
                logs.logger('GateGames', 'gate', 'network'),
                logs.logger('Gate', 'gate', 'level'),
                logs.logger('GateFights', 'gate', 'network'),
            );
            servers.gate = gate;
            const [listening, error] = await gate.start(
                portGame,
                {},
                config.gate.portClient,
                {},
                portFight ?? (config.fightNum ? 0 : undefined),
            );
            if (!listening) throw new Error(`Gate failed to start: ${String(error)}`);

            portGame = gate.games.io.port;
            portFight = gate.fights.io?.port;
            gate.clients.businessLogger.info(
                `Gate ready: game=${portGame}, client=${gate.clients.io.port}, fight=${portFight ?? 'off'}`,
            );
        }
        const fights: { id: number; log?: LogConfig }[] =
            config.fights ??
            Array.from({ length: config.fightNum }, (_, index) => ({
                id: (config.fightIdStart ?? 1) + index,
            }));
        for (const { id, log } of fights) {
            const target = `fight:${id}`;
            logs.register(target, log);
            const business = logs.logger(`Fight${id}`, target, 'level');
            const worker = new FightWorker(id, logs.logger(`Fight${id}:net`, target, 'network'), {
                globalId,
                logger: business,
            });
            servers.fights.push(worker);
            if (!(await worker.start(`ws://127.0.0.1:${portFight}`))) {
                throw new Error(`Fight ${id} failed to register`);
            }
            business.info(`registered with Gate port=${portFight}`);
        }
        const url = `ws://127.0.0.1:${portGame}`;
        const FightServerNum = config.FightServerNum ?? config.fightNum;
        for (const { id, log } of config.games) {
            const target = `game:${id}`;
            logs.register(target, log);
            const business = logs.logger(`Game${id}`, target, 'level');
            const game = new GameServer(
                id,
                logs.logger(`Game${id}:net`, target, 'network'),
                { checktimeout: true },
                {},
                { globalId, FightServerNum },
            );
            servers.games.push(game);
            if (!(await game.start(url))) {
                throw new Error(`Game ${id} failed to connect or register with ${url}`);
            }

            business.info(`registered with ${url}`);
        }
        return servers;
    } catch (error) {
        servers.stop();
        throw error;
    }
}

/**
dev:
node ./lib/start.js ./config/dev.json

release:
node ./lib/start.js ./config/gate.json
node ./lib/start.js ./config/game1.json
node ./lib/start.js ./config/game2.json
...
*/
if (require.main === module) {
    const configFile = process.argv[2];
    if (!configFile || process.argv.length !== 3) {
        console.error('Usage: node lib/start.js <config.json>');
        process.exitCode = 1;
    } else {
        start(configFile)
            .then(servers => {
                const shutdown = () => {
                    process.off('SIGINT', shutdown);
                    process.off('SIGTERM', shutdown);
                    servers.stop();
                    // Windows管道中readline关闭后仍可能保留stdin句柄。
                    process.stdin.destroy();
                };
                startConsole(servers, process.stdin, process.stdout, shutdown);
                process.on('SIGINT', shutdown);
                process.on('SIGTERM', shutdown);
            })
            .catch(error => {
                console.error('[start] Startup failed:', error);
                process.exitCode = 1;
            });
    }
}

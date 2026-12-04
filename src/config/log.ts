import type { LiteLogger } from '@mosnpm/litesocket';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'off';
export interface LogConfig {
    /** 应用日志级别，默认 info；off 关闭。 */
    level?: LogLevel;
    /** 网络协议日志级别，默认 warn；调试收发消息时设为 debug。 */
    network?: LogLevel;
}

const levels: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3, off: 4 };

export function validateLogConfig(value: unknown, location: string): asserts value is LogConfig {
    if (value === undefined) return;

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new Error(`Invalid start config: ${location} must be an object`);
    }
    for (const [key, level] of Object.entries(value)) {
        if (
            !['level', 'network'].includes(key) ||
            typeof level !== 'string' ||
            !Object.hasOwn(levels, level)
        ) {
            throw new Error(`Invalid start config: ${location}.${key} must be debug/info/warn/error/off`);
        }
    }
}

/** 全局默认先合并，再按字段应用单个服务的覆盖。 */
export function resolveLogConfig(global: LogConfig = {}, server: LogConfig = {}): Required<LogConfig> {
    const level = server.level ?? global.level ?? 'info';
    const network = server.network ?? global.network ?? (level === 'off' ? 'off' : 'warn');
    return { level, network };
}

export function createLogger(scope: string, level: LogLevel): LiteLogger {
    return buildLogger(scope, () => level);
}

/** 每次输出时再读取阈值，控制台调级后已有 logger 无需重建就能生效。 */
function buildLogger(scope: string, threshold: () => LogLevel): LiteLogger {
    const write = (
        severity: Exclude<LogLevel, 'off'>,
        method: 'debug' | 'info' | 'log' | 'warn' | 'error',
        args: unknown[],
    ) => {
        if (levels[severity] >= levels[threshold()]) console[method](`[${scope}]`, ...args);
    };
    return {
        debug: (...args) => write('debug', 'debug', args),
        info: (...args) => write('info', 'info', args),
        log: (...args) => write('info', 'log', args),
        warn: (...args) => write('warn', 'warn', args),
        error: (...args) => write('error', 'error', args),
    };
}

interface RegisteredLogger {
    name: string;
    target: string;
    channel: 'level' | 'network';
    logger: LiteLogger;
    override?: LogLevel;
}

/** 登记logger实例及其级别，不保存日志内容。 */
export class LogManager {
    private readonly loggers = new Map<string, RegisteredLogger>();

    private global: LogConfig;

    private readonly initialGlobal: LogConfig;

    private readonly servers = new Map<string, { current: LogConfig; initial: LogConfig }>();

    constructor(global: LogConfig = {}) {
        validateLogConfig(global, 'log');
        this.global = { ...global };
        this.initialGlobal = { ...global };
    }

    register(target: string, overrides: LogConfig = {}): void {
        if (target === 'global' || target === 'all' || this.servers.has(target)) {
            throw new Error(`重复日志目标：${target}`);
        }
        validateLogConfig(overrides, target);
        this.servers.set(target, { current: { ...overrides }, initial: { ...overrides } });
    }

    private server(target: string) {
        const server = this.servers.get(target);
        if (!server) throw new Error(`未知日志目标：${target}，输入log查看目标`);

        return server;
    }

    configs(): { target: string; effective: Required<LogConfig>; overrides: LogConfig }[] {
        return [
            { target: 'global', effective: resolveLogConfig(this.global), overrides: { ...this.global } },
            ...[...this.servers].map(([target, server]) => ({
                target,
                effective: resolveLogConfig(this.global, server.current),
                overrides: { ...server.current },
            })),
        ];
    }

    set(target: string, level: LogLevel, channel: 'level' | 'network' | 'all' = 'all'): void {
        validateLogConfig({ level }, 'log');
        if (!['level', 'network', 'all'].includes(channel)) {
            throw new Error('日志类型必须是level/network/all');
        }

        const patch: LogConfig = channel === 'all' ? { level, network: level } : { [channel]: level };
        if (target === 'global' || target === 'all') Object.assign(this.global, patch);
        else if (this.servers.has(target)) Object.assign(this.server(target).current, patch);
        else {
            this.setLevel(target, level);
            return;
        }

        // all显式覆盖各服务的已有覆盖；global只修改默认值，保留各服务覆盖。
        if (target === 'all') {
            for (const server of this.servers.values()) {
                Object.assign(server.current, patch);
            }
        }
        if (target !== 'global') {
            for (const entry of this.loggers.values()) {
                if (
                    (target === 'all' || entry.target === target) &&
                    (channel === 'all' || entry.channel === channel)
                ) {
                    entry.override = undefined;
                }
            }
        }
    }

    /** 恢复启动时的配置，并清除对应 logger 的临时覆盖；不修改配置文件。 */
    reset(target = 'all'): void {
        if (target === 'global' || target === 'all') this.global = { ...this.initialGlobal };
        else if (this.servers.has(target)) {
            const server = this.server(target);
            server.current = { ...server.initial };
        } else {
            this.named(target).override = undefined;
            return;
        }

        if (target === 'all') {
            for (const server of this.servers.values()) {
                server.current = { ...server.initial };
            }
        }
        if (target !== 'global') {
            for (const entry of this.loggers.values()) {
                if (target === 'all' || entry.target === target) entry.override = undefined;
            }
        }
    }

    private named(name: string): RegisteredLogger {
        const entry = this.loggers.get(name.toLowerCase());
        if (!entry) throw new Error(`未知日志目标或logger：${name}，输入loglist查看logger名字`);

        return entry;
    }

    /** 单个 logger 的临时覆盖优先，其次服务覆盖，最后全局默认。 */
    private effective(entry: RegisteredLogger): LogLevel {
        return (
            entry.override ?? resolveLogConfig(this.global, this.server(entry.target).current)[entry.channel]
        );
    }

    list(): { name: string; level: LogLevel; target: string; channel: 'level' | 'network' }[] {
        return [...this.loggers.values()].map(entry => ({
            name: entry.name,
            level: this.effective(entry),
            target: entry.target,
            channel: entry.channel,
        }));
    }

    setLevel(name: string, level: LogLevel): void {
        validateLogConfig({ level }, 'log');
        this.named(name).override = level;
    }

    /** 同名 logger 复用实例，并校验目标及通道一致，防止错误复用日志配置。 */
    logger(scope: string, target: string, channel: 'level' | 'network'): LiteLogger {
        this.server(target);
        const key = scope.toLowerCase();
        const existing = this.loggers.get(key);
        if (existing) {
            if (existing.target !== target || existing.channel !== channel) {
                throw new Error(`logger名字冲突：${scope}`);
            }
            return existing.logger;
        }

        const entry: RegisteredLogger = { name: scope, target, channel, logger: undefined };
        entry.logger = buildLogger(scope, () => this.effective(entry));
        this.loggers.set(key, entry);
        return entry.logger;
    }
}

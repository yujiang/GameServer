import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
import { errorText, integer } from './shared/protocol';
import { normalizeLongOptions } from './shared/args';

const defaultEnvFile = resolve(__dirname, '../../.env');

export function parseServerArgs(args: string[] = process.argv.slice(2)) {
    const normalized = normalizeLongOptions(args, ['global', 'port']);
    return parseArgs({
        args: normalized,
        options: {
            port: { type: 'string', short: 'p', default: '8080' },
            global: { type: 'string', short: 'g' },
            env: { type: 'string' },
            data: { type: 'string' },
            'action-ms': { type: 'string', default: '150' },
            help: { type: 'boolean', short: 'h' },
        },
    });
}

/** 启动参数 > 进程环境变量GLOBAL > .env中的GLOBAL > 默认371。 */
export function loadGlobalId(
    options: { global?: string; env?: string } = {},
    environment: NodeJS.ProcessEnv = process.env,
): number {
    const envFile = options.env === undefined ? defaultEnvFile : resolve(options.env);
    let fileEnv: ReturnType<typeof parseEnv> = {};
    try {
        fileEnv = parseEnv(readFileSync(envFile, 'utf8'));
    } catch (error) {
        if (options.env !== undefined || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
            throw new Error(`读取配置失败：${envFile}：${errorText(error)}`);
        }
    }
    return integer(options.global ?? environment.GLOBAL ?? fileEnv.GLOBAL ?? '371', 'global');
}

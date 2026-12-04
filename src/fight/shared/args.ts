/** 将已知的单横线长选项转为标准长选项，支持=value，保留--后的原始参数。 */
export function normalizeLongOptions(args: string[], names: readonly string[]): string[] {
    let positional = false;
    return args.map(arg => {
        if (positional) return arg;

        if (arg === '--') {
            positional = true;
            return arg;
        }

        const name = arg.slice(1).split('=')[0];
        return arg.startsWith('-') && names.includes(name) ? `-${arg}` : arg;
    });
}

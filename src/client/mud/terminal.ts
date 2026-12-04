import { createInterface } from 'node:readline';
import type { Interface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';

// 缓存管道输入：readline.question 会丢失两个提问之间已经到达的命令。
export class TerminalLines {
    private lines: string[];

    private closed: boolean;

    private rl: Interface;

    private pending: ((line: string | undefined) => void) | null = null;

    private output: Writable;

    private interactive: boolean;

    private prompt?: string;

    private seconds?: number;

    private commandHandler?: (line: string) => boolean;

    // 交互终端保留编辑能力，管道输入则缓存提前到达的命令，防止两次提示之间丢行。
    constructor(input: Readable, output: Writable) {
        this.lines = [];
        this.closed = false;
        this.output = output;
        this.interactive = Boolean('isTTY' in input && input.isTTY && 'isTTY' in output && output.isTTY);
        this.rl = createInterface({ input, output, terminal: this.interactive });
        this.rl.on('line', line => {
            if (this.commandHandler?.(line)) return;

            if (this.pending) {
                const resolve = this.pending;
                this.pending = null;
                resolve(line);
            } else this.lines.push(line);
        });
        this.rl.on('close', () => {
            this.closed = true;
            this.interrupt();
        });
    }

    // 先取缓存命令，再等待下一行；输入流已结束时返回undefined供上层退出。
    read(prompt: string): Promise<string | undefined> {
        this.prompt = prompt;
        this.showPrompt();
        while (this.lines.length) {
            const line = this.lines.shift()!;
            if (!this.commandHandler?.(line)) return Promise.resolve(line);
        }

        if (this.closed) return Promise.resolve(undefined);

        return new Promise<string | undefined>(resolve => {
            this.pending = resolve;
        });
    }

    // 通用命令独立于战斗输入窗口处理，不消耗当前等待的行动。
    setCommandHandler(handler: (line: string) => boolean): void {
        this.commandHandler = handler;
    }

    // 将剩余秒数放到提示前，交互刷新时保留用户已输入的文字和光标。
    private showPrompt(): void {
        const prompt = `${this.seconds === undefined ? '' : `[剩余 ${this.seconds} 秒] `}${this.prompt ?? ''}`;
        if (this.interactive) {
            this.rl.setPrompt(prompt);
            this.rl.prompt(true);
        } else this.output.write(prompt);
    }

    // 交互终端原地刷新倒计时，管道或日志输出则逐行记录剩余时间。
    setCountdown(seconds: number | undefined): void {
        this.seconds = seconds;
        if (this.pending && this.interactive) this.showPrompt();
        else if (seconds !== undefined && !this.interactive) {
            this.output.write(`西游输入剩余 ${seconds} 秒\n`);
        }
    }

    // 窗口失效时清掉未提交文字并解除当前等待，防止旧指令带入下一回合。
    interrupt() {
        if (this.pending && this.interactive) this.rl.write(null, { ctrl: true, name: 'u' });
        this.pending?.(undefined);
        this.pending = null;
        this.prompt = undefined;
    }

    close() {
        this.lines.length = 0;
        this.rl.close();
        this.interrupt();
    }
}

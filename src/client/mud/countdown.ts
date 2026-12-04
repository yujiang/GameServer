import type { InputWindow } from '../../fight/shared/protocol';

/** 仅负责显示，输入是否超时仍由服务端判断。使用剩余时长，避免两端系统时钟差异。 */
export class WestCountdown {
    private timer?: ReturnType<typeof setInterval>;

    private lastSeconds?: number;

    private deadline = 0;

    private show: (seconds: number | undefined) => void;

    private now: () => number;

    constructor(show: (seconds: number | undefined) => void, now: () => number = () => performance.now()) {
        this.show = show;
        this.now = now;
    }

    // 根据服务端剩余时长更新本地截止点，非西游或没有待输入单位时立即清除。
    update(window: InputWindow): void {
        if (window.mode !== 'west' || !window.units.length || window.remainingMs === undefined) {
            this.stop();
            return;
        }

        clearInterval(this.timer);
        this.deadline = this.now() + Math.max(0, window.remainingMs);
        this.tick();
        if (this.lastSeconds !== 0) {
            this.timer = setInterval(() => this.tick(), 100);
            this.timer.unref();
        }
    }

    // 剩余秒数变化时才刷新显示，归零后停止定时器，实际超时仍以服务端为准。
    private tick(): void {
        const seconds = Math.max(0, Math.ceil((this.deadline - this.now()) / 1000));
        if (seconds !== this.lastSeconds) {
            this.lastSeconds = seconds;
            this.show(seconds);
        }
        if (seconds === 0) {
            clearInterval(this.timer);
            this.timer = undefined;
        }
    }

    // 释放定时器并通知终端移除倒计时，可在结束、断线和退出时重复调用。
    stop(): void {
        clearInterval(this.timer);
        this.timer = undefined;
        if (this.lastSeconds !== undefined) this.show(undefined);
        this.lastSeconds = undefined;
    }
}

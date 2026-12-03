import { strict as assert } from 'node:assert';
import { setTimeout as delay } from 'node:timers/promises';

const waitTimeout = 3000;

export async function within<T>(promise: Promise<T>, description: string, timeout = waitTimeout): Promise<T> {
    let timer: ReturnType<typeof setTimeout>;
    try {
        return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
                timer = setTimeout(() => reject(new Error(`Timed out: ${description}`)), timeout);
            }),
        ]);
    } finally {
        clearTimeout(timer);
    }
}

export async function waitUntil(predicate: () => boolean, description: string): Promise<void> {
    const deadline = performance.now() + waitTimeout;
    while (!predicate()) {
        assert(performance.now() < deadline, `Timed out: ${description}`);
        await delay(5);
    }
}

export function deferred<Result>() {
    let resolve: (result: Result) => void;
    const promise = new Promise<Result>(resolver => { resolve = resolver; });
    return { promise, resolve };
}

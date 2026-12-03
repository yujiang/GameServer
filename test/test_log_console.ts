import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { spawn } from 'node:child_process';
import { LogManager } from '../src/config/log';
import { start, startConsole } from '../src/start';
import { within } from './helpers';

const config = {
    mode: 'dev', log: { level: 'error', network: 'off' },
    gate: { open: true, portGame: 0, portClient: 0, portFight: 0 },
    games: [{ id: 11 }], fightNum: 0, fightGlobalId: 1,
};

test('已创建的logger实时响应全局与服务覆盖', context => {
    const printed: unknown[][] = [];
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
        context.mock.method(console, method, (...args: unknown[]) => { printed.push(args); });
    }
    const logs = new LogManager({ level: 'warn', network: 'off' });
    logs.register('game:1', { network: 'off' });
    const wire = logs.logger('Game1:net', 'game:1', 'network');
    wire.debug('hidden-first');
    assert.equal(printed.length, 0);
    logs.set('global', 'debug');
    wire.debug('still-hidden-by-override');
    assert.equal(printed.length, 0);
    logs.set('game:1', 'debug', 'network');
    wire.debug('visible-without-recreating');
    assert.equal(printed[0][1], 'visible-without-recreating');
    logs.reset('game:1');
    wire.debug('hidden-again');
    assert.equal(printed.length, 1);
    const previous = logs.configs();
    assert.throws(() => logs.set('missing', 'info'), /未知日志目标或logger/);
    assert.throws(() => logs.set('all', 'invalid' as 'info'), /Invalid start config/);
    assert.deepEqual(logs.configs(), previous);
    logs.set('all', 'info');
    wire.info('all-overrides-server');
    assert.equal(printed[1][1], 'all-overrides-server');
    logs.reset();
    assert.deepEqual(logs.configs().map(state => state.effective), [{ level: 'warn', network: 'off' }, { level: 'warn', network: 'off' }]);
});

test('readline查看配置、动态修改、恢复配置与EOF/quit生命周期', async context => {
    const printed: unknown[][] = [];
    for (const method of ['debug', 'info', 'log', 'warn', 'error'] as const) {
        context.mock.method(console, method, (...args: unknown[]) => { printed.push(args); });
    }
    const directory = await mkdtemp(join(tmpdir(), 'game-log-console-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'config.json');
    const original = JSON.stringify(config);
    await writeFile(file, original);
    const servers = await start(file);
    context.after(() => servers.stop());
    const input = new PassThrough();
    context.after(() => input.destroy());
    let text = '';
    const output = new Writable({ write(chunk, _encoding, callback) { text += chunk; callback(); } });
    const logger = servers.games[0].gate.logger;
    const connection = servers.games[0].gate.socket;
    logger.debug('suppressed-before');
    const rl = startConsole(servers, input, output);
    assert.equal(servers.rl, rl);
    input.write('loglist\nlog\nlog game:11 debug network\n');
    assert.match(text, /game:11/);
    assert.match(text, /Game11:net\s+off/);
    assert(!printed.some(args => args[1] === 'suppressed-before'));
    logger.debug('visible-after-change');
    assert(printed.some(args => args[1] === 'visible-after-change'));
    input.write('log global off\n');
    logger.debug('override-survives');
    assert(printed.some(args => args[1] === 'override-survives'));
    input.write('log reset game:11\n');
    logger.debug('hidden-after-reset');
    assert(!printed.some(args => args[1] === 'hidden-after-reset'));
    const previous = servers.logs.configs();
    input.write('log missing debug\nlog all wrong\nlogs wrong\n');
    assert.deepEqual(servers.logs.configs(), previous);
    assert.match(text, /未知日志目标/);
    input.write('loglevel Game11:net debug\n');
    logger.debug('named-logger-enabled');
    assert(printed.some(args => args[1] === 'named-logger-enabled'));
    assert.equal(servers.logs.list().find(entry => entry.name === 'Game11:net').level, 'debug');
    assert.equal(servers.logs.list().find(entry => entry.name === 'GateGames').level, 'off');
    input.write('log all debug\n');
    logger.debug('all-enabled');
    assert(printed.some(args => args[1] === 'all-enabled'));
    input.write('log reset\n');
    assert.equal(servers.logs.configs().find(state => state.target === 'game:11').effective.network, 'off');
    assert.equal(servers.games[0].gate.socket, connection);
    assert.equal(await readFile(file, 'utf8'), original);
    const closed = once(rl, 'close');
    input.end();
    await closed;
    assert.equal(servers.rl, undefined);
    assert(servers.gate.clients.io, 'EOF must leave servers running');
    const nextInput = new PassThrough();
    context.after(() => nextInput.destroy());
    startConsole(servers, nextInput, output);
    nextInput.write('quit\n');
    assert.match(text, /GameServer 已关闭/);
    assert.equal(servers.rl, undefined);
    assert.equal(servers.gate.clients.io, undefined);
    assert.equal(servers.games[0].gate.socket, undefined);
});

test('真实start命令行支持管道日志命令并通过quit正常退出', { timeout: 10000 }, async context => {
    const directory = await mkdtemp(join(tmpdir(), 'game-log-cli-'));
    context.after(() => rm(directory, { recursive: true, force: true }));
    const file = join(directory, 'config.json');
    await writeFile(file, JSON.stringify(config));
    const child = spawn(process.execPath, [require.resolve('../src/start'), file], {
        windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    });
    context.after(() => { if (child.exitCode === null) child.kill(); });
    let output = '', errors = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.on('data', chunk => { errors += chunk; });
    const closed = once(child, 'close');
    child.stdin.end('loglist\nloglevel Game11:net debug\nlog\nlog all debug\nquit\n');
    const [code] = await within(closed, 'CLI console quit', 8000);
    assert.equal(code, 0, errors);
    assert.match(output, /game:11/);
    assert.match(output, /日志配置已生效/);
    assert.match(output, /GameServer 已关闭/);
});

test('LogManager登记真实logger，按名字调级不影响同服务的其他logger', context => {
    context.mock.method(console, 'debug', () => {});
    const logs = new LogManager({ level: 'info', network: 'warn' });
    logs.register('gate');
    const clients = logs.logger('GateClients', 'gate', 'network');
    const games = logs.logger('GateGames', 'gate', 'network');
    assert.equal(logs.logger('gateclients', 'gate', 'network'), clients);
    assert.deepEqual(logs.list().map(({ name, level }) => ({ name, level })), [
        { name: 'GateClients', level: 'warn' }, { name: 'GateGames', level: 'warn' },
    ]);
    logs.setLevel('GateClients', 'debug');
    assert.deepEqual(logs.list().map(entry => entry.level), ['debug', 'warn']);
    logs.set('global', 'error', 'network');
    assert.deepEqual(logs.list().map(entry => entry.level), ['debug', 'error']);
    logs.reset('gateclients');
    assert.deepEqual(logs.list().map(entry => entry.level), ['error', 'error']);
    logs.setLevel('GateGames', 'off');
    logs.set('all', 'info');
    assert.deepEqual(logs.list().map(entry => entry.level), ['info', 'info']);
    logs.reset();
    assert.deepEqual(logs.list().map(entry => entry.level), ['warn', 'warn']);
    assert.equal(logs.logger('GateGames', 'gate', 'network'), games);
    assert.throws(() => logs.logger('GateGames', 'gate', 'level'), /名字冲突/);
});

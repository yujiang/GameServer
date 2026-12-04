import { GameData } from '../GameData';
import { FightMsgEnum, MsgClientEnum } from '../MsgGame';
import { GameClient } from './GameClient';
import { setTimeout as delay } from 'node:timers/promises';
import { EventEmitter, once } from 'node:events';
import type { Readable, Writable } from 'node:stream';
import { createSliceLogger } from '@mosnpm/litesocket';
import { setFightGlobalData, FightClient, FightCmdEnum, FightRecord } from '@mosnpm/tb';
import type { AllDatas, fightMsg } from '@mosnpm/tb';
import { OK, errorText, integer } from '../fight/shared/protocol';
import type {
    BattleCatalog,
    BattleFinished,
    BattleHint,
    InputCommand,
    InputWindow,
    RenderRequest,
    RpcArguments,
    RpcResponses,
    WaitingUnit,
} from '../fight/shared/protocol';
import {
    help,
    lobbyHelp,
    parseCommand,
    parseFightCommand,
    parseChatCommand,
    isFightCommand,
} from './mud/commands';
import { parseRecordCommand } from './mud/record-command';
import { WestCountdown } from './mud/countdown';
import { TerminalLines } from './mud/terminal';
import { stateText } from './mud/state';
import { MudReport } from './mud/report';
export { stateText } from './mud/state';

export interface MudOptions {
    gameId?: number;
    playerId?: number;
    url?: string;
    dataDir?: string;
    lineMs?: number | string;
    auto?: boolean;
    list?: boolean;
    color?: boolean;
}

interface BattleAction {
    uid: number;
    input: InputCommand;
}

/** 入口只创建一次连接；大厅和每场战斗在同一个客户端实例中顺序运行。 */
export async function runMud(
    options: MudOptions = {},
    input: Readable = process.stdin,
    output: Writable = process.stdout,
): Promise<number> {
    return new MudClient(options, input, output).run();
}

export class MudClient {
    private readonly options: MudOptions;

    private readonly output: Writable;

    private readonly tables: AllDatas;

    private readonly lineMs: number;

    readonly io: GameClient;

    private readonly report: MudReport;

    private readonly terminal?: TerminalLines;

    private readonly countdown: WestCountdown;

    private readonly state = new FightClient();

    private readonly events = new EventEmitter();

    private readonly lastInputs = new Map<number, InputCommand>();

    /** 聊天不阻塞战斗输入；退出大厅后等待在途请求完成，避免紧接 quit 丢消息。 */
    private readonly chats = new Set<Promise<void>>();

    private readonly rendering = new AbortController();

    /** 描写串行播放队列；输入和渲染确认等待它，网络接收仍可继续更新本地状态。 */
    private render = Promise.resolve();

    private window?: InputWindow;

    private finished?: BattleFinished;

    private disconnected?: string;

    private fid?: number;

    private shownStateTurn = 0;

    /** 创建 RPC 回包前允许接收首批战斗事件，防止初始化消息提前到达而被丢弃。 */
    private starting = false;

    private exiting = false;

    private leaving = false;

    private map: readonly [number, number] = [3, 3];

    // 准备配置、连接、终端和文字表现，并把服务端通知接入本地状态。
    constructor(options: MudOptions, input: Readable, output: Writable) {
        this.options = options;
        this.output = output;
        this.tables = GameData.init(options.dataDir).tables;
        this.lineMs = integer(options.lineMs ?? 200, 'lineMs');
        this.io = new GameClient('FightMud', createSliceLogger(), {
            checktimeout: true,
            checkIntervalMs: 50,
        });
        this.terminal = options.list ? undefined : new TerminalLines(input, output);
        this.countdown = new WestCountdown(seconds => this.terminal?.setCountdown(seconds));
        this.report = new MudReport(
            line => this.write(line),
            options.color ?? Boolean('isTTY' in output && output.isTTY),
            { xlsCharacter: this.tables.character },
        );
        this.bindMessages();
    }

    /** 连接 → 读取服务端配置 → 运行大厅 → 退出清理。 */
    async run(): Promise<number> {
        process.on('SIGINT', this.stop);
        try {
            await this.connect();
            this.terminal?.setCommandHandler(line => this.handleChat(line));
            const catalog = await this.rpc(FightMsgEnum.Catalog);
            if (this.options.list) {
                this.showCatalog(catalog);
                return 0;
            }

            this.loadGlobal(catalog);
            await this.runLobby(catalog);
            await Promise.all(this.chats);
            if (this.disconnected && this.disconnected !== '已退出') throw new Error(this.disconnected);

            this.print('已退出 FightMud。');
            return 0;
        } finally {
            this.close();
        }
    }

    // 等待连接和协议握手完成，后续断线则中断当前输入与等待。
    private async connect(): Promise<void> {
        const [connected, reason] = await this.io.connectServer(
            this.options.url ?? 'ws://127.0.0.1:2000',
            reason => {
                this.onDisconnect(`连接断开：${reason}`);
            },
        );
        if (!connected) throw new Error(`连接失败：${reason}`);

        const login = await this.io.login();
        if (login[0] !== OK) throw new Error(`登录失败：${login[1]}`);

        const entered = await this.io.enterGame(this.options.gameId ?? 1, this.options.playerId ?? 1);
        if (entered[0] !== OK) throw new Error(`进入Game失败：${entered[1]}`);
    }

    // 统一发送带类型的RPC请求，将服务端非成功返回转换成可显示的异常。
    private async rpc<K extends keyof RpcArguments>(
        message: K,
        ...args: RpcArguments[K]
    ): Promise<RpcResponses[K]> {
        const [code, result] = await this.io.asendCallback(message, ...args);
        if (code !== OK) throw new Error(typeof result === 'string' ? result : `请求失败：${code}`);

        return result as RpcResponses[K];
    }

    // 分别接收战斗增量、输入窗口、单人提示和结束通知，只处理当前战斗。
    private bindMessages(): void {
        this.io.onMessage(MsgClientEnum.c_kicked, (reason: string) => {
            this.print(reason);
            this.onDisconnect(reason);
        });
        this.io.onMessage(MsgClientEnum.c_chat, (id: number, message: string) =>
            this.print(`[私聊] ${id}：${message}`),
        );
        this.io.onBroadcast(MsgClientEnum.bc_chat, (id: number, message: string) =>
            this.print(`[公聊] ${id}：${message}`),
        );
        this.io.onMessage(FightMsgEnum.Battle, (fid: number, msgs: fightMsg[]) => {
            // 顶号快照可先于进入 Game 的回包到达；先认领 fid，后续输入/描写消息才能正常接收。
            const resuming = this.fid === undefined && !this.starting &&
                msgs.some(msg => msg[0] === 'start' && msg[1] === fid) &&
                [0, 1].every(side => msgs.some(msg => msg[0] === 'side' && msg[1] === side));
            if (resuming && !this.options.list && !this.disconnected && !this.exiting) {
                this.resetBattle();
                this.fid = fid;
                this.print(`已接续战斗 #${fid}。`);
                this.terminal?.interrupt();
            }

            if (!this.accepts(fid)) return;

            this.onBattleMessages(msgs);
            if (resuming && this.fid === fid) this.showState();
        });
        this.io.onMessage(FightMsgEnum.Waiting, (window: InputWindow) => this.onWaiting(window));
        this.io.onMessage(FightMsgEnum.Hint, (hint: BattleHint) => {
            if (this.accepts(hint.fid)) this.write(`#${hint.uid}：${hint.message}`);
        });
        this.io.onMessage(FightMsgEnum.Finished, (result: BattleFinished) => this.onFinished(result));
        this.io.onMessage(FightMsgEnum.Draw, (request: RenderRequest) => this.onDraw(request));
    }

    // 聊天直接走Game，不等待描写，也不占用或提交战斗行动。
    private handleChat(line: string): boolean {
        try {
            const command = parseChatCommand(line);
            if (!command) return false;

            const request =
                command.playerId === undefined
                    ? this.io.asendCallback(MsgClientEnum.game_bcchat, command.message)
                    : this.io.asendCallback(MsgClientEnum.game_chat, command.playerId, command.message);
            const pending = request
                .then(([code, reason]) => {
                    if (code !== OK) this.print(`聊天失败：${typeof reason === 'string' ? reason : code}`);
                })
                .catch(error => this.print(`聊天失败：${errorText(error)}`))
                .finally(() => this.chats.delete(pending));
            this.chats.add(pending);
        } catch (error) {
            this.print(errorText(error));
        }
        return true;
    }

    // 每回合的两条行动条到齐后保存战况快照，按描写顺序整块输出。
    private onBattleMessages(msgs: fightMsg[]): void {
        this.state.onMsg(msgs);
        this.report.onMsg(msgs);
        if (
            this.state.turn > 0 &&
            this.state.turn !== this.shownStateTurn &&
            msgs.some(msg => msg[0] === 'sortNext')
        ) {
            this.shownStateTurn = this.state.turn;
            const text = this.formatState();
            this.render = this.render.then(() => {
                if (!this.rendering.signal.aborted) this.print(text);
            });
        }
    }

    // 确认消息到达前的描写队列全部播放完；独立处理，避免与输入RPC互相等待。
    private onDraw(request: RenderRequest): void {
        if (!this.accepts(request.fid)) return;

        void this.render.then(() => {
            if (this.accepts(request.fid) && !this.disconnected && !this.rendering.signal.aborted) {
                this.io.sendMsg(FightMsgEnum.Rendered, request);
            }
        });
    }

    // 开战请求返回前也允许接收初始化消息，其他时候只接受当前fid。
    private accepts(fid: number): boolean {
        return this.fid === fid || (this.starting && this.fid === undefined);
    }

    // 更新输入窗口和倒计时，窗口过期或收齐指令时打断旧提示并唤醒主循环。
    private onWaiting(window: InputWindow): void {
        if (!this.accepts(window.fid)) return;

        const previous = this.window;
        this.window = window;
        this.countdown.update(window);
        if (previous && (previous.requestId !== window.requestId || !window.units.length)) {
            this.terminal?.interrupt();
        }
        this.events.emit('change');
    }

    // 记录结束结果，停止倒计时并唤醒正在等输入或等消息的流程。
    private onFinished(result: BattleFinished): void {
        if (!this.accepts(result.fid)) return;

        this.finished = result;
        this.countdown.stop();
        this.terminal?.interrupt();
        this.events.emit('change');
    }

    // 使用服务端选定的全局规则，缺少对应客户端配置时立即报错。
    private loadGlobal(catalog: BattleCatalog): void {
        const global = this.tables.fight_global[catalog.globalId];
        if (!global) throw new Error(`客户端缺少服务端使用的fight_global：${catalog.globalId}`);

        setFightGlobalData(global);
        this.print(`已连接 FightServer global=${catalog.globalId} mode=${catalog.mode}`);
    }

    private showCatalog(catalog: BattleCatalog): void {
        this.print(`服务端 global=${catalog.globalId} mode=${catalog.mode}`);
        catalog.fights.forEach(row =>
            this.print(
                `战斗 ${row.id} ${row.name} 攻方:${row.aSide ?? '需指定'} 守方:${row.dSide ?? '需指定'}`,
            ),
        );
        catalog.sides.forEach(row => this.print(`队伍 ${row.id} ${row.name} (${row.type})`));
    }

    /** 大厅处理查询和开战；收到顶号快照后，直接进入原战斗的输入循环。 */
    private async runLobby(catalog: BattleCatalog): Promise<void> {
        this.print(lobbyHelp);
        while (!this.disconnected && !this.exiting) {
            if (this.fid !== undefined) {
                await this.runBattle();
                continue;
            }

            const line = await this.terminal!.read('FightMud > ');
            // 快照会打断大厅读行；此时 undefined 表示切换战斗，不是退出命令。
            if (this.fid !== undefined) continue;

            if (this.disconnected || this.isQuit(line)) break;
            const command = line!.trim().toLowerCase();
            if (!command) continue;

            if (['help', '?', '帮助'].includes(command)) {
                this.print(lobbyHelp);
                continue;
            }
            if (['list', '列表'].includes(command)) {
                this.showCatalog(catalog);
                continue;
            }
            try {
                if (command.split(/\s+/)[0] === 'init_fight') {
                    const args = command.split(/\s+/);
                    if (args.length !== 2) throw new Error('用法：init_fight 玩家模板ID');

                    const [code, reason] = await this.io.initFightData(integer(args[1], '玩家模板ID'));
                    if (code !== OK) throw new Error(String(reason));

                    this.print('战斗数据已初始化：' + args[1]);
                    continue;
                }
                const request = parseRecordCommand(command);
                if (request) {
                    if (request.command === 'rlist' || request.command === 'toplist') {
                        const files = await this.rpc(
                            request.command === 'toplist' ? FightMsgEnum.TopList : FightMsgEnum.RecordList,
                            request.fightId,
                        );
                        this.print(files.join('\n') || '暂无录像');
                    } else {
                        await this.playRecord(
                            request.fightId,
                            request.index!,
                            request.command === 'toprecord',
                        );
                    }
                    continue;
                }
            } catch (error) {
                this.print(errorText(error));
                continue;
            }
            if (!isFightCommand(command.split(/\s+/)[0])) {
                this.print('未知大厅指令，请输入 fight[f] 战斗ID，或输入help查看帮助');
                continue;
            }
            try {
                await this.startBattle(line!);
            } catch (error) {
                this.print(errorText(error));
                continue;
            }
            await this.runBattle();
        }
    }

    // 拿到完整文件后先升级，再按原广播批次播放；回放无需输入或服务端绘制确认。
    private async playRecord(fightId: number, index: number, top = false): Promise<void> {
        const record = FightRecord.upgrade(
            await this.rpc(top ? FightMsgEnum.TopRecord : FightMsgEnum.Record, fightId, index),
        );
        const global = this.tables.fight_global[record.globalId];
        if (!global) throw new Error('客户端缺少录像使用的fight_global：' + record.globalId);

        this.resetBattle();
        setFightGlobalData(global);
        this.map = record.map;
        this.print('播放录像 ' + (top ? 'top/' : '') + 'f' + fightId + '_' + index + '.json');
        try {
            for (const batch of record.messages) {
                if (this.disconnected || this.exiting) break;
                this.onBattleMessages(batch);
                await this.render;
            }
            if (!this.disconnected) this.print('录像播放结束。');
        } finally {
            this.resetBattle();
            // 下一场实时战斗仍使用当前服务端规则。
            const catalog = this.disconnected ? undefined : await this.rpc(FightMsgEnum.Catalog);
            if (catalog) this.loadGlobal(catalog);
        }
    }

    // 清空上一场状态后请求开战，starting期间允许初始化消息先于RPC结果到达。
    private async startBattle(line: string): Promise<void> {
        const fightId = parseFightCommand(line);
        this.resetBattle();
        this.starting = true;
        try {
            const [code, response] = await this.io.startFight(fightId);
            if (code !== OK) throw new Error(String(response));

            const started = response as RpcResponses[FightMsgEnum.Start];
            this.fid = started.fid;
            this.map = started.map ?? [3, 3];
            this.print(
                `战斗${started.fightId} #${started.fid} 玩家 vs 队伍${started.dside} mode=${started.mode}`,
            );
            if (!this.options.auto) this.print(help);
        } finally {
            this.starting = false;
        }
    }

    /** 等待输入窗口 → 读取命令 → 提交；只在服务端通知后推进本地状态。 */
    private async runBattle(): Promise<void> {
        while (!this.finished && !this.disconnected && !this.leaving) {
            const window = await this.waitForInputWindow();
            if (!window) break;
            try {
                const action = await this.readBattleAction(window);
                if (action) await this.submitAction(window, action);
            } catch (error) {
                this.print(errorText(error));
                if (this.options.auto) throw error;
            }
        }

        await this.finishBattle();
    }

    // 等可操作窗口和描写播放完成，再检查是否已超时或结束，避免使用旧窗口。
    private async waitForInputWindow(): Promise<InputWindow | undefined> {
        while (!this.finished && !this.disconnected) {
            if (!this.window?.units.length || (this.options.auto && this.window.mode === 'yanyu')) {
                await once(this.events, 'change');
                continue;
            }
            await this.render;
            if (this.finished || this.disconnected) return;

            // 描写播放期间可能已超时，重新检查当前窗口。
            if (this.window?.units.length) return this.window;
        }
    }

    // 读取自动或手动行动，先处理退出和查询，再解析仍然有效的战斗指令。
    private async readBattleAction(window: InputWindow): Promise<BattleAction | undefined> {
        const unit = window.units[0];
        if (this.options.auto) return { uid: unit.uid, input: { cmd: FightCmdEnum.attack } };

        this.showSkills([unit]);
        const prompt =
            window.mode === 'yanyu'
                ? '即时指令 [单位UID s 技能ID 目标UID] > '
                : `${unit.name} #${unit.uid} 指令 > `;
        const line = await this.terminal!.read(prompt);
        if (this.finished || this.disconnected) return;

        if (this.window?.requestId !== window.requestId || !this.window.units.length) return;

        if (this.isQuit(line)) {
            await this.leaveBattle(true);
            return;
        }

        const command = line!.trim();
        if (['leave', '返回'].includes(command.toLowerCase())) {
            await this.leaveBattle(false);
            return;
        }

        if (this.handleBattleQuery(command, unit)) return;

        return this.parseBattleAction(window, command);
    }

    // 处理帮助、战况、技能和宠物查询；返回true表示无需提交行动。
    private handleBattleQuery(line: string, unit: WaitingUnit): boolean {
        if (['help', '?', '帮助'].includes(line)) {
            this.print(help);
            return true;
        }

        if (['show', 'status', '状态'].includes(line)) {
            this.showState();
            return true;
        }

        if (['skills', '技能'].includes(line)) {
            this.showSkills(this.window!.units, true);
            return true;
        }

        if (['summons', '宠物'].includes(line)) {
            this.print(`备用宠物：${unit.summons.map(pet => `${pet.id} ${pet.name}`).join('；') || '无'}`);
            return true;
        }

        return false;
    }

    private showSkills(units: WaitingUnit[], withName = false): void {
        for (const unit of units) {
            const prefix = withName ? `#${unit.uid} ${unit.name}：` : '技能：';
            const skills = unit.skills
                .map(skill => `${skill.id} ${skill.name} CD:${skill.cd} 费用:${JSON.stringify(skill.cost)}`)
                .join('；');
            this.print(prefix + (skills || '无'));
        }
    }

    // 战况整块输出，地图尺寸来自服务端，宽度和红蓝条颜色按当前终端适配。
    private showState(): void {
        this.print(this.formatState());
    }

    private formatState(): string {
        const columns =
            'columns' in this.output && typeof this.output.columns === 'number' ? this.output.columns : 132;
        const color = this.options.color ?? Boolean('isTTY' in this.output && this.output.isTTY);
        return stateText(this.state, { map: this.map, columns, color });
    }

    // 烟雨先指定施放单位，其他模式使用当前单位；q复用该单位上次成功指令。
    private parseBattleAction(window: InputWindow, line: string): BattleAction {
        let unit = window.units[0];
        if (window.mode === 'yanyu') {
            const [uid, ...parts] = line.split(/\s+/);
            const selected = window.units.find(member => member.uid === integer(uid, '单位UID'));
            if (!selected) throw new Error('只能操作当前玩家队单位');

            unit = selected;
            line = parts.join(' ');
        }
        const input = line === 'prev' ? this.lastInputs.get(unit.uid) : parseCommand(line);
        if (!input) throw new Error('该单位没有可重复的指令');

        return { uid: unit.uid, input };
    }

    // 携带窗口和回合信息提交行动，只有服务端接受后才更新重复指令记录。
    private async submitAction(window: InputWindow, action: BattleAction): Promise<void> {
        await this.rpc(FightMsgEnum.Input, {
            fid: window.fid,
            requestId: window.requestId,
            turn: window.turn,
            ...action,
        });
        this.lastInputs.set(action.uid, { ...action.input });
    }

    // 请求服务端取消本场，区分返回大厅和退出整个客户端两种意图。
    private async leaveBattle(exit: boolean): Promise<void> {
        if (exit) this.exiting = true;
        await this.rpc(FightMsgEnum.Stop);
        this.leaving = true;
        if (exit) this.print('已退出本场战斗。');
    }

    // 等描写输出完再显示结果，清空本场状态后决定是否提示返回大厅。
    private async finishBattle(): Promise<void> {
        await this.render;
        if (this.finished?.error) this.print(`战斗异常：${this.finished.error}`);
        if (this.finished?.cancelled) this.print(this.finished.reason ?? '战斗已取消');
        else if (this.finished) this.print(`战斗结束，共${this.finished.turn}回合。`);
        this.resetBattle();
        if (!this.exiting && !this.disconnected) this.print('已返回大厅。输入 fight 战斗ID 可再次进入战斗。');
    }

    // 清除本场窗口、结果、倒计时和重复指令，保留网络连接供下一场使用。
    private resetBattle(): void {
        this.shownStateTurn = 0;
        this.countdown.stop();
        this.window = undefined;
        this.finished = undefined;
        this.fid = undefined;
        this.leaving = false;
        this.lastInputs.clear();
    }

    private isQuit(line: string | undefined): boolean {
        return line === undefined || ['quit', '退出'].includes(line.trim().toLowerCase());
    }

    private print(line: string): void {
        this.output.write(`${line}\n`);
    }

    // 将描写串行排队并控制逐行间隔，退出时通过取消信号停止等待。
    private write(line: string): void {
        this.render = this.render.then(async () => {
            if (this.rendering.signal.aborted) return;

            this.print(line);
            if (this.lineMs) {
                await delay(this.lineMs, undefined, { signal: this.rendering.signal }).catch(() => {});
            }
        });
    }

    // 保存断线原因，并同时打断终端输入、倒计时和等待网络通知的流程。
    private onDisconnect(reason: string): void {
        this.disconnected = reason;
        this.countdown.stop();
        this.terminal?.interrupt();
        this.events.emit('change');
    }

    private stop = (): void => {
        this.rendering.abort();
        this.onDisconnect('已退出');
    };

    // 统一停止计时和描写，移除信号监听，并关闭终端及网络连接。
    private close(): void {
        this.countdown.stop();
        this.rendering.abort();
        process.off('SIGINT', this.stop);
        this.terminal?.close();
        this.io.destroy('FightMud退出');
    }
}

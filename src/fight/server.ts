import { GameData } from '../GameData';
import type { FightDelegation } from './shared/gate';
import { resolve } from 'node:path';
import {
  setFightGlobalData, CreateFight, removeFight, initFightXls,
  createSideByXls, createMonsterByGrade, createFightLoop, FightLoopPC, FightLoopWest,
  FightLoopYanYu, FightCmdEnum, FightUnitUser, FightResultEnum,
} from '@mosnpm/tb';
import type { AllDatas, Fight, FightUnit, FightSide, FightInput, fightMsg } from '@mosnpm/tb';
import { OK, FAILED, integer, errorText, isRecord } from './shared/protocol';
import type { BattleOwnerId, BattlePeer } from './peer';
import type { BattleCatalog, BattleStarted, CatalogRow, InputWindow, LoopMode, RpcResult, WaitingUnit } from './shared/protocol';

export interface ServerOptions {
  dataDir?: string;
  recordDir?: string;
  globalId?: number | string;
  actionMs?: number | string;
  logger?: Pick<Console, 'error'> & Partial<Pick<Console, 'log'>>;
}
export interface BattleSession {
  peer: BattlePeer;
  tables: AllDatas;
  fight: Fight;
  loop: ReturnType<typeof createFightLoop>;
  window: InputWindow | null;
  stopped: boolean;
  timer: ReturnType<typeof setTimeout> | null;
  resume: (() => void) | null;
  error?: string;
  reason?: string;
  task?: Promise<number>;
  inputDeadline?: number;
  waitRender: boolean;
  drawing?: { renderId: number; promise: Promise<void>; resolve: () => void };
}

const defaultData = resolve(__dirname, '../../resource/assets/json');

/** 每个来源独占一场战斗；宿主通过BattlePeer接收事件，网络接入另行绑定。 */
export class FightServer {
  readonly tables: AllDatas;
  readonly recordDir: string;
  readonly globalId: number;
  readonly mode: LoopMode;
  actionMs: number;
  readonly sessions = new Map<BattleOwnerId, BattleSession>();
  private nextRequest = 0;
  private nextRender = 0;
  private readonly logger: Pick<Console, 'error'> & Partial<Pick<Console, 'log'>>;

  // 加载共享表和全局规则，战斗管理器不创建连接或注册网络消息。
  constructor({ dataDir = defaultData, globalId = 371, actionMs = 150, logger = console, recordDir = './record' }: ServerOptions = {}) {
    this.logger = logger;
    this.recordDir = resolve(recordDir);
    const data = GameData.init(dataDir);
    this.tables = data.tables;
    this.globalId = integer(globalId, 'globalId');
    this.actionMs = integer(actionMs, 'actionMs');
    const global = data.useGlobal(this.globalId);
    this.mode = global.loopType ?? 'pc';
  }

  catalog(): BattleCatalog {
    const rows = (table: Record<number, CatalogRow>): CatalogRow[] => Object.values(table).map(({ id, name, type, aSide, dSide }) => ({ id, name, type, aSide, dSide }));
    return { globalId: this.globalId, mode: this.mode, fights: rows(this.tables.fight), sides: rows(this.tables.side) };
  }

  /** 校验请求 → 创建战斗和队伍 → 绑定宿主回调 → 延后启动循环。 */
  startBattle(peer: BattlePeer, options: unknown = {}, delegation?: FightDelegation): RpcResult<BattleStarted> {
    let fight: Fight | undefined;
    let session: BattleSession | undefined;
    try {
      if (this.sessions.has(peer.id)) throw new Error('已有战斗进行中，请先结束当前战斗');
      // 委托战斗使用 Game 的表格和玩家快照，不用 Fight 本地表覆盖玩家状态。
      const tables = structuredClone(delegation ? {
        ...delegation.tables,
        fight: { ...delegation.tables.fight, [delegation.fightXls.id]: delegation.fightXls },
        side: { ...delegation.tables.side, [delegation.player.side.id]: delegation.player.side },
        user: { ...delegation.tables.user, ...delegation.player.users },
      } : this.tables);
      const global = tables.fight_global[this.globalId];
      if (!global) throw new Error('未知 fight_global：' + this.globalId);
      setFightGlobalData(global);
      const { data, ids, seed, waitRender } = this.parseBattleOptions(options, tables);
      fight = CreateFight(data, seed);
      this.createBattleSides(fight, ids, tables);
      const activeSession: BattleSession = { peer, tables, fight, loop: createFightLoop(fight), window: null, stopped: false, timer: null, resume: null, waitRender };
      session = activeSession;
      this.sessions.set(peer.id, session);
      this.bindBattleMessages(session);
      this.bindInputWindows(session);
      session.loop.waitDrawOver = () => this.waitForDraw(activeSession);
      this.scheduleBattle(session);
      this.log(`战斗启动 fid=${fight.fid} fight=${data.id} aside=${ids[0]} dside=${ids[1]} seed=${seed} global=${this.globalId} mode=${this.mode} owner=${peer.id}`);
      return [OK, { fid: fight.fid, fightId: data.id, aside: ids[0], dside: ids[1], seed, mode: this.mode, map: fight.map ? [fight.map.nx, fight.map.ny] : [3, 3] }];
    } catch (error) {
      if (session) this.release(session);
      if (fight) removeFight(fight.fid, fight);
      return [FAILED, errorText(error)];
    }
  }

  // 检查战斗与队伍配置，补齐默认队伍，并限制最多一方由玩家控制。
  private parseBattleOptions(options: unknown, tables: AllDatas) {
    if (!isRecord(options)) throw new Error('战斗参数格式错误');
    const id = integer(options.fightId ?? 361, 'fightId');
    const data = tables.fight[id];
    if (!data) throw new Error('未知 fight：' + id);
    const ids: [number, number] = [integer(options.aside ?? data.aSide, 'aside'), integer(options.dside ?? data.dSide, 'dside')];
    const sides = ids.map(sideId => {
      const side = tables.side[sideId];
      if (!side) throw new Error('未知 side：' + sideId);
      return side;
    });
    if (sides.filter(side => side.type === 'user').length > 1) throw new Error('最多允许一方是玩家队');
    if (options.waitRender !== undefined && typeof options.waitRender !== 'boolean') throw new Error('waitRender必须是布尔值');
    return { data, ids, seed: integer(options.seed ?? 0, 'seed', true), waitRender: options.waitRender === true };
  }

  // 使用本场随机源建队，按玩家等级生成对方怪物，再把双方绑定到战斗。
  private createBattleSides(fight: Fight, ids: [number, number], tables: AllDatas): void {
    initFightXls(tables, () => fight.random());
    const sides = ids.map(id => tables.side[id]);
    const playerSide = sides.findIndex(side => side.type === 'user');
    // 先创建玩家队，怪物等级按对方玩家队统计；也支持玩家位于守方。
    const first = playerSide < 0 ? 0 : playerSide;
    const built: FightSide[] = [];
    built[first] = createSideByXls(ids[first]);
    const grades = built[first].units.filter(unit => unit.isUser()).map(unit => unit.attr.grade);
    const other = 1 - first;
    built[other] = sides[other].type === 'monster' && grades.length
      ? createMonsterByGrade(ids[other], { avg: Math.floor(grades.reduce((a, b) => a + b, 0) / grades.length), max: Math.max(...grades) })
      : createSideByXls(ids[other]);
    fight.createSide(built[0], built[1]);
  }

  private bindUnitHint(session: BattleSession, unit: FightUnit): void {
    unit.hintClient = (message: string) => session.peer.notify({ type: 'hint', hint: { fid: session.fight.fid, uid: unit.uid, message } });
  }

  // 转发战斗消息和异常，并为后续召唤出的单位补绑客户端提示。
  private bindBattleMessages(session: BattleSession): void {
    const { fight, loop, peer } = session;
    fight.getAllUnits().forEach(unit => this.bindUnitHint(session, unit));
    loop.onMsg(msgs => {
      const batch: fightMsg[] = typeof msgs[0] === 'string' ? [msgs as fightMsg] : msgs as fightMsg[];
      for (const msg of batch) {
        if (msg[0] === 'summon') this.bindUnitHint(session, fight.getUnitById(msg[3].uid));
      }
      const outgoing = session.stopped ? batch.filter(msg => msg[0] !== 'end') : batch;
      if (outgoing.length) peer.notify({ type: 'battle', fid: fight.fid, messages: outgoing });
    });
    loop.onError = error => {
      session.error = errorText(error);
      this.logger.error('战斗异常', fight.fid, error);
    };
  }

  // 按PC逐人、西游整轮、烟雨即时三种模式通知输入窗口，并维护西游截止时间。
  private bindInputWindows(session: BattleSession): void {
    const { fight, loop } = session;
    const waitInput = loop.waitInput.bind(loop);
    if (loop instanceof FightLoopPC) {
      loop.on('input', unit => this.sendWindow(session, [unit]));
      loop.waitInput = async (turn, ctx) => {
        if (session.waitRender) await this.waitForDraw(session);
        return waitInput(turn, ctx);
      };
      return;
    }
    loop.waitInput = async (turn, ctx) => {
      // 上一批描写先播完，再开始本轮收指令和西游读秒。
      if (session.waitRender) await this.waitForDraw(session);
      if (session.stopped) return 0;
      const pending = waitInput(turn, ctx);
      if (loop instanceof FightLoopWest && loop.input > 0) {
        session.inputDeadline = Date.now() + (fight.globalData.waitInputSec || 30) * 1000;
      }
      if (loop instanceof FightLoopYanYu) await pending;
      loop.bcMsg(ctx.msgs);
      ctx.msgs.length = 0;
      this.sendWindow(session, fight.getAllUnits().filter(unit => unit.needInput()));
      try { return await pending; }
      finally {
        if (loop instanceof FightLoopWest) {
          session.inputDeadline = undefined;
          this.sendWindow(session, []);
        }
      }
    };
  }

  // 支持渲染确认的客户端必须回报完成；其他宿主仍使用原来的短暂让步。
  private waitForDraw(session: BattleSession): Promise<void> {
    if (session.waitRender) return this.waitForRender(session);
    // 网络宿主必须让出事件循环；结束时release会立即释放这次等待。
    return new Promise<void>(resolve => {
      if (session.stopped) return resolve();
      session.resume = resolve;
      session.timer = setTimeout(() => {
        session.timer = null;
        session.resume = null;
        resolve();
      }, this.actionMs);
    });
  }

  // 同一次等待只发一个编号，先保存resolver再通知宿主，允许本地同步确认。
  private waitForRender(session: BattleSession): Promise<void> {
    if (session.stopped) return Promise.resolve();
    if (session.drawing) return session.drawing.promise;
    let complete!: () => void;
    const promise = new Promise<void>(resolve => { complete = resolve; });
    const renderId = ++this.nextRender;
    session.drawing = { renderId, promise, resolve: complete };
    session.peer.notify({ type: 'draw', request: { fid: session.fight.fid, renderId } });
    return promise;
  }

  // 渲染确认只释放当前来源、当前战斗的这一次等待，旧编号和重复确认均无效。
  rendered(ownerId: BattleOwnerId, request: unknown): boolean {
    const session = this.sessions.get(ownerId);
    if (!session || !isRecord(request) || request.fid !== session.fight.fid || request.renderId !== session.drawing?.renderId || !session.drawing) return false;
    const drawing = session.drawing;
    session.drawing = undefined;
    drawing.resolve();
    return true;
  }

  // 等创建请求返回后再运行循环，正常结束或异常退出都进入统一收尾。
  private scheduleBattle(session: BattleSession): void {
    // RPC先返回创建结果，再开始发送战斗消息。
    setImmediate(() => {
      if (session.stopped) return;
      session.task = this.runBattle(session);
    });
  }

  // 循环结束后的最后一批描写也等待确认，然后再回收会话和发送结束通知。
  private async runBattle(session: BattleSession): Promise<number> {
    try {
      const result = await session.loop.run();
      if (session.waitRender) await this.waitForDraw(session);
      return result;
    } finally {
      this.finishBattle(session);
    }
  }

  // 先回收会话和等待计时器，再通知客户端本场结果或取消原因。
  private finishBattle(session: BattleSession): void {
    this.release(session);
    const record = session.loop.record;
    if (record && !session.stopped && !session.error && record.isWin()) {
      if (session.fight.xls.autoRecord) {
        try { this.log('录像已保存 ' + record.save(this.recordDir)); }
        catch (error) { this.logger.error('录像保存失败', session.fight.fid, error); }
      }
      try {
        const name = record.saveTop(session.fight.xls.Top ?? 0, this.recordDir);
        if (name) this.log('首通录像已保存 top/' + name);
      } catch (error) { this.logger.error('首通录像保存失败', session.fight.fid, error); }
    }
    this.logBattleFinished(session);
    session.peer.notify({ type: 'finished', result: {
      fid: session.fight.fid, result: session.fight.result, turn: session.fight.turn,
      cancelled: session.stopped, error: session.error, reason: session.reason,
    } });
  }

  // 结果类型与胜方分别记录，平局、超时、取消和异常不会被误记为普通胜负。
  private logBattleFinished(session: BattleSession): void {
    const { fight, peer } = session;
    const results: Record<number, string> = {
      [FightResultEnum.attack]: '攻击方胜',
      [FightResultEnum.defend]: '防守方胜',
      [FightResultEnum.draw]: '平局',
      [FightResultEnum.outoftime]: '超时',
    };
    const result = session.error ? '异常' : session.stopped ? '取消' : results[fight.result] ?? '未决';
    const winner = session.error || session.stopped ? '无' : ['攻击方', '防守方'][fight.getWinSide()] ?? '无';
    const reason = session.error ?? session.reason;
    this.log(`战斗结束 fid=${fight.fid} fight=${fight.xls.id} result=${result} winner=${winner} turn=${fight.turn} owner=${peer.id}${reason ? ` reason=${reason}` : ''}`);
  }

  // 开战和结束日志统一使用服务端本地时间，精确到秒。
  private log(message: string): void {
    const timestamp = new Date().toLocaleString('sv-SE', { hour12: false });
    this.logger.log?.(`[${timestamp}] ${message}`);
  }

  // 整理可控单位的技能费用、冷却和备用宠物，供客户端输入时展示。
  describeUnit(unit: FightUnit, tables: AllDatas = this.tables): WaitingUnit {
    return {
      uid: unit.uid, name: unit.getName(),
      skills: [...unit.skills.values()].map(skill => ({ id: skill.getId(), name: skill.getName(), cd: unit.getSkillCd(skill.getId()), cost: skill.getCost() ?? {} })),
      summons: unit instanceof FightUnitUser ? [...unit.summons.keys()].map(id => ({ id, name: tables.summon[id]?.name ?? '' })) : [],
    };
  }

  // 保存并发送当前可输入单位，西游剩余时间始终按同一个截止时间计算。
  sendWindow(session: BattleSession, units: FightUnit[], requestId = ++this.nextRequest): void {
    const window: InputWindow = { fid: session.fight.fid, requestId, turn: session.fight.turn, mode: this.mode, units: units.map(unit => this.describeUnit(unit, session.tables)) };
    if (session.loop instanceof FightLoopWest && session.loop.input > 0 && units.length && session.inputDeadline !== undefined) {
      window.remainingMs = Math.max(0, session.inputDeadline - Date.now());
    }
    session.window = window;
    session.peer.notify({ type: 'waiting', window });
  }

  // 依次校验请求来源、输入窗口和指令字段，交给循环执行后刷新待输入单位。
  async submit(ownerId: BattleOwnerId, request: unknown): Promise<RpcResult> {
    try {
      const session = this.sessions.get(ownerId);
      if (!session || session.stopped) throw new Error('当前没有进行中的战斗');
      const { fight, loop, window } = session;
      if (!isRecord(request) || !window || request.fid !== fight.fid || request.requestId !== window.requestId || request.turn !== fight.turn) throw new Error('输入窗口已过期');
      const uid = integer(request.uid, '单位UID');
      if (!window.units.some(unit => unit.uid === uid)) throw new Error('不能操作此单位');
      const source = request.input;
      if (!isRecord(source)) throw new Error('指令格式错误');
      if (Object.keys(source).some(key => !['cmd', 'skill', 'target', 'summon'].includes(key))) throw new Error('指令包含不允许的字段');
      const input: FightInput = { cmd: integer(source.cmd, 'cmd'), turn: integer(request.turn, 'turn') };
      if (![FightCmdEnum.attack, FightCmdEnum.defend, FightCmdEnum.skill, FightCmdEnum.runaway, FightCmdEnum.summon, FightCmdEnum.dismiss, FightCmdEnum.protect].includes(input.cmd)) throw new Error('不支持的指令');
      for (const key of ['skill', 'target', 'summon'] as const) if (source[key] !== undefined) input[key] = integer(source[key], key);
      const unit = fight.getUnitById(uid);
      if (!unit?.needInput()) throw new Error('此单位不接受玩家输入');
      let accepted;
      if (loop instanceof FightLoopWest) {
        if (!loop.input || unit.input != null || !fight.checkInput(unit, input)) throw new Error('指令未通过战斗校验');
        loop.onInput(uid, input);
        accepted = unit.input != null;
      } else {
        accepted = await loop.onInput(uid, input);
      }
      if (!accepted) throw new Error('指令未通过当前状态、目标、资源或冷却检查');
      if (session.window === window && !(loop instanceof FightLoopYanYu)) {
        this.sendWindow(session, window.units.filter(entry => entry.uid !== uid).map(entry => fight.getUnitById(entry.uid)), window.requestId);
      } else if (session.window === window) {
        this.sendWindow(session, window.units.map(entry => fight.getUnitById(entry.uid)).filter(Boolean), window.requestId);
      }
      return [OK, undefined];
    } catch (error) { return [FAILED, errorText(error)]; }
  }

  // 取消显示等待并唤醒循环，只删除当前会话，避免误删同一来源后续的新战斗。
  release(session: BattleSession): void {
    clearTimeout(session.timer ?? undefined);
    session.resume?.();
    session.resume = null;
    session.drawing?.resolve();
    session.drawing = undefined;
    if (this.sessions.get(session.peer.id) === session) this.sessions.delete(session.peer.id);
  }

  // 主动停止指定来源的战斗，兼容循环尚未启动和已经运行两种状态。
  stopBattle(id: BattleOwnerId, reason: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    session.stopped = true;
    session.reason = reason;
    // 尚未 run() 时不要调用 end()；直接清理登记即可。
    if (session.task) session.loop.end();
    else {
      removeFight(session.fight.fid, session.fight);
      this.logBattleFinished(session);
      // 创建确认后、循环启动前也可能取消，仍需把结果返回 Game 解除战斗状态。
      session.peer.notify({ type: 'finished', result: {
        fid: session.fight.fid, result: session.fight.result, turn: session.fight.turn,
        cancelled: true, reason,
      } });
    }
    this.release(session);
  }

  // 结束全部来源的战斗并释放等待，网络连接的关闭由宿主负责。
  close(): void {
    for (const id of this.sessions.keys()) this.stopBattle(id, '服务端已关闭');
  }
}

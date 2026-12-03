import { FightCmdEnum } from '@mosnpm/tb';
import { integer } from '../../fight/shared/protocol';
import type { InputCommand, StartOptions } from '../../fight/shared/protocol';

export const lobbyHelp = `大厅指令：fight[f] 战斗ID [攻方队伍ID] [守方队伍ID] [seed] 进入战斗
          loadplayer[lp] 队伍ID 设置后续战斗的默认攻方
          rlist[rl] 查看录像列表 | record[r] 战斗ID 序号（简写r）播放录像
          toplist[tl] 查看首通录像列表 | toprecord[tr] 战斗ID 序号 播放首通录像
          list[l] 查看战斗和队伍配置 | help[?] 查看帮助 | quit 退出连接
例如：fight 361`;

export function isFightCommand(command: string): boolean {
  return command === 'fight' || command === 'f';
}

export function parseLoadPlayerCommand(line: string): number | undefined {
  const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
  if (command !== 'loadplayer' && command !== 'lp') return;
  if (args.length !== 1) throw new Error('用法：loadplayer[lp] 攻方队伍ID');
  return integer(args[0], '攻方队伍ID');
}

export function parseFightCommand(line: string, attackSide?: number): StartOptions {
  const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
  if (!isFightCommand(command) || args.length < 1 || args.length > 4) {
    throw new Error('用法：fight 战斗ID [攻方队伍ID] [守方队伍ID] [seed]');
  }
  return {
    fightId: integer(args[0], '战斗ID'),
    aside: args[1] === undefined ? attackSide : integer(args[1], '攻方队伍ID'),
    dside: args[2] === undefined ? undefined : integer(args[2], '守方队伍ID'),
    seed: integer(args[3] ?? 0, 'seed', true),
  };
}

export const help = `指令：a [目标UID] 普攻（回车同样有效） | s 技能ID [目标UID]
      d 防御 | p 目标UID 保护 | r 逃跑
      summon 宠物配置ID | dismiss 宠物UID | q 重复上次指令
      show 战况 | skills 技能/费用/CD | summons 备用宠物 | help
      leave 退出本场并返回大厅 | quit 退出连接
目标使用运行UID，省略时自动选择。烟雨技能需加单位UID，如：1 s 101 4。`;

function isAttack(command: string): boolean {
  return ['', 'a', 'attack', '攻击'].includes(command)
}

function isSkill(command: string): boolean {
  return ['', 's', 'skill', '技能'].includes(command)
}

function isDefend(command: string): boolean {
  return ['d', 'defend', '防御'].includes(command)
}

function isProtect(command: string): boolean {
  return ['p', 'protect', '保护'].includes(command)
}

function isRunaway(command: string): boolean {
  return ['r', 'runaway', '逃跑'].includes(command)
}

function isSummon(command: string): boolean {
  return ['sum','summon', '召唤'].includes(command)
}

function isDismiss(command: string): boolean {
  return ['dis','dismiss', '移除'].includes(command)
}

export function parseCommand(line: string): InputCommand {
  const [command, ...args] = line.trim().toLowerCase().split(/\s+/);
  const input: InputCommand = { cmd: FightCmdEnum.attack };
  if (isAttack(command)) {
    if (args.length > 1) throw new Error('用法：a [目标UID]');
    input.cmd = FightCmdEnum.attack;
    if (args.length) input.target = integer(args[0], '目标UID');
  } else if (isSkill(command)) {
    if (args.length < 1 || args.length > 2) throw new Error('用法：s 技能ID [目标UID]');
    input.cmd = FightCmdEnum.skill;
    input.skill = integer(args[0], '技能ID');
    if (args.length === 2) input.target = integer(args[1], '目标UID');
  } else if (isDefend(command) || isRunaway(command)) {
    if (args.length) throw new Error('此指令不需要参数');
    input.cmd = isDefend(command) ? FightCmdEnum.defend : FightCmdEnum.runaway;
  } else {
    let cmd: FightCmdEnum;
    if (isProtect(command)) cmd = FightCmdEnum.protect;
    else if (isSummon(command)) cmd = FightCmdEnum.summon;
    else if (isDismiss(command)) cmd = FightCmdEnum.dismiss;
    else throw new Error('未知指令，输入help查看帮助');
    if (args.length !== 1) throw new Error('此指令需要一个目标编号');
    input.cmd = cmd;
    input[cmd === FightCmdEnum.summon ? 'summon' : 'target'] = integer(args[0], '目标编号');
  }
  return input;
}

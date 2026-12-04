import { getBuffData, formatFightResource } from '@mosnpm/tb';
import type { FightClient, FightClientUnit, FightActionDisplay } from '@mosnpm/tb';
import { fitText, textWidth, wrapText } from './text';

export interface StateOptions {
    map?: readonly [number, number];
    columns?: number;
    color?: boolean;
}

interface BoardLayout {
    nx: number;
    ny: number;
    cellWidth: number;
    sideWidth: number;
    color: boolean;
}

// 资源条最多10格，窄终端按卡片宽度缩短；空资源和0/0不产生无效长度。
function resourceBar(
    value: number | undefined,
    max: number | undefined,
    width: number,
    color?: 'red' | 'blue',
): string {
    const ratio =
        value !== undefined && max !== undefined && max > 0 ? Math.max(0, Math.min(1, value / max)) : 0;
    const slots = Math.min(10, width - 2);
    const filled = Math.floor(ratio * slots);
    const bar = ('[' + '#'.repeat(filled) + '.'.repeat(slots - filled) + ']').padEnd(width);
    return color ? `\x1b[${color === 'red' ? 31 : 34}m${bar}\x1b[0m` : bar;
}

function pointText(label: string, value: number | undefined, max: number | undefined): string {
    return `${label} ${formatFightResource(value)}/${formatFightResource(max)}`;
}

// 每个单位是一张小卡片：身份、生命、法力及可选资源，死亡和当前行动均明确标记。
function unitCard(unit: FightClientUnit, client: FightClient, layout: BoardLayout): string[] {
    const point = unit.point;
    const lines = [
        fitText(
            `${client.actor === unit.uid ? '>' : ''}${unit.dead ? '[死亡]' : ''}#${unit.uid} ${unit.display.name}`,
            layout.cellWidth,
        ),
        resourceBar(point.hp, point.hpMax, layout.cellWidth, layout.color ? 'red' : undefined),
        resourceBar(point.mp, point.mpMax, layout.cellWidth, layout.color ? 'blue' : undefined),
    ];
    if (point.sp !== undefined || point.spMax !== undefined) {
        lines.push(fitText(pointText('SP', point.sp, point.spMax), layout.cellWidth));
    }
    if (point.jp !== undefined || point.jpMax !== undefined) {
        lines.push(fitText(pointText('JP', point.jp, point.jpMax), layout.cellWidth));
    }
    if (unit.shield !== undefined) {
        lines.push(fitText(pointText('盾', unit.shield, unit.shieldMax), layout.cellWidth));
    }
    if (unit.buffs.length) {
        const buffs = unit.buffs.map(buff => `[${getBuffData(buff[0])?.name ?? buff[0]}]`).join(' ');
        lines.push(...wrapText(buffs, layout.cellWidth).map(line => fitText(line, layout.cellWidth)));
    }
    return lines;
}

function actionOrder(client: FightClient, actions: FightActionDisplay[], sort: number[]): string {
    const entries = actions.length ? actions : sort.map(uid => ({ uid, inserted: false }));
    return (
        entries
            .map(
                action =>
                    `${client.getUnitById(action.uid)?.display.name ?? '?'}${action.inserted ? '[追加]' : ''}`,
            )
            .join(' -> ') || '空'
    );
}

// 逻辑y表示前后排，横向展开后双方前排靠近中线，右方x反向以保持对位关系。
function sideCells(client: FightClient, side: 0 | 1, row: number, layout: BoardLayout): string[][] {
    return Array.from({ length: layout.ny }, (_, column) => {
        const x = side === 0 ? row : layout.nx - 1 - row;
        const y = side === 1 ? layout.ny - 1 - column : column;
        const pos = y * layout.nx + x;
        const units = client.sides[side].filter(unit => unit.pos === pos);
        return units.length
            ? units.flatMap(unit => unitCard(unit, client, layout))
            : [fitText('.', layout.cellWidth)];
    });
}

// 同一横排取最高卡片高度补齐，空位置仍占原来的格子，不按单位列表重新排队。
function boardRow(client: FightClient, row: number, layout: BoardLayout): [string, string][] {
    const left = sideCells(client, 1, row, layout);
    const right = sideCells(client, 0, row, layout);
    const height = Math.max(...[...left, ...right].map(lines => lines.length));
    const line = (cells: string[][], index: number) =>
        cells.map(lines => lines[index] ?? ' '.repeat(layout.cellWidth)).join('  ');
    return Array.from({ length: height }, (_, index) => [line(left, index), line(right, index)]);
}

// 以左右阵地和并排的两条行动条生成战况，默认双方各3x3；颜色只作用于资源条。
export function stateText(client: FightClient, options: StateOptions = {}): string {
    const [nx, ny] = options.map ?? [3, 3];
    const columns = Math.max(60, options.columns ?? 132);
    const cellWidth = Math.max(6, Math.min(24, Math.floor((columns - 7 - 4 * (ny - 1)) / (2 * ny))));
    const sideWidth = ny * cellWidth + (ny - 1) * 2;
    const layout: BoardLayout = { nx, ny, cellWidth, sideWidth, color: options.color ?? false };
    const border = '+' + '-'.repeat(sideWidth + 2) + '+' + '-'.repeat(sideWidth + 2) + '+';
    const pair = (left: string, right: string) =>
        `| ${left}${' '.repeat(Math.max(0, sideWidth - textWidth(left)))} | ${right}${' '.repeat(Math.max(0, sideWidth - textWidth(right)))} |`;
    const title = `战况 第${client.turn}回合  ${nx}x${ny}`;
    const lines = [
        ' '.repeat(Math.max(0, Math.floor((border.length - textWidth(title)) / 2))) + title,
        border,
    ];
    const current = wrapText(actionOrder(client, client.actions, client.sort), sideWidth);
    const next = wrapText(actionOrder(client, client.nextActions, client.nextSort), sideWidth);
    for (let i = 0; i < Math.max(current.length, next.length); i++) {
        lines.push(pair(current[i] ?? '', next[i] ?? ''));
    }
    lines.push(border);
    for (let row = 0; row < nx; row++) {
        for (const [left, right] of boardRow(client, row, layout)) {
            lines.push(pair(left, right));
        }
        lines.push(border);
    }
    if (client.actor !== undefined) {
        lines.push(`> 当前行动：${client.getUnitById(client.actor)?.display.name ?? '?'}`);
    }
    for (const unit of client.sides.flat()) {
        if (unit.pos < 0 || unit.pos >= nx * ny) {
            // 不推测越界站位，仍列出完整单位信息，避免旧服务端或错误配置导致角色消失。
            lines.push(`阵外 #${unit.uid} ${unit.display.name}：`);
            lines.push(...unitCard(unit, client, layout).map(line => '  ' + line));
        }
    }
    return lines.join('\n');
}

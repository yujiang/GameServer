const segments = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const ansi = /\x1b\[[0-9;]*m/g;

// 中文、全角字符和常用表情占两列，组合音标不额外占列，避免终端表格错位。
function characterWidth(character: string): number {
    const code = character.codePointAt(0)!;
    if (/\p{Mark}/u.test(character) || code === 0x200d) return 0;

    return code >= 0x1100 &&
        (code <= 0x115f ||
            (code >= 0x2e80 && code <= 0xa4cf) ||
            (code >= 0xac00 && code <= 0xd7a3) ||
            (code >= 0xf900 && code <= 0xfaff) ||
            (code >= 0xfe10 && code <= 0xfe6f) ||
            (code >= 0xff00 && code <= 0xff60) ||
            (code >= 0xffe0 && code <= 0xffe6) ||
            (code >= 0x1f1e6 && code <= 0x1faff) ||
            code >= 0x20000)
        ? 2
        : 1;
}

function graphemes(text: string): { text: string; width: number }[] {
    return [...segments.segment(text.replace(ansi, ''))].map(({ segment }) => ({
        text: segment,
        width: Math.max(0, ...[...segment].map(characterWidth)),
    }));
}

export function textWidth(text: string): number {
    return graphemes(text).reduce((total, part) => total + part.width, 0);
}

// 超长名称用~截断，短行补空格；按实际终端列宽而不是字符串长度计算。
export function fitText(text: string, width: number): string {
    if (textWidth(text) <= width) return text + ' '.repeat(width - textWidth(text));

    let result = '',
        used = 0;
    for (const part of graphemes(text)) {
        if (used + part.width > width - 1) break;
        result += part.text;
        used += part.width;
    }
    return result + '~' + ' '.repeat(Math.max(0, width - used - 1));
}

// 行动条允许换行，保留全部行动记录，包括同单位的追加行动。
export function wrapText(text: string, width: number): string[] {
    const lines: string[] = [];
    let line = '',
        used = 0;
    for (const part of graphemes(text)) {
        if (used + part.width > width && line) {
            lines.push(line);
            line = '';
            used = 0;
        }
        line += part.text;
        used += part.width;
    }
    lines.push(line);
    return lines;
}

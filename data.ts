/**
 * 课堂笔记 —— 内置模板
 *
 * 新建笔记时可以先挑一个模板，把骨架填好（`.md` 的空标题与勾选项），
 * 省得每次从零开始排版。用 URL 参数 `?tpl=key` 传，服务端预填，
 * 不依赖前端 JS。
 */

export interface NoteTemplate {
    key: string;
    name: string;
    icon: string;
    desc: string;
    /** 预填的分类（留空表示不填） */
    category: string;
    content: string;
}

export const TEMPLATES: NoteTemplate[] = [
    {
        key: 'class',
        name: '课堂笔记',
        icon: '📘',
        desc: '这节课讲了什么 / 重点 / 例题 / 没懂的地方',
        category: '课堂笔记',
        content: [
            '## 这节课讲了什么',
            '',
            '- ',
            '',
            '## 重点 / 考点',
            '',
            '- ',
            '',
            '## 例题',
            '',
            '```',
            '',
            '```',
            '',
            '## 没听懂的地方',
            '',
            '- [ ] ',
            '',
        ].join('\n'),
    },
    {
        key: 'mistake',
        name: '错题整理',
        icon: '❌',
        desc: '题目 / 我错在哪 / 正确做法 / 下次注意',
        category: '错题',
        content: [
            '## 题目',
            '',
            '',
            '## 我错在哪',
            '',
            '',
            '## 正确做法',
            '',
            '```',
            '',
            '```',
            '',
            '## 下次注意',
            '',
            '- ',
            '',
        ].join('\n'),
    },
    {
        key: 'point',
        name: '知识点整理',
        icon: '💡',
        desc: '是什么 / 关键结论 / 什么时候能用 / 例子',
        category: '',
        content: [
            '## 是什么',
            '',
            '',
            '## 关键结论 / 公式',
            '',
            '',
            '## 什么时候能用',
            '',
            '- ',
            '',
            '## 例子',
            '',
            '',
        ].join('\n'),
    },
    {
        key: 'plan',
        name: '学习计划',
        icon: '🗓️',
        desc: '本周目标 / 每天要做 / 上周复盘',
        category: '计划',
        content: [
            '## 本周目标',
            '',
            '- [ ] ',
            '',
            '## 每天要做',
            '',
            '- [ ] ',
            '',
            '## 上周复盘',
            '',
            '',
        ].join('\n'),
    },
    {
        key: 'code',
        name: '代码 / 算法笔记',
        icon: '⌨️',
        desc: '思路 / 代码 / 复杂度 / 踩坑',
        category: '',
        content: [
            '## 思路',
            '',
            '',
            '## 代码',
            '',
            '```cpp',
            '',
            '```',
            '',
            '## 复杂度',
            '',
            '- 时间：',
            '- 空间：',
            '',
            '## 踩过的坑',
            '',
            '- ',
            '',
        ].join('\n'),
    },
    {
        key: 'blank',
        name: '空白',
        icon: '📄',
        desc: '什么都不带，直接写',
        category: '',
        content: '',
    },
];

export function findTemplate(key: string) {
    return TEMPLATES.find((t) => t.key === key) || null;
}

/**
 * 课堂笔记 —— 数据层
 *
 * 和博客最大的区别是「纯私有」：每条笔记只属于创建者一个人。
 * 所以这里**单独用一张 `note` 集合**，而不是塞进 Hydro 的 `document` 集合 ——
 * 后者是按 docType 混放的，任何一个按 docType 遍历的后台工具都可能把私有笔记扫出来。
 * 单独一张表，配合所有查询强制带 `owner: <当前用户>`，隐私边界最清楚。
 */
import { db, Filter, ObjectId } from 'hydrooj';

export const coll = db.collection('note');

export interface NoteDoc {
    _id: ObjectId;
    owner: number;
    title: string;
    content: string;
    category: string;
    pinned: boolean;
    ip?: string;
    createAt: Date;
    updateAt: Date;
}

export type NoteSort = 'updated' | 'created' | 'title';

const SORTS: Record<NoteSort, { field: string; order: 1 | -1; label: string }> = {
    updated: { field: 'updateAt', order: -1, label: '最近修改' },
    created: { field: 'createAt', order: -1, label: '最近创建' },
    title: { field: 'title', order: 1, label: '标题' },
};

export function isNoteSort(s: any): s is NoteSort {
    return !!SORTS[s];
}

export function sortOrder(sort: NoteSort) {
    const s = SORTS[sort] || SORTS.updated;
    // 置顶永远在最前，其次才按选定字段
    if (sort === 'title') return { pinned: -1, title: 1 };
    return { pinned: -1, [s.field]: s.order, _id: -1 };
}

export const SORT_OPTIONS = Object.entries(SORTS).map(([key, v]) => ({ key, label: v.label }));

/** 分类名里不允许出现的字符（会破坏 URL 或模板）；+ 要留着 */
const BAD_TERM_CHARS = /[&?#=%/\\<>"'\s]/g;

export function cleanTerm(raw: string, max = 20): string {
    return String(raw || '').replace(BAD_TERM_CHARS, '').slice(0, max);
}

export function escapeRegExp(s: string) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 从正文里截一段纯文本当摘要 */
export function makeSummary(content: string, len = 120) {
    const text = String(content || '')
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^#{1,6}\s*/gm, '')
        .replace(/[*_`>~-]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return text.length > len ? `${text.slice(0, len)}…` : text;
}

export function wordCount(content: string) {
    return String(content || '').replace(/\s+/g, '').length;
}

/** YYYY-MM-DD */
export function isDateStr(s: any): boolean {
    return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
}

export class NoteModel {
    /** 列表：调用方必须自己带上 owner 条件 */
    static getMulti(query: Filter<NoteDoc>, sort: NoteSort = 'updated') {
        return coll.find(query as any).sort(sortOrder(sort) as any);
    }

    static count(query: Filter<NoteDoc>) {
        return coll.countDocuments(query as any);
    }

    static get(did: ObjectId): Promise<NoteDoc | null> {
        return coll.findOne({ _id: did }) as any;
    }

    static async add(owner: number, input: any): Promise<ObjectId> {
        const now = new Date();
        const doc: NoteDoc = {
            _id: new ObjectId(),
            owner,
            title: input.title,
            content: input.content || '',
            category: cleanTerm(input.category || ''),
            pinned: !!input.pinned,
            ip: input.ip || '',
            createAt: now,
            updateAt: now,
        };
        await coll.insertOne(doc as any);
        return doc._id;
    }

    static async update(did: ObjectId, owner: number, patch: any) {
        const res = await coll.updateOne(
            { _id: did, owner },
            { $set: { ...patch, updateAt: new Date() } },
        );
        return res.modifiedCount > 0;
    }

    /** 删除同样带上 owner，多一道保险 */
    static async del(did: ObjectId, owner: number) {
        const res = await coll.deleteOne({ _id: did, owner });
        return res.deletedCount > 0;
    }

    /** 该用户用过的分类 + 每个分类的笔记数 */
    static async categories(owner: number) {
        const rows = await coll.aggregate([
            { $match: { owner } },
            { $match: { category: { $nin: ['', null] } } },
            { $group: { _id: '$category', count: { $sum: 1 }, last: { $max: '$updateAt' } } },
            { $sort: { count: -1, _id: 1 } },
        ]).toArray();
        return rows.map((r: any) => ({ name: String(r._id), count: r.count, last: r.last }));
    }

    /** 该用户的总体统计 */
    static async stat(owner: number) {
        const [row] = await coll.aggregate([
            { $match: { owner } },
            {
                $group: {
                    _id: null,
                    count: { $sum: 1 },
                    pinned: { $sum: { $cond: ['$pinned', 1, 0] } },
                    firstAt: { $min: '$createAt' },
                    lastAt: { $max: '$updateAt' },
                    cats: { $addToSet: '$category' },
                },
            },
        ]).toArray();
        const cats = (row?.cats || []).filter((c: string) => c);
        return {
            count: row?.count || 0,
            pinned: row?.pinned || 0,
            firstAt: row?.firstAt || null,
            lastAt: row?.lastAt || null,
            catCount: cats.length,
        };
    }

    /**
     * 按月归档（按用户所在时区切月）
     * 返回 [{ ym:'2026-10', count: 12 }, ...]，新的在前
     */
    static async archive(owner: number, tz: string) {
        const rows = await coll.aggregate([
            { $match: { owner } },
            {
                $group: {
                    _id: {
                        $dateToString: {
                            format: '%Y-%m',
                            date: { $ifNull: ['$updateAt', '$createAt'] },
                            timezone: tz,
                        },
                    },
                    count: { $sum: 1 },
                    last: { $max: '$updateAt' },
                },
            },
            { $sort: { _id: -1 } },
        ]).toArray();
        return rows.map((r: any) => ({ ym: String(r._id), count: r.count, last: r.last }));
    }

    /** 全量取某人的笔记（导出/统计用），按时间倒序 */
    static all(owner: number, limit = 2000) {
        return coll.find({ owner }).sort({ updateAt: -1 }).limit(limit).toArray();
    }
}

export default NoteModel;

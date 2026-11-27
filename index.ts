/**
 * 课堂笔记（我的笔记）
 *
 * 和博客最大的不同：**纯私有**。所有路由都要求登录，所有查询都强制带
 * `owner: 当前用户`，详情/编辑再做一次归属校验（连管理员也不例外，
 * 管理员要看得去翻数据库）。因此这里不写操作日志（oplog 是后台可见的，
 * 记进去等于把私有标题泄露给管理员），也不做评论/点赞/RSS 这些面向他人的功能。
 *
 * 相对博客新增的、笔记特有的能力：
 *   · 按时间查找：起止日期 + 今天 / 近 7 天 / 近 30 天 / 本月 / 今年 快捷筛选
 *   · 可切换「按创建时间」还是「按修改时间」筛选与排序
 *   · 按月归档，点月份直接跳到该月的笔记
 *   · 置顶自己的重点笔记
 *   · 新建时可套用内置模板（课堂笔记 / 错题整理 / 知识点整理 / 学习计划 / 代码笔记）
 *   · 导出：单篇导出 .md；列表页可把当前筛选结果打包成 zip（每个分类一个文件夹）
 */
import {
    Context, ForbiddenError, Handler, Logger, moment, NotFoundError, ObjectId,
    param, PRIV, query, Types, Zip,
} from 'hydrooj';
import { findTemplate, TEMPLATES } from './data';
import {
    cleanTerm, coll, escapeRegExp, isDateStr, isNoteSort, makeSummary,
    NoteDoc, NoteModel, SORT_OPTIONS, wordCount,
} from './model';

const logger = new Logger('note');
const PAGE_SIZE = 15;
const DEFAULT_TZ = 'Asia/Shanghai';

type Any = Record<string, any>;

// ---------------------------------------------------------------- 小工具

function tzOf(user: any) {
    return user?.timeZone || DEFAULT_TZ;
}

/** 日期显示 */
function fmtDate(d: any, tz: string) {
    if (!d) return '';
    return moment(d).tz(tz).format('YYYY-MM-DD');
}

function fmtDateTime(d: any, tz: string) {
    if (!d) return '';
    return moment(d).tz(tz).format('YYYY-MM-DD HH:mm');
}

/** 「今天 / 昨天 / N 天前」，超过一周就不显示了 */
function relDay(d: any, tz: string, now: any) {
    if (!d) return '';
    const a = moment(d).tz(tz).startOf('day');
    const b = now.clone().startOf('day');
    const diff = b.diff(a, 'day');
    if (diff < 0) return '';
    if (diff === 0) return '今天';
    if (diff === 1) return '昨天';
    if (diff < 7) return `${diff} 天前`;
    return '';
}

/** 时间快捷筛选 */
function buildPresets(tz: string) {
    const now = moment().tz(tz);
    const f = (m: any) => m.format('YYYY-MM-DD');
    return [
        { key: 'today', label: '今天', from: f(now), to: f(now) },
        { key: 'week', label: '近 7 天', from: f(now.clone().subtract(6, 'day')), to: f(now) },
        { key: 'month', label: '近 30 天', from: f(now.clone().subtract(29, 'day')), to: f(now) },
        { key: 'thisMonth', label: '本月', from: f(now.clone().startOf('month')), to: f(now) },
        { key: 'thisYear', label: '今年', from: f(now.clone().startOf('year')), to: f(now) },
    ];
}

function buildQs(obj: Record<string, any>) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(obj)) {
        if (v === undefined || v === null || v === '') continue;
        p.set(k, String(v));
    }
    return p.toString();
}

// ---------------------------------------------------------------- 筛选条件

/**
 * 把「关键词 / 分类 / 起止日期 / 按哪个时间」拼成 Mongo 查询。
 * 列表页和导出共用这一份，避免两边规则跑偏。
 */
function buildFilter(
    owner: number,
    opt: { q?: string; category?: string; from?: string; to?: string; by?: string },
    tz: string,
) {
    const q = String(opt.q || '').trim().slice(0, 60);
    const category = cleanTerm(opt.category || '');
    const by: 'created' | 'updated' = opt.by === 'created' ? 'created' : 'updated';
    const timeField = by === 'created' ? 'createAt' : 'updateAt';

    // 起止写反了自动对调
    let from = isDateStr(opt.from) ? String(opt.from) : '';
    let to = isDateStr(opt.to) ? String(opt.to) : '';
    let swapped = false;
    if (from && to && from > to) {
        [from, to] = [to, from];
        swapped = true;
    }

    const query: Any = { owner };
    if (category) query.category = category;
    if (q) {
        const re = new RegExp(escapeRegExp(q), 'i');
        query.$or = [{ title: re }, { content: re }];
    }
    if (from || to) {
        const range: Any = {};
        if (from) range.$gte = moment.tz(from, 'YYYY-MM-DD', tz).startOf('day').toDate();
        // 右开区间：把「到某日」算到那天的 23:59:59
        if (to) range.$lt = moment.tz(to, 'YYYY-MM-DD', tz).add(1, 'day').startOf('day').toDate();
        query[timeField] = range;
    }
    return { query, q, category, from, to, by, swapped };
}

// ---------------------------------------------------------------- 导出

/** 文件名 / zip 内路径里不能出现的字符 */
function safeName(s: string, max = 60) {
    const t = String(s || '')
        .replace(/[\\/:*?"<>|\r\n\t]/g, '_')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, max);
    return t || '未命名';
}

/** 把一条笔记转成 Markdown */
function noteToMd(n: NoteDoc, tz: string, level = 1) {
    const h = '#'.repeat(level);
    return [
        `${h} ${n.title || '未命名'}`,
        '',
        `- 分类：${n.category || '未分类'}`,
        `- 创建：${fmtDateTime(n.createAt, tz)}`,
        `- 修改：${fmtDateTime(n.updateAt, tz)}`,
        `- 字数：${wordCount(n.content)}`,
        ...(n.pinned ? ['- 置顶：是'] : []),
        '',
        '---',
        '',
        n.content || '',
        '',
    ].join('\n');
}

/** 导出包里的总目录 */
function indexMd(notes: NoteDoc[], tz: string, subtitle = '') {
    const lines = [
        '# 我的笔记',
        '',
        `导出时间：${fmtDateTime(new Date(), tz)}${subtitle ? `　${subtitle}` : ''}`,
        `共 ${notes.length} 篇`,
        '',
    ];
    // 按分类分组做目录
    const groups = new Map<string, NoteDoc[]>();
    for (const n of notes) {
        const key = n.category || '未分类';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(n);
    }
    lines.push('## 目录', '');
    for (const [cat, list] of groups) {
        lines.push(`- **${cat}**（${list.length}）`);
        for (const n of list) {
            lines.push(`  - ${n.title || '未命名'}　${fmtDate(n.updateAt, tz)}`);
        }
    }
    lines.push('');
    return lines.join('\n');
}

/** 按分类分目录，同名再自动加序号，保证 zip 里不重名 */
function zipNameFor(n: NoteDoc, used: Set<string>) {
    const dir = safeName(n.category || '未分类', 24);
    const base = safeName(n.title || '未命名', 48);
    let name = `${dir}/${base}.md`;
    let i = 2;
    while (used.has(name)) {
        name = `${dir}/${base}_${i}.md`;
        i += 1;
    }
    used.add(name);
    return name;
}

/** 给列表里的每条笔记补上模板要用的展示字段 */
function decorate(notes: NoteDoc[], tz: string, now: any) {
    return notes.map((n) => ({
        ...n,
        summaryText: makeSummary(n.content, 130),
        words: wordCount(n.content),
        dateText: fmtDate(n.updateAt, tz),
        dateFull: fmtDateTime(n.updateAt, tz),
        createdText: fmtDate(n.createAt, tz),
        rel: relDay(n.updateAt, tz, now),
        catLink: n.category ? { name: n.category, url: `/note?category=${encodeURIComponent(n.category)}` } : null,
    })) as Any[];
}

// ---------------------------------------------------------------- 列表

class NoteListHandler extends Handler {
    @query('q', Types.String, true)
    @query('category', Types.String, true)
    @query('from', Types.String, true)
    @query('to', Types.String, true)
    @query('by', Types.String, true)
    @query('sort', Types.String, true)
    @query('page', Types.PositiveInt, true)
    async get(
        domainId: string, q = '', category = '', from = '', to = '',
        byRaw = 'updated', sortRaw = 'updated', page = 1,
    ) {
        const owner = this.user._id;
        const tz = tzOf(this.user);
        const now = moment().tz(tz);

        const sort = isNoteSort(sortRaw) ? sortRaw : 'updated';
        const f = buildFilter(owner, { q, category, from, to, by: byRaw }, tz);
        const { query } = f;
        q = f.q;
        category = f.category;
        const fromD = f.from;
        const toD = f.to;
        const by = f.by;
        const err = f.swapped ? '起止日期反了，已自动对调。' : '';

        // 注意 paginate 返回的第二个值是「总页数」，不是条数（见 components/paginator.html），
        // 导出按钮要显示多少篇，得另外 count 一次。
        const [notes, tpcount] = await this.ctx.db.paginate(
            NoteModel.getMulti(query, sort), page, PAGE_SIZE,
        );
        const matched = await NoteModel.count(query);
        const list = decorate(notes as NoteDoc[], tz, now);

        const base = this.url('note_list');
        const cats = await NoteModel.categories(owner);
        const stat = await NoteModel.stat(owner);
        // 链接一律在服务端拼好，模板里不再拼 query（中文和 C++ 这类值需要正确编码）
        const categories = cats.map((c) => ({
            ...c, url: `${base}?${buildQs({ category: c.name, q, by, sort })}`,
        }));
        const presets = buildPresets(tz).map((p) => ({
            ...p,
            active: p.from === fromD && p.to === toD,
            url: `${base}?${buildQs({ from: p.from, to: p.to, q, category, by, sort })}`,
            archiveUrl: `${base}?${buildQs({ from: p.from, to: p.to, by })}`,
        }));
        const sortOptions = SORT_OPTIONS.map((o) => ({
            ...o,
            active: o.key === sort,
            url: `${base}?${buildQs({ q, category, from: fromD, to: toD, by, sort: o.key })}`,
        }));

        // 本周新增
        const weekStart = now.clone().startOf('week').toDate();
        const weekNew = await NoteModel.count({ owner, createAt: { $gte: weekStart } });

        this.response.template = 'note_list.html';
        const hasFilter = !!(q || category || fromD || toD);
        const exportQs = buildQs({ q, category, from: fromD, to: toD, by: by === 'created' ? 'created' : '' });
        this.response.body = {
            list, dpcount: tpcount, matched, page,
            q, category, from: fromD, to: toD, by, sort,
            qs: buildQs({ q, category, from: fromD, to: toD, by: by === 'created' ? 'created' : '', sort: sort === 'updated' ? '' : sort }),
            exportUrl: `${base}/export${exportQs ? `?${exportQs}` : ''}`,
            exportLabel: hasFilter ? `导出这 ${matched} 篇` : '导出全部',
            categories, stat, presets, weekNew, err,
            sortOptions,
            hasFilter,
        };
    }
}

// ---------------------------------------------------------------- 详情

class NoteDetailHandler extends Handler {
    note: NoteDoc | null = null;

    @param('did', Types.ObjectId)
    async _prepare(domainId: string, did: ObjectId) {
        const note = await NoteModel.get(did);
        if (!note) throw new NotFoundError(did);
        // 私有：不是本人一律当作「不存在」，不给任何提示
        if (note.owner !== this.user._id) throw new ForbiddenError('这条笔记只对创建者可见');
        this.note = note;
    }

    async get() {
        const note = this.note!;
        const owner = this.user._id;
        const tz = tzOf(this.user);
        const now = moment().tz(tz);

        const [older] = await coll.find({ owner, _id: { $lt: note._id } }).sort({ _id: -1 }).limit(1)
            .toArray() as any[];
        const [newer] = await coll.find({ owner, _id: { $gt: note._id } }).sort({ _id: 1 }).limit(1)
            .toArray() as any[];

        const sameCat = note.category
            ? await coll.find({ owner, category: note.category, _id: { $ne: note._id } })
                .sort({ updateAt: -1 }).limit(6).toArray() as any[]
            : [];

        this.response.template = 'note_detail.html';
        this.response.body = {
            note,
            words: wordCount(note.content),
            createdText: fmtDateTime(note.createAt, tz),
            updatedText: fmtDateTime(note.updateAt, tz),
            rel: relDay(note.updateAt, tz, now),
            catLink: note.category
                ? { name: note.category, url: `/note?category=${encodeURIComponent(note.category)}` }
                : null,
            older: older || null,
            newer: newer || null,
            sameCat: sameCat.map((n: any) => ({
                ...n, dateText: fmtDate(n.updateAt, tz),
            })),
        };
    }
}

// ---------------------------------------------------------------- 新建 / 编辑

class NoteNewHandler extends Handler {
    @query('tpl', Types.String, true)
    async get(domainId: string, tpl = '') {
        const categories = await NoteModel.categories(this.user._id);
        const t = findTemplate(tpl);
        this.response.template = 'note_edit.html';
        this.response.body = {
            // 两个页面共用 note_edit.html，而框架默认用「模板文件名」当 page_name
            // （ui-default/backendlib/template.ts: name.split('.')[0]），
            // 不显式指定的话新建页的浏览器标题会变成「编辑笔记」。
            page_name: 'note_new',
            isNew: true,
            note: null,
            categories,
            templates: TEMPLATES,
            tplKey: t ? t.key : '',
            d: {
                title: '',
                content: t ? t.content : '',
                category: t ? t.category : '',
                pinned: false,
            },
        };
    }

    @param('title', Types.Title)
    @param('content', Types.Content)
    @param('category', Types.String, true)
    @param('pinned', Types.Boolean, true)
    async postCreate(
        domainId: string, title: string, content: string, category = '', pinned = false,
    ) {
        await this.limitRate('note_add', 3600, 120);
        const did = await NoteModel.add(this.user._id, {
            title, content, category, pinned, ip: this.request.ip,
        });
        this.response.redirect = this.url('note_detail', { did });
    }
}

class NoteEditHandler extends Handler {
    note: NoteDoc | null = null;

    @param('did', Types.ObjectId)
    async _prepare(domainId: string, did: ObjectId) {
        const note = await NoteModel.get(did);
        if (!note) throw new NotFoundError(did);
        if (note.owner !== this.user._id) throw new ForbiddenError('这条笔记只对创建者可见');
        this.note = note;
    }

    async get() {
        const note = this.note!;
        const categories = await NoteModel.categories(this.user._id);
        this.response.template = 'note_edit.html';
        this.response.body = {
            isNew: false,
            note,
            categories,
            templates: [],
            tplKey: '',
            d: {
                title: note.title,
                content: note.content,
                category: note.category,
                pinned: !!note.pinned,
            },
        };
    }

    @param('title', Types.Title)
    @param('content', Types.Content)
    @param('category', Types.String, true)
    @param('pinned', Types.Boolean, true)
    async postUpdate(
        domainId: string, title: string, content: string, category = '', pinned = false,
    ) {
        const note = this.note!;
        await NoteModel.update(note._id, this.user._id, {
            title, content, category: cleanTerm(category), pinned: !!pinned,
        });
        this.response.redirect = this.url('note_detail', { did: note._id });
    }

    async postDelete() {
        const note = this.note!;
        await NoteModel.del(note._id, this.user._id);
        this.response.redirect = this.url('note_list');
    }
}

// ---------------------------------------------------------------- 归档

class NoteArchiveHandler extends Handler {
    async get() {
        const owner = this.user._id;
        const tz = tzOf(this.user);
        const groups = await NoteModel.archive(owner, tz);

        const result: Any[] = [];
        for (const g of groups) {
            const [y, m] = g.ym.split('-').map(Number);
            const start = moment.tz(g.ym, 'YYYY-MM', tz).startOf('month');
            const end = start.clone().add(1, 'month');
            const notes = await coll.find({ owner, updateAt: { $gte: start.toDate(), $lt: end.toDate() } })
                .sort({ updateAt: -1 }).toArray() as any[];
            result.push({
                ym: g.ym,
                label: `${y} 年 ${m} 月`,
                short: `${m} 月`,
                year: y,
                count: g.count,
                from: start.format('YYYY-MM-DD'),
                to: end.clone().subtract(1, 'day').format('YYYY-MM-DD'),
                list: notes.map((n: any) => ({
                    ...n,
                    dateText: fmtDate(n.updateAt, tz),
                    dayText: moment(n.updateAt).tz(tz).format('DD'),
                    words: wordCount(n.content),
                })),
            });
        }

        const stat = await NoteModel.stat(owner);
        this.response.template = 'note_archive.html';
        this.response.body = {
            groups: result,
            stat,
            total: groups.reduce((s, g) => s + g.count, 0),
            rangeText: stat.firstAt && stat.lastAt
                ? `${fmtDate(stat.firstAt, tz)} ~ ${fmtDate(stat.lastAt, tz)}`
                : '',
        };
    }
}

// ---------------------------------------------------------------- 导出（下载）

class NoteExportHandler extends Handler {
    @query('q', Types.String, true)
    @query('category', Types.String, true)
    @query('from', Types.String, true)
    @query('to', Types.String, true)
    @query('by', Types.String, true)
    async get(
        domainId: string, q = '', category = '', from = '', to = '', byRaw = 'updated',
    ) {
        const owner = this.user._id;
        const tz = tzOf(this.user);
        // 与列表页共用同一套筛选规则
        const f = buildFilter(owner, { q, category, from, to, by: byRaw }, tz);
        const notes = await coll.find(f.query)
            .sort({ pinned: -1, updateAt: -1 }).limit(2000).toArray() as NoteDoc[];

        const subtitle = f.q ? `关键词：${f.q}`
            : f.category ? `分类：${f.category}`
                : (f.from || f.to) ? `${f.from || '最早'} ~ ${f.to || '今天'}` : '';

        const zip = new Zip.ZipWriter(new Zip.BlobWriter('application/zip'), { bufferedWrite: true });
        // 每个分类一个子目录，先放一个总目录
        await zip.add('目录.md', new Zip.TextReader(indexMd(notes, tz, subtitle)));
        const used = new Set<string>(['目录.md']);
        for (const n of notes) {
            await zip.add(zipNameFor(n, used), new Zip.TextReader(noteToMd(n, tz, 1)));
        }
        const blob: any = await zip.close();
        const buf = Buffer.from(await blob.arrayBuffer());
        this.binary(buf, `我的笔记-${moment().tz(tz).format('YYYYMMDD-HHmm')}.zip`);
    }
}

class NoteExportOneHandler extends Handler {
    note: NoteDoc | null = null;

    @param('did', Types.ObjectId)
    async _prepare(domainId: string, did: ObjectId) {
        const note = await NoteModel.get(did);
        if (!note) throw new NotFoundError(did);
        if (note.owner !== this.user._id) throw new ForbiddenError('这条笔记只对创建者可见');
        this.note = note;
    }

    async get() {
        const note = this.note!;
        const tz = tzOf(this.user);
        this.binary(Buffer.from(noteToMd(note, tz, 1), 'utf-8'), `${safeName(note.title)}.md`);
    }
}

// ---------------------------------------------------------------- 注册

export async function apply(ctx: Context) {
    // 列表 / 新建 / 归档 是字面量路径，必须排在 /note/:did 前面
    // （@koa/router 按注册顺序匹配，否则 /note/new 会先撞上 :did 的 ObjectId 校验而 400）
    ctx.Route('note_list', '/note', NoteListHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_new', '/note/new', NoteNewHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_archive', '/note/archive', NoteArchiveHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_export', '/note/export', NoteExportHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_detail', '/note/:did', NoteDetailHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_edit', '/note/:did/edit', NoteEditHandler, PRIV.PRIV_USER_PROFILE);
    ctx.Route('note_export_one', '/note/:did/export', NoteExportOneHandler, PRIV.PRIV_USER_PROFILE);

    ctx.injectUI('Nav', 'note_list', { prefix: 'note' });

    ctx.i18n.load('zh', {
        note_list: '笔记',
        note_new: '写笔记',
        note_archive: '笔记归档',
        note_detail: '笔记',
        note_edit: '编辑笔记',
    });

    // 建索引：私有数据，按「谁 + 时间」查最多
    try {
        await coll.createIndex({ owner: 1, updateAt: -1 }, { name: 'owner_updateAt' });
        await coll.createIndex({ owner: 1, createAt: -1 }, { name: 'owner_createAt' });
        await coll.createIndex({ owner: 1, category: 1 }, { name: 'owner_category' });
    } catch (e: any) {
        logger.warn('建索引失败（不影响使用）：%s', e?.message || e);
    }

    logger.info('note addon initialized');
}

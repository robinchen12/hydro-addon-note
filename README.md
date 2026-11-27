# 课堂笔记

> note 0.1.3 · HydroOJ 插件

新版自研插件：课堂笔记。纯私有 —— 只有创建者能看到（所有路由要求登录，所有查询强制带 `owner`，详情/编辑再做一次归属校验，故意不给管理员开后门；也不写 oplog，避免标题泄露到后台）。单独一张 `note` 集合，不放进 `document`，避免被按 docType 遍历的后台工具扫到。功能：分类（自由文本 + 已有值候选）、按时间查找（起止日期 + 今天 / 近 7 天 / 近 30 天 / 本月 / 今年，可切换按创建或修改时间，起止写反会自动对调）、按月归档（点月份直接跳到该月）、置顶、搜索与排序、Markdown 编辑

## 演示视频

> [观看中文配音介绍视频](https://github.com/robinchen12/hydro-addon-note/releases/tag/video)（1280×720，约 1 分钟）

## 功能

- 单独一张 `note` 集合，不放进 `document`，避免被按 docType 遍历的后台工具扫到
- 功能：分类（自由文本 + 已有值候选）、按时间查找（起止日期 + 今天 / 近 7 天 / 近 30 天 / 本月 / 今年，可切换按创建或修改时间，起止写反会自动对调）、按月归档（点月份直接跳到该月）、置顶、搜索与排序、Markdown 编辑

## 路由

`/note`、`/note/new`、`/note/:did`、`/note/:did/edit`、`/note/archive`、`/note/export`、`/note/:did/export`

## 安装

```bash
# 1. 放进 Hydro 的 addons 目录
git clone https://github.com/robinchen12/hydro-addon-note.git /root/.hydro/addons/note

# 2. 登记到 /root/.hydro/addon.json 的 addons 数组
#    形如 "/root/.hydro/addons/note"

# 3. 重启
pm2 restart hydrooj
```

## 配置

安装后在「控制面板 → 系统设置」中搜索 `note` 对应的配置项。部分插件需要先安装同站点的其他插件（如宠物/课程依赖硬币系统），请按「功能」一节说明准备。

## 兼容

- HydroOJ 5.x Community
- Node.js 18+

## License

MIT，详见 [LICENSE](./LICENSE)

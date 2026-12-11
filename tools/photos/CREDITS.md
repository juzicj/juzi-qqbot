# 展示页用到的照片

全部来自 Openverse 聚合的 Flickr 开放许可作品，页面页脚有署名说明。
按许可证要求署名如下。换图时同步改这张表、`showcase.mjs` 页脚和 `/photos/` 白名单。

| 文件 | 用在哪 | 原作 | 摄影师 | 许可证 | 链接 |
|---|---|---|---|---|---|
| hero-notebook.jpg | 首页大图 | Writing in Notebook at Desk | Image Catalog | CC0 1.0 | https://live.staticflickr.com/313/18692128651_9fde6621b8_b.jpg |
| window-sunrise.jpg | 今日速写区贴纸小图 | Bedroom Window Sunrise | ex_magician | CC BY 2.0 | https://live.staticflickr.com/2550/4153722507_302c7a0797_b.jpg |

检索方式：Openverse API（api.openverse.org），筛选 license_type=commercial。
另有两张备选（Notebook collection / CC BY-SA 2.0、Nicholas Todd's Bedroom Workspace / CC BY 2.0），
换图时按同样的方式再取，署名照上面的格式补进来。

## 字体

- **霞鹜文楷 LXGW WenKai**：标题与手写体文本用，走 jsDelivr 的 lxgw-wenkai-webfont（MIT）。
  本地回退：Kaiti SC / KaiTi / STKaiti / 宋体。
  <https://github.com/lxgw/LxgwWenKai>

## 大肥鱼立绘（首页贴纸）

- **Q 版蓝女仆（正面）**：取自 aigengtu.com「本站自有」的 7 套大肥鱼三视图之一
  （`05-chibi-blue-maid`，作者：梗鲸 / aigengtu.com），该组标注**可免费下载用于个人同人二创**。
  源设定稿：<https://img.aigengtu.com/refs/05-chibi-blue-maid.png>
  —— 这里用的是原设定稿里裁出的正面姿势，我去掉了白底背景、只留角色本体。

- 署名链（按该站说明）：原角色「溟月」由画师 **上善无形** 设计（2026-08-02 起以
  **CC BY-NC-SA 4.0** 开放二创）；女仆装二设由 **ZipZipPipe** 制作（声明**禁止商用**）；
  Q 版形象沿用社区约定。DeepSeek 官方从未推出任何拟人形象，这些都是社区二创。

- ⚠️ 这套图适合**个人展示**。页面一旦用于商业用途，得重新确认授权（非商用条款 + 相同方式共享）。

## 品牌标记

- **DeepSeek 官方图标**（鲸鱼）：取自 <https://cdn.deepseek.com/favicon.svg>，存在 tools/logo/deepseek.svg。
  这是 DeepSeek 的商标，仅用于标明「她的大脑是谁」，不作任何改动与再分发之外的用途。
  文字标 `deepseek` 是页面里排的 HTML 文本，不是图片的一部分。

## 手绘装饰

- **rough.js 4.6.6**：本地托管在 tools/vendor/rough.js（MIT），只用来画标题下划线和「今日速写」的边框。
  <https://github.com/moritz/rough>

# reference-sites.md —— 参照物站清单

30 个站，2026-12-12 实测可访问（web_fetch HEAD/GET，部分域名走了代理与搜索交叉验证）。
风格描述基于 DOM 结构、字体预载与通行设计实践推断，未做像素级比对。

**用法**：动手前从这张表里挑 2–3 个气质对得上的站，扒它们的骨架与 token，
作为「参照物」写进设计决策记录。不是照抄视觉，是借它们的做法。

## A. 落地页 / 产品官网

| 站点 | URL | 气质 | 一句话特征 | 适合学什么 |
|---|---|---|---|---|
| Anthropic | anthropic.com | 克制 / 编辑感 / 暖白 | 暖米白底 + 近黑正文，CTA 是素色描边按钮不是渐变 | 衬线斜体只用在引文/产品名；浅暖底替代纯白；自建字体只做 2 个字重 |
| Linear | linear.app | 工程感 / 暗色 / 精确 | 近黑底 + 1px hairline + 单一高亮色 | hairline 分隔代替阴影；改版不重排首页而加公告条 |
| Vercel | vercel.com | 极简 / 黑白 / 几何 | 纯黑白 + 极细网格背景，装饰用等宽字体拼几何图示 | 1 中性色 + 等宽小字做编号；装饰用栅格而非插画 |
| Stripe | stripe.com/cn | 高级 / 柔和 | 深靛蓝底 + 大号衬线斜体标题，4 列 feature 用竖 hairline 分隔 | 竖 hairline 分栏替代卡片网格 |
| Tailwind CSS | tailwindcss.com | 克制 / 工程 | 白底黑字，超大标题 + 收紧字距，徽章用 1px 边框 | 超大标题 + 负字距；徽章用边框不用实心胶囊 |
| Resend | resend.com | 克制 / 工程 | 黑底白字，代码块深灰底 + 细边框，大面积留白 | 代码块「深灰底 + 1px 边 + 小号等宽」，别让彩色高亮抢焦点 |
| Raycast | raycast.com | 工程 / 精密 | 黑底白字，图标栅格用 1px 网格线分割，CTA 描边 | 图标栅格 hairline 对齐；描边 vs 实心两级 CTA |
| Railway | railway.com | 工程 / 深色 | 深色底 + 1px 低对比边框，日志用等宽高亮行 | 日志区用等宽 + 行高 1.5 + 极弱斑马线，不用大卡片包 |
| Sentry | sentry.io/welcome/ | 严肃工具 | hero 直接用真实报错栈而非插画 | 用真实报错代码当 hero 视觉，替代抽象插画 |
| Basecamp | basecamp.com | 温暖 / 人味 | 暖米底 + 超大衬线标语，手绘线稿 + 大色块 | 一个产品一个主色；手绘线稿 + 大色块两元素组合 |
| Apple | apple.com | 留白 / 产品驱动 | 满屏产品大图 + 极窄字距超大黑体标题 | 标题/副标字号比例悬殊；段落控制在 2 行内 |
| Allbirds | allbirds.com | 编辑感 / 留白 | 超大标题 + 大量留白 + 全身产品图 | 产品图与标题的网格对齐；用留白而非分割线分区 |
| Framer | framer.com | 展示型 | 文字区严格黑白网格，彩色渐变只出现在作品演示区 | 渐变限定在展示区块，文字区保持纯黑白 |

## B. 文档 / 内容 / 作品集

| 站点 | URL | 气质 | 一句话特征 | 适合学什么 |
|---|---|---|---|---|
| GitBook | gitbook.com | 编辑感 / 清晰 | 左目录 + 右正文，正文行宽约 65–75ch | 正文 `max-width: 70ch`；侧栏 active 用字重 + 左侧细条 |
| Read the Docs | docs.readthedocs.io | 企业 / 三栏 | 版本 + 正文 + 本页目录三栏，蓝色只用于链接与 active | 三栏文档骨架；企业蓝的面积上限 |
| Tailwind Docs | tailwindcss.com/docs | 工具感 / 精确 | 左分类树 + 中正文 + 右锚点，代码块左侧竖色条 | 代码块左侧 2px 语言色条；复制按钮位置固定 |
| Notion | notion.com | 极简 | 黑白为主，功能说明是「一行粗体 + 一行灰字」两行结构 | 两行式功能文案；线性图标 + 粗体短语 |
| Bear | bear.app | 温暖 | 暖米黄底 + 手写感衬线标题，截图小尺寸轻微旋转 | 暖底 + 低饱和；截图缩放倾斜制造手作感 |
| Things | culturedcode.com/things/ | 单色 / 极简 | 黑白高对比，一张大设备图 + 一句卖点 + 无边框价格表 | 单页讲清一个产品；价格表用表格线不用卡片 |
| Obsidian | obsidian.md | 暗紫 / 神秘 | 深紫黑底 + 紫色高亮，水晶线稿，大面积留白 | 品牌色只用于一个强调点，其余全中性 |
| Are.na | are.na | 克制 / 块状 | 灰白底 + 极细分隔线 + block 网格 | 卡片零阴影零大圆角仅 1px 边；每块只两级信息 |

## C. 编辑感 / 中文

| 站点 | URL | 气质 | 一句话特征 | 适合学什么 |
|---|---|---|---|---|
| Monocle | monocle.com | 编辑感 / 高级 | 衬线大标题 + 窄文本栏 + 满版出血图 | 图文比约 6:4 的混排比例 |
| The Gentlewoman | thegentlewoman.co.uk | 复古编辑 | 暖白纸感底 + 衬线 logo，导航是纯文字链接没有按钮 | 纸感底色 + 衬线 logo；「导航不用按钮」的克制 |
| 少数派 | sspai.com | 中文内容 | 三栏瀑布流，卡片 1px 细边 + 分类色点，标题截断 2 行 | 瀑布流卡片；分类用小色点；多行截断用 line-clamp |
| 阮一峰的网络日志 | ruanyifeng.com | 极简 / 纯文本 | 单栏居中（约 760px）+ 细线目录，正文 16px / 行高 1.8 | 单栏阅读页最大宽度与行高 |

## D. 后台 / 仪表盘

| 站点 | URL | 气质 | 一句话特征 | 适合学什么 |
|---|---|---|---|---|
| Vercel Templates | vercel.com/templates | 纯黑白 / 表格 | 左侧细字重导航 + 主区大留白，数据表只用横线 | 数据表「只留横线」：禁斑马纹、禁卡片包裹、禁表头底色 |
| Railway Dashboard | railway.com/dashboard | 深色 / 状态 | 列表行 1px 边框，状态小圆点色，service ID 用等宽 | 状态点 + 等宽 ID；行式列表的垂直节奏 |
| Sentry Welcome | sentry.io/welcome/ | 深浅交替 | 深色 hero 与浅色内容区交替成节奏 | 深/浅区块交替制造节奏 |
| Retool App | app.retool.com | 密集 / 工作台 | 紧凑工具栏 + 可拖拽面板分隔 handle | 拖拽面板分隔 handle 视觉；紧凑信息密度 |

## E. 气质参考

| 站点 | URL | 气质 | 一句话特征 | 适合学什么 |
|---|---|---|---|---|
| Substack | substack.com | 衬线 / 极简 | 衬线标题 + 邮件优先的文章模型 | 内容列表只留「标题 + 日期」两行，无缩略图也成立 |

## 反面教材（好看，但别照抄）

这些不是丑，是**照抄会翻车** —— 它们的视觉成立依赖原厂资产与语境。

| 站点 | 具体风险点 |
|---|---|
| duolingo.com | 3D 吉祥物 + 高饱和绿 + 超大圆角。吉祥物是插画资产，替换后只剩「卡通绿按钮」；饱和绿让按钮/状态/链接三个层级撞色 |
| headspace.com | 柔和插画 + 大量大圆角卡片 + 极软阴影。圆角与阴影不成体系，卡片一多就是「奶油块堆叠」 |
| motion.com | 紫粉渐变 + 玻璃拟态 + 24px+ 圆角。正文灰字压半透明卡片，对比度不达标，层级靠模糊堆叠而不是线条 |
| craft.do | 粉紫渐变 + 模板化卡片阵列 + 圆润插画。典型的模板味，渐变区块之间没有节奏 |
| datadoghq.com | 紫粉渐变 + 发光 + 大量圆角卡片。严肃的监控类产品被插画稀释可信度；该学它的文档区，不是首页 |
| supabase.com | 深绿 + 发光渐变 + 3D 元素。亮绿光晕抢焦点，低亮度屏幕上直接糊成一片 |
| zapier.com | 橙 + 紫 + 定制插画体系。插画风格高度依赖原作者，脱离后显廉价 |
| notion.com | emoji 装饰与彩色标签。跨平台渲染差异大，无法与线性图标对齐 |
| allbirds.com | 超大营销字 + 轮播 + 促销条。促销模块密度过高、动效多，适合学首屏视觉，不适合学信息结构 |

**通用风险**：玻璃拟态在 Safari / Firefox 渲染差异明显（模糊层导致文字发虚）；
大圆角（>16px）与 1px hairline 并用时弧线与直线的接缝会显脏 —— 这正是
Linear / Vercel / Resend 用小圆角 + 直角边界的原因。

## 核实备注（跳转与不可达）

| 原 URL | 实测 | 用这个 |
|---|---|---|
| railway.app | → railway.com | https://railway.com |
| sentry.io | → /welcome/ | https://sentry.io/welcome/ |
| stripe.com | → /cn | https://stripe.com/cn |
| notion.so | → notion.com | https://www.notion.com |
| culturedcode.com | → /things/ | https://culturedcode.com/things/ |
| readthedocs.io | → about.readthedocs.com | https://docs.readthedocs.io |
| vercel.com/dashboard | 404 | https://vercel.com/templates |
| clerk.com / substack.com / retool.com / height.app / v2ex.com | 本机网络不可达（站点在线） | 受限网络下换用 app.retool.com 等可达镜像 |

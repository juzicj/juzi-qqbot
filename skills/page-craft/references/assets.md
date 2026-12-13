# assets.md —— CDN 白名单

只用白名单里的资源。要用列表外的，先问用户。

## 字体

    <link rel="preconnect" href="https://fonts.googleapis.cn">
    <link rel="stylesheet"
      href="https://fonts.googleapis.cn/css2?family=Noto+Serif+SC:wght@500;700&family=Noto+Sans+SC:wght@400;500;700&family=Inter:wght@400;500;700&family=Roboto+Mono:wght@400;500&display=swap">

- `fonts.googleapis.cn` 是国内镜像，优先用它；`fonts.googleapis.com` 作为备选。
- 衬线只给标题：`Noto Serif SC`（500 / 700）
- 正文：`Noto Sans SC`（400 / 500 / 700）
- 英文与数字：`Inter`
- 金额、编号、日期：`Roboto Mono`
- 需要手写 / 楷体质感才用 `https://cdn.jsdelivr.net/npm/lxgw-wenkai-webfont@1.7.0/lxgwwenkai-regular.css`（霞鹜文楷）
- 字重只用 400 / 500 / 700。

## 图标

    <script src="https://unpkg.com/lucide@latest/dist/umd/lucide.js"></script>
    <script>lucide.createIcons()</script>

- 首选 `lucide`（线性、克制、SVG 可控）
- 次选 `Phosphor`（`@phosphor-icons/web`）
- 不要混用两套；不要用 emoji 当图标
- 图标尺寸从 16 / 20 / 24 三档里选，不要随手写 17px

## 图片

- 优先不用图（排版 + 数字 + 留白做视觉）
- 确实需要时：产品真实照片 > 真实场景照 > 插画 > 图表
- 免费可商用来源：`unsplash.com`、`pexels.com`（需署名场景注意）、
  `openverse.org`、`commons.wikimedia.org`
- Unsplash / Pexels 在部分网络环境会被 Cloudflare 挡，改用 Openverse 或 Wikimedia
- 占位图可以用 `https://placehold.co/600x400`（纯色块 + 文字，不带渐变装饰）
- **不下载来路不明的二设图**，尤其是明确标注「禁止商用」的角色图

## 离线降级

允许用 CDN 就要考虑挂掉的情况：

- 字体：`font-display: swap` + 系统字体兜底栈，字体没加载出来页面不能塌
- 图标：给图标容器留固定尺寸，图标缺失时不能撑破布局
- 关键内容永远不依赖外部资源

## 授权红线

- 社区二创角色图：**看原作者声明**，标了「禁止商用 / 禁止改编」的一律不用
- `React Bits`：MIT + Commons Clause，可商用、可内嵌进自有产品，
  但**禁止单独售卖、再授权或再分发组件本身**（移植版、bundle、托管服务都算）
- `Aceternity UI`：非标准开源许可，免费层与付费层条款不同，商用前读 `/terms`
- `HeroUI`：仓库根 LICENSE 标 MIT，GitHub 识别为 Apache-2.0，商用前确认具体版本
- `Magic UI` / `Cult UI`：免费部分 MIT，Pro 部分是独立付费授权

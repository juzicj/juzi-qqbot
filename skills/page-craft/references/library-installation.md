# library-installation.md —— 照抄路线与踩坑清单

**前提**：用户说「能装就装 / 直接找到合适的照抄前端库 / 照抄」（Q60、Q72、Q86）时走这条路：
不自己设计，**直接取库里现成的页面 / 区块源码**，只换 token 与内容。

> **「照抄」的判定标准**：页面里那些控件、卡片、目录、留言区，
> 必须是**库里的那个组件本身**（Mantine UI 的 `TableOfContents`、shadcn 的 `button`），
> 不是自己写 CSS 仿一个长得像的。
> 自己写 CSS 仿出来的是「默认档手写」，那条路是**默认路线**（Q88），不是照抄。

## 一、两条现成的照抄路线（都实测跑通）

### 路线 A：shadcn/ui 整页 block（后台 / 仪表盘）

    https://ui.shadcn.com/r/styles/new-york-v4/dashboard-01.json

一个 JSON 里包含整页所有文件（page / data.json / 各组件）+ 依赖清单，
按 `registryDependencies` 递归把每个 `/r/styles/new-york-v4/<名字>.json` 也拉下来。
23 个依赖组件一次装齐。

**适合**：后台、仪表盘、表单密集页。

### 路线 B：Mantine UI 现成区块（落地页 / 官网）

    https://ui.mantine.dev/          123 个响应式区块，全部免费
    源码仓库：github.com/mantinedev/ui.mantine.dev（默认分支 master）

区块在 `lib/<区块名>/` 下，每个是 `.tsx` + `.module.css`：
`HeroBullets`（就是 Mantine 首页那个 hero）、`HeroContentLeft`、`FeaturesTitle`、
`FeaturesAsymmetrical`、`StatsGrid`、`FaqWithHeader`、`NavbarSimple`、`FooterSimple` …

**适合**：落地页、官网、产品页。**这是目前唯一有现成完整落地页区块的免费库。**

**Mantine 的视觉语言要清楚**：蓝色渐变大头 + 320px 巨型淡字 + 圆角卡片 + 阴影 + 照片卡。
它跟「无渐变无阴影」的规范是对立的 —— 照抄就意味着把这些一起带进来，
**必须在设计决策记录里如实写明带进了什么**。

## 二·补 · 照抄 Mantine UI 落地页的版式清单（手写路线也照这个密度做）

用户反馈「完全抄，不要太空」之后，手写路线也要用上这十样手法，
否则整页会退化成留白 + 细线的素描。

1. **标题里的高亮色块** —— 关键词加浅底色（Mantine 的 `.highlight`）
2. **hero 带勾选清单** —— 三条带勾图标的说明
3. **胶囊按钮** —— 99px 圆角，主按钮实心、次按钮描边
4. **四张统计卡** —— 标签 + 图标 + 数值 + 涨跌 + 脚注
5. **图标底块** —— 圆角渐变底块 + 标题 + 描述，2×2 排布（不是三个同款卡）
6. **价格表带「推荐」标签** —— 表格，不是三张定价卡
7. **渐变大头 + 巨型淡字** —— 大标题 + 一层低透明度的超大英文
8. **白色联系卡压在渐变头上** —— 右下角浮起
9. **三张分类卡** —— FAQ 用分类卡而不是折叠列表
10. **页脚 logo + 一排链接 + 城市**

密度参照：上面这十样在同一个页面上共存，就是「不空」的样子。

## 三、通用取源办法

1. 先找**整页或整块**，别一个组件一个组件拼。
2. shadcn：`https://ui.shadcn.com/r/styles/new-york-v4/<名字>.json`
   Mantine UI：`https://raw.githubusercontent.com/mantinedev/ui.mantine.dev/master/lib/<区块>/<区块>.tsx`
3. **本机 curl raw.githubusercontent.com 是通的**（先清掉 `HTTP_PROXY` / `HTTPS_PROXY`，
   否则会一直等一个没运行的代理）。
4. 目录树用 jsDelivr 的 data API 拿（默认分支不一定叫 main）：
   `https://data.jsdelivr.com/v1/packages/gh/<owner>/<repo>@<branch>?structure=tree`
   返回的 JSON 前面可能带 `Title: …` 前缀，解析前先 `indexOf('{')`。
5. 只换 token 与内容，**不要顺手改结构** —— 照抄的意义就在这里。

## 三、踩坑清单（都是实测踩出来的）

| 坑 | 现象 | 解法 |
|---|---|---|
| registry 组件 import `"cn"` | 构建报 `Failed to resolve import "cn"` | 批量改成 `from "@/lib/utils"` |
| TanStack Table 版本 | `tableFeatures` is not exported | 必须 v9，v8 没有新 API |
| 图标包版本差异 | `IconLayoutTemplate` is not exported | 换同义现有图标名，先在 `.d.ts` 里查 |
| npm 装不动 | 卡住不动 | 环境变量里的代理指向停用的 7890 → 清空再装；用 `--registry=https://registry.npmmirror.com` |
| npm 依赖冲突 | ERESOLVE | `@vitejs/plugin-react@6` 与 `vite@7` 冲突 → 降到 `^5.0.2` |
| chartConfig 颜色变量 | 某条 series 变黑色 | 引用的变量在项目里没定义 → 换真实存在的 token |
| Mantine 官方模板 | 依赖 `vite-plus` 与 yarn workspaces | 不用它，直接普通 Vite + `postcss-preset-mantine` |
| Mantine CSS modules | 样式不生效 | 必须装 `postcss-preset-mantine` 并写 `postcss.config.cjs` |
| 官方模板里的私有包 | `@mantinex/mantine-logo` 装不上 | 换成文字 logo |
| 挂载路径 | 页面白屏、404 资源 | Vite 的 `base` 要跟路由前缀一致；路由里的目录映射别多套一层 `dist` |

## 四、静态托管到已有 Node 服务

- 构建产物放服务器 `tools/<目录>/`，服务里加一条白名单静态路由。
- 多个目录可以合并成一张路由表：

      const STATIC_MOUNTS = { '/dash/': 'dashboard', '/mantine/': 'mantine-landing' }

- 文件名白名单 + 禁 `..`，扩展名按类型给 content-type。
- 处理函数里常有 `const path = url.pathname` 遮蔽了 node 的 path 模块，
  **写文件路径一律字符串拼接**，不要用 `path.join`。

## 五、仓库同步

服务器上改了服务代码，**仓库也要同步**（用户要求：服务器与仓库都改并提交）。
做法：在本地仓库文件上做同样的补丁 → `node --check` → 提交 → 推送。
源码也要入库（不含 node_modules / dist），否则部署不可复现。

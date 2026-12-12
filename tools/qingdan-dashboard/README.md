# 轻单工作台 —— shadcn/ui dashboard 示例（轻单版）

底座是 shadcn 官方 registry 的 `dashboard-01` 整页示例，
结构、组件、交互全部照抄官方，只覆盖了 token 与内容。

## 跑起来

    npm install --registry=https://registry.npmmirror.com
    npm run dev      # http://127.0.0.1:5180
    npm run build    # 产物在 dist/

**如果 npm 卡住不动**：先清掉代理环境变量（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`），
指向一个没运行的代理会让 npm 一直等待。

## 部署

构建产物放在服务器的 `/opt/qqbot/tools/dashboard/`，
由 `tools/showcase.mjs` 的 `/dash/` 路由托管。
**Vite 的 `base` 必须与路由前缀一致**（本项目为 `'/dash/'`）。

## 目录

- `src/components/ui/` —— 23 个 shadcn 组件（registry 拉取，`from "cn"` 已改为 `@/lib/utils`）
- `src/components/dashboard/` —— 整页示例的 11 个文件，已中文化、内容换成轻单
- `src/index.css` —— token（与落地页同一套：暖米白 + 朱红 + 衬线 + 等宽数字）
- `DESIGN.md` / `设计决策记录.md` —— 规范与取舍（含库自带装饰的实测统计）

## 注意

- TanStack Table 必须是 **v9**（`@tanstack/react-table@9.x`），v8 没有 `tableFeatures` API
- 图表颜色只能引用项目里真实存在的变量（`--border` / `--primary`），
  引用未定义变量会回退成黑色
- 官方示例给卡片带的渐变与阴影已按设计否决项删除；
  弹层与菜单仍沿用库的 `rounded-lg` / `shadow-xs`（见决策记录）

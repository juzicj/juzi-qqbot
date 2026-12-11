# 展示页用到的图

页面上现在**只有大肥鱼自己的形象图**，没有通用图库照片。

| 文件 | 用在哪 | 来源 | 许可 |
|---|---|---|---|
| dafeiyu-chibi.webp | 首页贴纸排（最前）、Q 版 | aigengtu.com「本站自有」7 套三视图之 05-chibi-blue-maid | 可免费下载用于个人同人二创 |
| dafeiyu-long.webp | 首页贴纸排 | 同上，03-long-skirt-maid | 同上 |
| dafeiyu-simple.webp | 首页贴纸排 | 同上，02-simple-short-maid | 同上 |
| dafeiyu-detailed.webp | 「今日速写」区的贴纸 | 同上，04-detailed-short-maid | 同上 |

- 站点：<https://aigengtu.com/dafeiyu-views>（作者：梗鲸 / aigengtu.com）
- 源设定稿：<https://img.aigengtu.com/refs/05-chibi-blue-maid.png> 等，均为白底 RGB 的三视图。
  这里做的是：四角泛洪去白底 → 只保留最大连通域（去掉混进来的标题字）→ 裁出正面姿势 →
  导出 520px 高的透明 WebP。

## 署名链（按该站说明，必须跟着一起标）

- 原角色「**溟月**」由画师 **上善无形** 设计，2026-08-02 起以 **CC BY-NC-SA 4.0** 开放二创
  （须署名、非商用、相同方式共享）。
- 女仆装二设由 **ZipZipPipe** 制作，其作品声明**禁止商用**。
- Q 版形象沿用社区约定（原型参考 YunYueSama）。
- **DeepSeek 官方从未推出任何拟人形象**，大肥鱼及全部形象均为社区二创。

⚠️ 这套图适合**个人展示**。页面一旦用于商业用途，得重新确认授权（非商用条款 + 相同方式共享）。

## 头像

时间轴里她的头像用的是项目自带的 `tools/avatar.jpg`（做 QQ 表情用的那张），不涉及第三方授权。

## 字体

- **霞鹜文楷 LXGW WenKai**：标题与手写体文本用，走 jsDelivr 的 lxgw-wenkai-webfont（MIT）。
  本地回退：Kaiti SC / KaiTi / STKaiti / 宋体。
  <https://github.com/lxgw/LxgwWenKai>

## 品牌标记

- **DeepSeek 官方图标**（鲸鱼）：取自 <https://cdn.deepseek.com/favicon.svg>，存在 tools/logo/deepseek.svg。
  这是 DeepSeek 的商标，仅用于标明「她的大脑是谁」，不作任何改动与再分发之外的用途。
  文字标 `deepseek` 是页面里排的 HTML 文本，不是图片的一部分。

## 手绘装饰

- **rough.js 4.6.6**：本地托管在 tools/vendor/rough.js（MIT），只用来画标题下划线和「今日速写」的边框。
  <https://github.com/moritz/rough>

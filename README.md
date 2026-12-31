# Reelix 中英双语字幕（Tampermonkey 用户脚本）

[![GitHub](https://img.shields.io/badge/GitHub-cheer4u%2Freelix--bilingual--subs-181717?logo=github)](https://github.com/cheer4u/reelix-bilingual-subs)
[![Greasy Fork](https://img.shields.io/badge/Greasy%20Fork-安装-670000?logo=greasyfork&logoColor=white)](https://greasyfork.org/zh-CN/scripts/613989)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

> 在线安装（Greasy Fork，可自动更新）：<https://greasyfork.org/zh-CN/scripts/613989>
> GitHub Raw 安装：<https://raw.githubusercontent.com/cheer4u/reelix-bilingual-subs/main/reelix-bilingual-subs.user.js>

在 [reelix.ac](https://reelix.ac/) 观看影片或剧集时，自动完成：

1. 识别当前影片 / 剧集集数（TMDB id → IMDb id）；
2. 从 OpenSubtitles（Stremio v3 镜像）搜索并下载简体/繁体中文候选字幕；
3. 以播放器原生英文字幕（`subs/eng.vtt`）为参考，自动求出时间轴校正参数并重写 SRT：
   `视频时间 = α × 中文字幕时间 + β`（同时修正固定偏移与帧率比例漂移，例如 23.976 ↔ 25 fps）；
4. 自动把校正后的中文字幕导入 vidcore 播放器（Primary），并把播放器自带的 English 轨设为 Secondary；没有英文轨时，下载英文字幕并导入 Secondary，实现中英双语同屏。

### 中文字幕质量筛选（v1.1.0）

- 下载后检查中文占比、编码、字幕条数及疑似机翻特征。明确标注「机翻 / 机器翻译 / GPT / DeepL / 自动翻译」的候选降权，抢先版 CAM / TELESYNC 来源后排。
- 正文检查综合句尾标点、用词分布等信号；需要足够文本和多个特征共同出现，单个「是的」「好的」或某种标点不会独立判定为机翻。简繁体使用一致的检测标准。
- 优先选择未被标记的有效候选，疑似机翻不会因为时间轴匹配度高而提前结束搜索。只有已评估候选均被标记时才降级选用，并在面板警告。
- 这是本地启发式筛选，不能证明字幕是人工翻译，也无法可靠识别所有现代 AI 翻译；脚本不调用外部模型、不改写译文。

整个流程无需手动上传字幕，也不需要配置任何 API Key。

## 安装

1. 浏览器安装 [Tampermonkey](https://www.tampermonkey.net/)（暴力猴等支持 `GM_xmlhttpRequest` 的同类管理器一般也可以）。
2. 选择一种方式安装脚本：
   - **Greasy Fork 安装（推荐）**：打开脚本页 <https://greasyfork.org/zh-CN/scripts/613989>，点击页面上的「安装此脚本」，Tampermonkey 会弹出安装页，点「安装」即可。后续版本更新可通过 Greasy Fork 自动推送，也可在 Tampermonkey 里点「检查更新」。
   - **GitHub Raw 安装**：打开
     <https://raw.githubusercontent.com/cheer4u/reelix-bilingual-subs/main/reelix-bilingual-subs.user.js>，
     Tampermonkey 会自动识别并弹出安装页，点击「安装」即可。
   - **手动安装**：打开 Tampermonkey 管理面板 → 「添加新脚本」，把 `reelix-bilingual-subs.user.js` 的内容粘贴进去保存；或直接把该文件拖进浏览器。
3. 脚本头部已包含 `@match`（`reelix.ac`、`www.reelix.ac`、`vidcore.to`）与 `@connect`。
   首次运行时 Tampermonkey 可能弹出「脚本请求跨域访问权限」提示，选择 **始终允许** 即可。

> 说明：`@connect` 里包含 `*`，因为播放器自带的字幕文件放在会轮换的 CDN 域名上（如 `moon.goldenkite.top`），脚本需要从当前页面资源里动态发现该地址再下载。

## 使用

- 正常打开 reelix.ac 的播放页即可，脚本会自动在播放器左上角显示状态面板，依次提示：
  「正在获取影片信息 → 正在搜索中文字幕 → 正在下载并分析中文字幕（n/N）→ 正在对齐时间轴 → 正在导入播放器 → 双语字幕已就绪」。
- 就绪后面板会显示校正摘要，例如：
  `时间轴校正：片头 -11.4s → 片尾 -3.0s（帧率比例 1.00097）`
  约 8 秒后自动淡出；失败时面板会保留红色错误原因和「重试」按钮。
- 播放器内效果：中文为 Primary（主字幕），播放器自带的 English 为 Secondary（副字幕）。在播放器的字幕菜单（CC）里可以再切换到其他语言或删除导入的字幕。
- 剧集自动下一集（播放器地址变为 `/tv/{id}/{season}/{episode}`）时会自动重新执行。

### 油猴菜单命令

| 菜单项 | 作用 |
| --- | --- |
| 立即重新同步双语字幕 | 忽略「已导入」状态，重新下载、对齐并替换当前导入的中文字幕 |
| 关闭/开启自动双语字幕 | 临时关闭自动执行（刷新页面后仍保留设置） |
| 清除 IMDb 映射缓存 | 清空 TMDB id → IMDb id 的本地缓存（换了译名或映射有误时用） |

## 工作原理

```
reelix.ac 播放页 (.reel-player-page 元数据)
        │  postMessage（握手：meta / need-meta）
        ▼
vidcore.to iframe
  1. 解析 location：/movie/{tmdb} 或 /tv/{tmdb}/{season}/{episode}
  2. TMDB → IMDb：Wikidata SPARQL（电影 P4947 / 剧集 P4983）→ 失败时回退 IMDb suggestion v3
  3. 字幕列表：opensubtitles-v3.strem.io/subtitles/{movie|series}/{imdb[:s:e]}.json
  4. 参考英文字幕：优先取播放器实际请求过的 .../subs/eng.vtt（从 performance 资源条目或
     master.m3u8 同目录推导）；取不到时回退 OpenSubtitles 英文轨
  5. 对齐（见下）→ 预先把中文 SRT 的时间戳变换到与英文字幕同一时间轴
  6. DataTransfer + File 写入播放器「Upload subtitles」的 input[type=file]（Primary），
     等待读取完成；再经 Customize → Secondary language 选中 English
```

### 时间轴对齐算法

在脚本内置的 `Core.alignSubtitles` 中实现，纯函数、无外部依赖：

1. 把中文（待对齐）按 300 秒切窗，在每个窗口内对参考英文字幕在 ±480 秒范围做粗搜（0.2 秒步长）+ 精修（0.02 秒步长），以时长重叠率筛选可靠窗口；
2. 对可靠窗口的 `(时间, 局部偏移)` 用 Theil–Sen 中位斜率估计 `α`（帧率比例）、中位偏移估计中点 `c`，即 `T(z) = α·(z − z_c0) + c`；
3. 以预测变换为中心做 ±6 秒局部重搜并剔除离群窗口（迭代 4 轮）后重新拟合；
4. 以全局重叠时长对 `(α, c)` 做坐标下降微调，最后用「中文 cue 中点落入英文 cue 的比例（hit）」和「时间轴 IoU」给质量打分：`quality = 0.65·hit + 0.35·iou`。

候选选择：优先简体（按常用繁体字比例判断，简体加 0.06 分），双语字幕降权 0.15 并在输出时剥离不含中文的行；最多评估 8 个中文候选，遇到简体、非双语且总分 ≥ 0.93 的候选提前结束。若没有任何候选能可靠对齐（或拿不到英文参考轨），会退化为按原始时间轴导入并在面板说明。

## 实测情况

在真实播放器中做过端到端验证（通过本地 GM shim 注入页面）：

- 电影 *Project Hail Mary*（TMDB 687163 → IMDb tt12042730）：候选 `mux-n.chs` 自动对齐得到 `α ≈ 1.000967, β ≈ −11.73`，面板显示「片头 -11.4s → 片尾 -3.0s（帧率比例 1.00097）」；播放到 90.3s 时同屏显示「您一直处于诱导昏迷状态」/ "You have been in an induced coma."，77–89s 处的几组对白与英文字幕起止时间吻合。自动重跑显示「沿用已导入文件」不重复上传，强制重跑会替换为同一个导入文件（菜单中始终只有一条 `reelix-zh-*.srt`）。
- 剧集 *From* S01E01（TMDB 124364 → IMDb tt9813792）：自动走 `series/tt9813792:1:1`，选中简体候选，对齐偏移 0，导入并设置 English 为副字幕，全程约 18 秒。
- 单元测试（Node）：解析 SRT/VTT、ASS 标签清理、编码识别、SRT 往返、7 份真实候选的对齐、4.3% 帧率缩放（`25/23.976` 与 `23.976/25`）、片头裁切 300 秒、仅保留前 1600 秒等场景全部通过。

## 已知限制与注意事项

- 依赖第三方公开接口（Wikidata、IMDb suggestion、Stremio OpenSubtitles v3）；接口不可用、网络受限或字幕库没有对应中文字幕时会给出错误提示。
- 自动导入依赖 vidcore 播放器当前的 DOM 结构（`section[data-vc-menu]`、`aria-label="Upload subtitles"`、`Secondary language` 等）。若播放器改版，脚本可能找不到入口并报错，届时需要更新选择器。
- 「已导入跳过上传」只在同一次页面会话内有效：播放器把导入的字幕保存在内存中，刷新页面会重新走一遍完整流程（一般 10–20 秒）。
- 双语候选只保留含中文的行；如果候选本身是「中英混排在同一行且没有换行」，无法自动拆分，会整行保留。
- 未取得原生英文参考时，会比较最多三个 OpenSubtitles 英文候选，校准中文到所选英文时间轴；播放器没有英文轨时一并导入英文副字幕。缺乏与视频同步的参考时，只能保证中英相互对齐，无法据此保证两者都与音轨准确同步。
- 字幕文本来自 OpenSubtitles 社区上传，脚本只改写时间戳、不修改翻译内容；仅供个人学习、无障碍观看等用途，请遵守所在地区法律及网站条款。

## 开发与测试

- 脚本是单文件；`Core` 部分（解析 / 对齐 / SRT 生成）与页面、`GM_*` 解耦。
- 在 Node 中可直接 `require('./reelix-bilingual-subs.user.js')` 拿到 `Core` 做单元测试：
  `parseTime / parseSubtitle / formatSrtTime / buildSrt / decodeBytes / analyzeCues / rankChinese / alignSubtitles / transformCues / scoreTransform`。
- 仅改动运行时逻辑时，至少执行一次 `node --check reelix-bilingual-subs.user.js`。

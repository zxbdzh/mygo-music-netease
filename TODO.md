# TODO

## 当前任务：取流完成时的会话检查

- 更新时间：2026-11-15 10:03 UTC；Codex（ChatGPT 委派 / Mac mini）。
- 结果：隔离修复index.js中响应已完成、外层调用尚未恢复时退出登录仍返回旧音源的竞态；所有共享请求等待者返回前检查epoch。index.test.mjs增加完成时退出和共享失败清理回归，14项相关检查通过；真实moejs合成回归原版失败、修复版通过。没有真实网络或账号操作，不涉及UA/风控，不声称修复460。
- 发布：准备v0.1.13；只含独立竞态修复，PR26不包含在内。

- [x] 2026-12-07 · Claude Code（Codeg / Windows）· 修正听歌足迹时长单位：接口字段单位不一致，`totalDuration` 与年度 `playDuration` 是秒，周/月实时报告 `playDuration` 与每日 `durationDetails[].duration` 是分钟，原先统一按毫秒/秒换算导致累计、今天、本周、本月、分布和年度时长偏小数百到上千倍；周报「本周共听」的 `valueA` 实为收听天数，改显示「天」。版本 0.6.17，113 项测试通过。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 听歌足迹页上线：eapi 真实路径为 `/api/content/activity/listen/data/*`，接入总收听时长（total）、今日收听（today/song/play/rank）、本周/本月时长与每日分布（realtime/report）、本月歌曲排行（song/play/rank）、年度足迹（year/report），以及最近一份有内容的周报（report，type=week，向前找 7/14/21/28 天）。页面用宿主新增的 `stats`/`bars` 渲染（桌面助手并行实现），导航加入口「听歌足迹」。真实登录态验证：累计 8 小时 49 分、今日 4 首、本周 7 天分布、年度 9 年、11 月 8–14 日周报。版本 0.6.13，113 项测试通过；统计块缺失时显示 0 秒，月分布标签改用日期避免跨周重名。宿主报告页由桌面助手实现（8c28cdf）：封面大数字、周/月切换、年度趋势、周报卡片与分区入场动画。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 按用户要求删掉首页「为你推荐」里的私人DJ 入口：该入口已并入漫游站，首页推荐改为 5 张卡（`columns: 5`），不再为它请求一次列表拿封面。版本 0.6.10，110 项测试通过，已安装本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 私人DJ 补上主持语音并改成持续生成模式：`/api/aidj/content/rcmd/info` 的 `type=audio` 条目映射成 `aidj:<audioId>` 曲目（时长转毫秒，封面借相邻歌曲），直链按 audioId 记入 `aidjVoices` 存储（按 validTime 过期、最多 200 条），`stream` 直接返回该直链；语音不参与喜欢、歌词、评论、歌单和播放上报。新增 `AIDJ` 站，`stationNext` 每批推进 `lastRequestTimestamp` 取下一批，页面顶部放站卡开始连续播放，漫游页切换器也加入私人DJ（宿主上限 4→5）。真实登录态验证：页面 3 首、下一批 5 条（2 段语音 + 3 首）、语音直链 HEAD 200、歌曲正常取流、首页封面正常。版本 0.6.9，110 项测试通过，已安装本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 播客发现页上线：`/api/djradio/hot/v1`、`/api/djradio/recommend/v1`、`/api/djradio/personalize/rcmd`、`/api/djradio/toplist/pay` 四个区块（跨区块按 id 去重），`/api/djradio/category/get` 分类入口（19 类），分类页用 hot/v1 带 cateId，榜单页覆盖新晋/热门电台（`/api/djradio/toplist`）、付费精选（`/api/djradio/toplist/pay`）、节目榜（`/api/program/toplist/v1`，映射成节目曲目）；首页「更多」加入口。真实登录态验证：热门 11、精选 10、个性推荐 7、付费 12、情感分类 23、榜单 22/22/30/30 条。版本 0.6.7，109 项测试通过，已安装本机。遗留：主播榜（dj/toplist/hours 等）是用户排行，宿主没有用户页，暂不接；音乐日历仍只有演出事件。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 听歌排行带上播放次数：插件把 `/api/v1/play/record` 的 `playCount` 随曲目返回，宿主在时长前显示「播放 N 次」，仅排行数据出现该列。版本 0.6.6，108 项测试通过，已安装本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 「为你推荐」里进去就是歌曲列表的入口（私人 DJ、推荐新音乐、关注新歌）改为封面卡片，封面取列表第一首的专辑图；未登录或列表为空时退回文字入口。版本 0.6.5，108 项测试通过，已安装本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 用户要求「为你推荐」六个入口排成一行：宿主新增 `Section.Columns`（6e65a59），插件该 section 设 `columns: 6`，窄窗口下卡片相应缩小。版本 0.6.4，106 项测试通过，已安装本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 用户看到实际效果后要求删除首页「快捷入口」：移除 home 里 `circles: true` 的 8 个圆形入口区块，原有的「发现」「更多」两组文字入口保留，功能不丢；宿主 `Section.Circles` 渲染能力保留供以后使用。版本 0.6.3，106 项测试通过，已打包安装到本机。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 完成 P1 剩余批次并发布 0.6.2：其他版本（同名搜索 + 标题归一化，播客/占位详情不发搜索）、首页圆形快捷入口标记（`circles: true`，宿主 fabde70 负责渲染）、每日风格推荐配置页与写接口、DIFM 频道收藏/取消收藏（未知收藏状态隐藏按钮）、DIFM 直链作为普通取流的兜底、内存映射上限 500。宿主同时把歌手卡片列宽提到 200（651d394）。106 项插件测试通过，已打包 0.6.2 安装到本机。遗留：写操作只能挂在浏览页地址上，宿主约 30 秒页面缓存与历史重放可能导致重复请求（订阅/取消订阅本身幂等，结果正确）；DIFM 卡片暂只有文字链接，未做心形收藏按钮。

- [x] 2026-12-04 · Claude Code（Codeg / Windows）· 用户问 MyGo Music 和 Oh MyGo Music 都没有相似歌曲、能否加。新增 `similar({ id })` 导出，走网页版 `/api/v1/discovery/simiSong`（匿名可用，服务端固定回 5 首，limit/offset 不生效），再用 songDetails 补权限后映射 Track；空结果返回 `[]`，无效 ID 与上游错误照常抛出。新增 2 组用例，79 项测试与 `node --check` 通过；真实联网访客态种子 347230 返回 5 首。限制：结果质量取决于网易云，且只有 5 首；宿主入口在 #180 实现，未发版。

- [x] 2026-11-26 16:35 +0800 · DSH（Codeg / Windows）· 用户“那算了，你别乱改，没有就没有”并选择撤回：回退 0.3.8 给首页「我的音乐」三张卡临时加的推荐歌单封面，漫游卡封面索引回到 +3，删除对应测试。72 项测试通过，已发布 v0.3.9（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.9 ），资产 SHA-256 与本地一致。经验：视觉层面的“补充”要先问再做，不要用语义不符的图占位。

- [x] 2026-11-26 16:32 +0800 · DSH（Codeg / Windows）· 用户截图“怎么没封面”：首页「我的音乐」三张卡（最近一周/所有时间/音乐云盘）此前只有 title/subtitle 没有 imageUrl，宿主显示占位音符。沿用推荐歌单封面作装饰图，并把漫游卡封面索引从 +3 改为 +8 避免重复；补断言覆盖首页六张卡片封面齐全、互不重复且与漫游卡不同。73 项测试通过，已发布 v0.3.8（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.8 ），资产 SHA-256 与本地一致。封面取自推荐歌单，语义上只是装饰，未做专用配图。

- [x] 2026-11-26 16:29 +0800 · DSH（Codeg / Windows）· 用户截图「我收藏的专辑」加载失败：错误文案来自本地兜底，说明接口回了 code=200 但无 `albums` 字段。改为表单 POST（与社区 weapi 版同语义，带 csrf），列表兼容顶层 `albums` 与 `data.albums`，取不到时把响应字段名带进错误便于定位。72 项测试通过，已发布 v0.3.7（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.7 ），资产 SHA-256 与本地一致、ZIP 6 个文件。同类风险仍在：saveAlbum/followArtist/subscribeShow/savePlaylist 也走明文；真实账号是否生效未验收。

- [x] 2026-11-26 16:25 +0800 · DSH（Codeg / Windows）· 用户指出“图标不是换了吗”：查证 git 全历史无任何图片文件、plugin.json 从未有 icon 字段（历史命中的是侧栏 `"icon": "chart"`），截图里是宿主对无图标插件显示仓库 owner 头像的兜底。按用户选择改用网易云音乐官方 App 图标（App Store `com.netease.cloudmusic` 的 512px 图，缩放 256），新增 icon.png、plugin.json 声明 icon，并修正 pack.py 只打 5 个文件导致 ZIP 漏图的问题；商标归属写入 THIRD_PARTY_NOTICES。72 项测试通过，已发布 v0.3.6（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.6 ），远端 ZIP 含 icon.png 且 SHA-256 与本地一致。图标显示需宿主 ≥0.1.26，未在桌面实机确认。

- [x] 2026-11-26 16:17 +0800 · DSH（Codeg / Windows）· 用户“你直接发版我测试下”：合并 0.3.3–0.3.5 三个提交发布 v0.3.5（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.5 ）。包含评论点赞与发表、歌单新建/改名/删除/排序、收藏歌单、收藏专辑/关注歌手/订阅播客、我收藏的专辑页、搜索建议、最近播放、播放开始上报、最高音质上限与外源「无损档不请求最高音质」。72 项测试、`node --check`、ZIP 五文件与版本核对通过，Release 资产 SHA-256 与本地 b912e777…74a2 一致。真实账号的写操作（收藏歌单、删除歌单、订阅）与播放上报是否被服务端接受均未验收；`savePlaylist` 未实现 checkToken 反作弊头，失败会返回服务端错误码。

- [x] 2026-11-26 16:00 +0800 · DSH（Codeg / Windows）· 按“宿主能做插件没导出的都看下能不能实现”调研 459 个社区模块后分档：A 档 10 个可低风险实现并已全部完成；B 档 2 个（savePlaylist 需 checkToken、played 需 clientlog 域与 os=osx）已实现但待真机验证；C 档 likeEpisode 因社区无接口路径暂不做。改动见 14a8e21 与 0e2da41。

- [x] 2026-11-26 15:50 +0800 · DSH（Codeg / Windows）· 用户“直接发版”：私人漫游列表加入心动模式（`HEART`），沿用已有 intelligence 接口取种子自「我喜欢的音乐」、游标推进与 200 首去重；新增两组用例覆盖参数、续播推进、空喜欢歌单、重复批次仅两次请求和未登录，原 3 项漫游断言同步为 4 项。59 项测试、`node --check`、ZIP 五文件清单通过；已推送 87e406a 并发布 v0.3.2（https://github.com/zxbdzh/mygo-music-netease/releases/tag/v0.3.2 ），Release 资产 SHA-256 与本地 97b6c7c5…f50c8 一致。真实账号的心动续播与桌面界面未验收，未读取任何真实凭据。

- [x] 2026-11-07 01:57 +0800 · Codex（ChatGPT 委派 / Mac mini）· 用户授权发布后已推送 93e9a4e 并公开发布 v0.1.1，附 netease-0.1.1.zip；语法检查、17 项测试及包清单核对通过，GitHub 资产 SHA-256 与本地一致。发布链接：https://github.com/sogud/mygo-music-netease/releases/tag/v0.1.1 。未操作 issues，汽水保持暂停；本机已安装的 local.2 与发布版功能代码一致，-460 仍仅缓解。

- [x] 2026-11-07 01:54 +0800 · Codex（ChatGPT 委派 / Mac mini）· 修复发现页六个入口未提供 imageUrl 的问题：使用公开推荐歌单封面配图，漫游列表可独立加载封面；更新 index.js、现有异步测试及版本清单。已安装 local.2 到正式 MyGo Music 0.1.6，实际窗口确认六张封面显示，原登录数据保留；访客 moejs 与相关测试通过。按用户“发一版本”准备 0.1.1，远端 main 无新增差异。

- [x] 2026-11-07 01:48 +0800 · Codex（ChatGPT 委派 / Mac mini）· 按“安装下”将 `plugin.json` 标为 `0.1.1-local.1`，备份旧代码至 `tmp/mygo-music-verification/netease-before-local-fix.zip`，安装 5 个发布文件到 `~/Library/Application Support/MyGo Music/plugins/netease/`；逐文件确认与源码相同，plugin-data 文件元数据未改变。重启正式 MyGo Music 0.1.6，窗口确认新导航及首页入口可见、已有登录和歌单保留；已安装代码在隔离访客 moejs 中返回 24 个公开歌单，3 种漫游与全部私人页面登录门控通过。未操作个人推荐或播放；-460 仍仅缓解。未安装汽水、提交、推送或发布。

- [x] 2026-11-07 01:45 +0800 · Codex（ChatGPT 委派 / Mac mini）· 补查 #1：旧 Go 客户端与插件使用相同 player/url/v1 接口及音质参数；访客探针中 413829859（详情 st=0/pl=320000）在原版和修复版均恢复完整 MP3；1855204126（st=-200/pl=0）首次 HTTP 200/code=-460，一次延迟重试后返回音频 code=404/无 URL，插件正确拒绝播放。证实 -460 可为暂时拒绝，尚不能确定服务端具体触发规则或宣称根治。探针 `tmp/mygo-music-verification/netease-460-probe.mjs` 仅使用内存访客状态、输出允许的错误和权限字段。补验 #2 真实 moejs：首页 3 个推荐入口、3 种漫游、24 个公开歌单；日推/雷达/个性化歌单及全部 3 种漫游的访客登录门控通过。未改生产代码、读取真实凭据或推送发布；已登录内容仍待用户扫码验收。

- [x] 2026-11-07 01:39 +0800 · Codex（ChatGPT 委派 / Mac mini）· 按更正后的任务修复 `index.js`、`index.test.mjs`、`plugin.json`，同步 README 和许可参考：#3 保留缺失详情占位，#4 同步清除过期持久会话；两项原版回归失败、修复版通过。#2 加入每日推荐、私人雷达、个性化歌单和 DEFAULT/FAMILIAR/EXPLORE 漫游。语法检查与 17 项测试通过；真实 moejs 菜单、三种漫游声明及访客登录门控通过。保留原有 TODO 改动，未提交、推送、发布、安装或操作 issues；汽水仍暂停。
- [ ] 2026-11-07 01:39 +0800 · Codex（ChatGPT 委派 / Mac mini）· #1 已复现服务端 -460，新增同账号同音质的一次延迟重试、并发请求合并及持续拒绝提示；真实 moejs 中歌曲 3431158072 返回 MP3，413829859 重试后仍被拒绝，不能标为彻底解决。#2 已用网易云公开响应确认私人雷达入口 3136952023，但日推/雷达/漫游的已登录个性化内容仍待账号验收；未读取真实凭据。验证工具及原版回归对照留在 `tmp/mygo-music-verification/verify_netease_revision.go`、`netease-regression-baseline.test.mjs`。

- [x] 2026-11-07 01:25 +0800 - Codex (ChatGPT delegation / Mac mini): Read-only review of published commit 302aaf4 and host pagination; existing 8 tests passed. Created nonduplicate issues #3 (missing details desynchronize pagination) and #4 (server cookie deletion leaves persisted session). Both explicitly distinguish static evidence from live-account verification. Source/test files unchanged; Qishui remains paused. Links: https://github.com/sogud/mygo-music-netease/issues/3 and https://github.com/sogud/mygo-music-netease/issues/4.

- [x] 2026-11-06 22:54 +08:00 · Codex（ChatGPT / Mac mini）· 为公开仓库 `sogud/mygo-music-netease` 添加 `mygo-music-plugin` 话题；GitHub API 已确认话题和 PUBLIC 状态，插件目录收录尚未确认。

- [x] 2026-11-06 14:53 UTC · Codex（ChatGPT 委派 / Mac mini）· 按用户后续要求公开发布 `sogud/mygo-music-netease` 与 `v0.1.0` ZIP；按用户要求简化 `README.md` 和 Release 说明，移除“来源与限制”章节。保留许可证及独立署名文件。

- [x] 2026-11-06 14:47 UTC · Codex（ChatGPT 委派 / Mac mini）· 新增 `index.js`、`plugin.json`，移植搜索、歌单、歌词、扫码登录、喜欢列表及授权播放；新增 `index.test.mjs`、`pack.py`、README、AGPL 许可和来源说明。8 项测试及上游 `internal/plugin` 测试通过；真实 moejs 验证四类搜索、24 推荐歌单、65 榜单、59 首歌单、歌词、专辑、歌手 50 首/30 专辑、扫码生成及 HTTP 206 音频解码（48000 Hz）。
- [x] 2026-11-06 14:47 UTC · Codex（ChatGPT 委派 / Mac mini）· 官方 MyGo Music 0.1.6 已安装到 `/Applications/MyGo Music.app`，SHA-256 与官方发布值一致，签名和公证通过；插件 ZIP 通过宿主安装器安装到 `~/Library/Application Support/MyGo Music/plugins/netease/`，原生界面已显示推荐歌单和搜索结果。
- [ ] 2026-11-06 14:47 UTC · Codex（ChatGPT 委派 / Mac mini）· 用户扫码后的个人歌单、真实喜欢操作、VIP/无损播放权限和重启后的真实会话恢复仍需账号验收；未读取已有其他客户端凭据，未进行真实喜欢/取消喜欢写操作。

- [x] 2026-11-12 10:06 UTC · Codex（ChatGPT 委派 / Mac mini）· v0.1.9 独立修复候选：index.js 隔离扫码期间旧账号请求，喜欢与歌单显式绑定会话，区分响应解析失败与网络错误，保留 ±460 诊断代码；index.test.mjs 三项新增回归在 v0.1.8 失败、修复后通过，既有断言随新消息更新后23项通过；MyGo 0.1.22 实际 moejs 列表/喜欢检查通过。真实只读喜欢30首、播客13个成功，取流仍失败，登录文件未改；无真实换账号/UI验收，不声称解决460或重启红心。未混入待验收功能。

- [x] 2026-11-12 11:03 UTC · Codex（ChatGPT 委派 / Mac mini）· v0.1.10 独立格式修复：index.js 接受宿主已支持的 m4a/mp4/aac，plugin.json/README 要求MyGo>=0.1.21；权限/试听拒绝保留。专项旧版失败、修复后6项取流回归通过。真实云盘样本首次-460、同身份内置重试成功；M4A 1534152字节经内存由MyGo0.1.22原生解码器解码192512采样/48kHz并seek成功，未落盘音频或凭据。云盘页面未混入此包，#18完整功能与UI验收待完成。

- [x] 2026-11-12 11:08 UTC · Codex（ChatGPT 委派 / Mac mini）· v0.1.11在c82696f主线整合云盘分页入口、周/总榜及热评前置去重分页，并包含已合并逐字歌词/封面/漫游提示和v0.1.9–10修复。修改index.js/index.test.mjs/plugin.json/README；42项插件检查、moejs新页面/评论/歌词回退/喜欢播客检查、6项现有宿主自动界面测试通过。最终候选真实只读云盘两页60首、周22/总100、逐字475字/普通LRC回退、评论两页60唯一；此前相同取流函数云盘M4A原生解码及seek通过。用户桌面未目视验收，账号及本地插件未改；不声称修复460/重启红心或实现听歌次数列/时长上报。

- [x] 2026-11-12 11:16 UTC · Codex（ChatGPT 委派 / Mac mini）· #20真实小页复现offset0/5/10返回相同5条且hasMore=true，GET与POST相同。index.js 增加仅停滞时有界扩大首页恢复：真实limit10=>10、20=>13且hasMore=false，返回13唯一，登录文件未改。专项原版失败/修复通过，持续截断仍报错、上限2000；原分页及实际moejs列表/喜欢检查通过。v0.1.12仅此修复。最新上游0.1.24仅设置控件等变化，无新增队列/批量下载/时长回调；#19无新反馈，不操作代理。

## 网易云 API 接入清单（2026-12-05）

- 来源：[api-enhanced 在线文档](https://docs-neteasecloudmusicapi.focalors.ltd/#/)，共 410 个 `###` 接口条目；`####` 子条目与重复旧版未重复计入。
- 对照：本机插件 `netease` 0.4.2（源码仓库当前 0.4.1），已用约 30 个私有 `/api/...` 接口。
- 统计：已接/等价 56；P0 15；P1 66；P2 73；P3 200。P0 约 1–3 天/项组，P1 约 2–5 天/项组。
- 播放上报已实现：`played` 发 `startplay`，`stopped` 在播完或 ≥80% 时发 `play`，走 eapi 客户端日志；`/scrobble` 视为等价，不重复接。
- 用法：按 P0 → P1 顺序做；P2 等宿主能力；P3 只记录，不做。接口均为非官方，参数以文档当前版本为准。

- [x] 2026-12-05 · Claude Code（Codeg / Windows）· 对照 api-enhanced 410 个接口与插件 0.4.2，生成完整接入清单，写入本文件供后续实现。未改插件代码，未联网请求接口。

### 已接入或等价（不再列入待办）

| 接口 | 名称 | 落地说明 |
| --- | --- | --- |
| `/login/status` | 登录状态 |  |
| `/user/account` | 获取账号信息 |  |
| `/user/playlist` | 获取用户歌单 |  |
| `/playlist/name/update` | 更新歌单名 |  |
| `/song/order/update` | 调整歌曲顺序 |  |
| `/user/record` | 获取用户播放记录 |  |
| `/playmode/intelligence/list` | 心动模式/智能播放 |  |
| `/artist/sub` | 收藏/取消收藏歌手 |  |
| `/artist/top/song` | 歌手热门 50 首歌曲 |  |
| `/artist/songs` | 歌手全部歌曲 |  |
| `/artist/sublist` | 收藏的歌手列表 |  |
| `/playlist/detail` | 获取歌单详情 |  |
| `/playlist/track/all` | 获取歌单所有歌曲 |  |
| `/song/url` | 获取音乐 url |  |
| `/song/url/v1` | 获取音乐 url - 新版 |  |
| `/check/music` | 音乐是否可用 |  |
| `/search` | 搜索 |  |
| `/search/suggest` | 搜索建议 |  |
| `/playlist/create` | 新建歌单 |  |
| `/playlist/delete` | 删除歌单 |  |
| `/playlist/subscribe` | 收藏/取消收藏歌单 |  |
| `/playlist/tracks` | 对歌单添加或删除歌曲 |  |
| `/lyric` | 获取歌词 |  |
| `/lyric/new` | 获取逐字歌词 |  |
| `/comment/music` | 歌曲评论 |  |
| `/comment/like` | 给评论点赞 |  |
| `/comment` | 发送/删除评论 |  |
| `/song/detail` | 获取歌曲详情 |  |
| `/album` | 获取专辑内容 |  |
| `/album/sub` | 收藏/取消收藏专辑 |  |
| `/album/sublist` | 获取已收藏专辑列表 |  |
| `/artists` | 获取歌手单曲 |  |
| `/artist/album` | 获取歌手专辑 |  |
| `/artist/detail` | 获取歌手详情 |  |
| `/simi/song` | 获取相似音乐 |  |
| `/recommend/resource` | 获取每日推荐歌单 |  |
| `/recommend/songs` | 获取每日推荐歌曲 |  |
| `/recommend/songs/v1` | 获取每日推荐歌曲 - v1 |  |
| `/personal_fm` | 私人 FM |  |
| `/like` | 喜欢音乐 |  |
| `/like/v1` | 喜欢音乐 - 新版 |  |
| `/likelist` | 喜欢音乐列表 |  |
| `/scrobble` | 听歌打卡 | 插件用 eapi 客户端日志实现，等价 |
| `/relay/play/state/submit` | 提交歌曲播放状态 | 插件用 eapi 客户端日志实现，等价 |
| `/personalized` | 推荐歌单 |  |
| `/toplist` | 所有榜单 |  |
| `/toplist/detail` | 所有榜单内容摘要 |  |
| `/user/cloud` | 云盘 |  |
| `/dj/sub` | 电台 - 订阅 |  |
| `/dj/sublist` | 电台的订阅列表 |  |
| `/dj/detail` | 电台 - 详情 |  |
| `/dj/program` | 电台 - 节目 |  |
| `/dj/program/detail` | 电台 - 节目详情 |  |
| `/record/recent/song` | 最近播放-歌曲 |  |
| `/song/like/check` | 歌曲是否喜爱 |  |
| `/song/like` | 喜欢歌曲 - 新版 |  |

### P0 · 优先接入（插件可独立完成，1–3 天）

> 2026-12-05 已在 0.5.0 落地全部 P0 组：新碟上架用 `/album/new`（覆盖 `/top/album`、`/album/newest`）；歌单广场用 `/playlist/list`、`/playlist/catalogue`、`/playlist/hottags`、`/playlist/highquality/list`（覆盖 `/top/playlist`、`/playlist/catlist`、`/playlist/hot`、`/playlist/highquality/tags`）；关注新歌用 eapi `/api/sub/artist/new/works/song-mv/list/v2`（`/artist/new/song`、`/artist/new/mv` 实测 404，播放全部不需要）；歌单导入用 `/playlist/import/name/task/create` 与 `/playlist/import/task/status/v2`；推荐新音乐用 `/personalized/newsong`。以下表项保留为接口对照记录。

| 接口 | 名称 | 落地说明 |
| --- | --- | --- |
| `/playlist/catlist` | 歌单分类 | 分类筛选 + 精品歌单 |
| `/playlist/hot` | 热门歌单分类 | 分类筛选 + 精品歌单 |
| `/top/playlist` | 歌单 ( 网友精选碟 ) | 分类筛选 + 精品歌单 |
| `/playlist/highquality/tags` | 精品歌单标签列表 | 分类筛选 + 精品歌单 |
| `/top/playlist/highquality` | 获取精品歌单 | 分类筛选 + 精品歌单 |
| `/top/album` | 新碟上架 | 独立 browse 页，按地区 |
| `/album/new` | 全部新碟 | 独立 browse 页，按地区 |
| `/album/newest` | 最新专辑 | 独立 browse 页，按地区 |
| `/personalized/newsong` | 推荐新音乐 | 首页卡片 |
| `/artist/new/song` | 关注歌手新歌 | 关注页/首页卡片，需登录 |
| `/artist/new/song/playall` | 关注歌手最近新歌 - 播放全部 | 关注页/首页卡片，需登录 |
| `/artist/new/song/mv/list/v2` | 关注歌手新作品（歌曲/MV） | 关注页/首页卡片，需登录 |
| `/artist/new/mv` | 关注歌手新 MV | 关注页/首页卡片，需登录 |
| `/playlist/import/name/task/create` | 歌单导入 - 元数据/文字/链接导入 | 链接/文字导入到网易账号，页面轮询任务 |
| `/playlist/import/task/status` | 歌单导入 - 任务状态 | 链接/文字导入到网易账号，页面轮询任务 |

### P1 · 值得接入（需要入口或交互设计，2–5 天）

> 2026-12-05 批次 7 已在 0.6.1 落地：其他版本（同名搜索找翻唱/Live，宿主「其他版本」按钮可用；官方 copyright 接口只回原曲信息，没有候选列表）、首页圆形快捷入口（home 返回 circles:true 的 Links，宿主 Section 已加字段，渲染待前端）、每日风格推荐设置（读取 `/api/homepage/daily/song/config/get`，点击即写 `/api/homepage/daily/song/tag/save`）、DIFM 我的收藏与收藏/取消收藏（已用真实账号收藏再取消验证）。插播相似 `/song/simi/get` 按用户要求不做；首页 dragon ball 接口实测返回空数组，改为本地固定入口。

> 2026-12-05 批次 6 已在 0.6.0 落地：每日风格推荐（eapi `/api/homepage/category/daily/song/list`，30 首并按已设置的风格显示副标题）、私人 DJ（eapi `/api/aidj/content/rcmd/info`，只取歌曲资源，主持语音跳过）、DIFM 频道（`/api/dj/difm/all/style/channel` 与 `/api/dj/difm/playing/tracks/list`），DIFM 曲目取流时按频道重新拿带签名直链。音乐日历实测只返回演出（CONCERT）事件、与日期无关，暂不接入；收藏/取消收藏频道属于写操作，未做。

> 2026-12-05 批次 5 已在 0.5.6 落地：历史日推改为本地留档。登录后打开「发现音乐」或「每日推荐」会把当天推荐写入插件存储（`dailyHistory`，最多 120 天），历史页合并本地日期与官方日期，详情优先读本地，没有黑胶也能回看；官方接口失败静默跳过。

> 2026-12-05 批次 4 已在 0.5.5 落地：首页发现 block（`/api/homepage/block/page`），把可渲染的歌单、歌曲、专辑、歌手拆成 section 并跨区块去重合并；播客、视频、话题、外部小程序类型跳过。音乐日历先以 block 内的专辑/歌手形式出现，独立日历页（`/api/mcalendar/detail`）仍需登录态。

> 2026-12-05 批次 3 已在 0.5.4 落地（插件侧）：专辑/歌单/播客评论的 `commentsOf`/`likeCommentOf`/`postCommentOf`（资源线程 `R_AL_3_`、`A_PL_0_`、`A_DJ_1_`）；歌手页追加相似歌手区块，歌单页追加相关歌单/相似歌单区块；宿主新增 `ArtistPage.Sections`、`Playlist.Sections`、`music.ResourceCommenter`、`music.AlternativeFinder`。宿主页面渲染由前端助手实现，尚未发版。

> 2026-12-05 批次 2 已在 0.5.3 落地：曲风浏览（`/api/tag/list/get` 与 `/api/style-tag/home/{head,song,album,playlist,artist}`），一级曲风下挂二级标签，详情页按歌曲/专辑/歌单/歌手分组。每日风格推荐的 3 个接口走 xeapi 且需要登录态，暂不接入。

> 2026-12-05 批次 1 已在 0.5.3 落地：热搜榜（`/api/hotsearchlist/get`、`/api/search/defaultkeyword/get`，点词进插件内综合结果页）、历史日推（`/api/discovery/recommend/songs/history/recent` 与 detail）、歌手分类（`/api/v1/artist/list`）、新歌速递（`/api/v1/discovery/new/songs`），四个入口都挂在发现页。真实网络已验证页面可返回数据；历史日推在无黑胶或没有记录的时候显示空状态。

| 接口 | 名称 | 落地说明 |
| --- | --- | --- |
| `/artist/list` | 歌手分类列表 | 新歌速递、按分类找歌手 |
| `/related/playlist` | 相关歌单 | 歌手页/歌单页延伸 |
| `/song/url/match` | 直接获取灰色歌曲链接 | 不可播时找替代版本/直链 |
| `/search/default` | 默认搜索关键词 | 热搜与默认词 |
| `/search/hot` | 热搜列表(简略) | 热搜与默认词 |
| `/search/hot/detail` | 热搜列表(详细) | 热搜与默认词 |
| `/top/song` | 新歌速递 | 新歌速递、按分类找歌手 |
| `/homepage/block/page` | 首页-发现 | 更接近官方首页 |
| `/homepage/dragon/ball` | 首页-发现-圆形图标入口列表 | 更接近官方首页 |
| `/comment/album` | 专辑评论 | 专辑/歌单/节目评论 |
| `/comment/playlist` | 歌单评论 | 专辑/歌单/节目评论 |
| `/comment/dj` | 电台节目评论 | 专辑/歌单/节目评论 |
| `/simi/artist` | 获取相似歌手 | 歌手页/歌单页延伸 |
| `/simi/playlist` | 获取相似歌单 | 歌手页/歌单页延伸 |
| `/history/recommend/songs` | 获取历史日推可用日期列表 | 回看往期每日推荐 |
| `/history/recommend/songs/detail` | 获取历史日推详情数据 | 回看往期每日推荐 |
| `/personalized/djprogram` | 推荐电台 | 播客详情/分类/榜单/推荐 |
| `/program/recommend` | 推荐节目 | 播客详情/分类/榜单/推荐 |
| `/personalized/privatecontent` | 独家放送(入口列表) | 播客详情/分类/榜单/推荐 |
| `/personalized/privatecontent/list` | 独家放送列表 | 播客详情/分类/榜单/推荐 |
| `/dj/personalize/recommend` | 电台个性推荐 | 播客详情/分类/榜单/推荐 |
| `/dj/hot` | 热门电台 | 播客详情/分类/榜单/推荐 |
| `/dj/program/toplist` | 电台 - 节目榜 | 播客详情/分类/榜单/推荐 |
| `/dj/toplist/pay` | 电台 - 付费精品 | 播客详情/分类/榜单/推荐 |
| `/dj/program/toplist/hours` | 电台 - 24 小时节目榜 | 播客详情/分类/榜单/推荐 |
| `/dj/toplist/hours` | 电台 - 24 小时主播榜 | 播客详情/分类/榜单/推荐 |
| `/dj/toplist/newcomer` | 电台 - 主播新人榜 | 播客详情/分类/榜单/推荐 |
| `/dj/toplist/popular` | 电台 - 最热主播榜 | 播客详情/分类/榜单/推荐 |
| `/dj/toplist` | 电台 - 新晋电台榜/热门电台榜 | 播客详情/分类/榜单/推荐 |
| `/dj/radio/hot` | 电台 - 类别热门电台 | 播客详情/分类/榜单/推荐 |
| `/dj/recommend` | 电台 - 推荐 | 播客详情/分类/榜单/推荐 |
| `/dj/catelist` | 电台 - 分类 | 播客详情/分类/榜单/推荐 |
| `/dj/category/list` | 电台 - 分类列表(新版) | 播客详情/分类/榜单/推荐 |
| `/dj/recommend/type` | 电台 - 分类推荐 | 播客详情/分类/榜单/推荐 |
| `/dj/paygift` | 电台 - 付费精选 | 播客详情/分类/榜单/推荐 |
| `/dj/category/excludehot` | 电台 - 非热门类型 | 播客详情/分类/榜单/推荐 |
| `/dj/category/recommend` | 电台 - 推荐类型 | 播客详情/分类/榜单/推荐 |
| `/dj/today/perfered` | 电台 - 今日优选 | 播客详情/分类/榜单/推荐 |
| `/calendar` | 音乐日历 | 按日期看发行 |
| `/style/list` | 曲风列表 | 按曲风浏览/每日风格推荐 |
| `/style/preference` | 曲风偏好 | 按曲风浏览/每日风格推荐 |
| `/style/detail` | 曲风详情 | 按曲风浏览/每日风格推荐 |
| `/style/song` | 曲风-歌曲 | 按曲风浏览/每日风格推荐 |
| `/style/album` | 曲风-专辑 | 按曲风浏览/每日风格推荐 |
| `/style/playlist` | 曲风-歌单 | 按曲风浏览/每日风格推荐 |
| `/style/artist` | 曲风-歌手 | 按曲风浏览/每日风格推荐 |
| `/aidj/content/rcmd` | 私人 DJ | 连续推荐模式 |
| `/voicelist/search` | 播客列表 | 播客详情/分类/榜单/推荐 |
| `/voicelist/list` | 播客声音列表 | 播客详情/分类/榜单/推荐 |
| `/voicelist/list/search` | 播客声音搜索 | 播客详情/分类/榜单/推荐 |
| `/voice/detail` | 播客声音详情 | 播客详情/分类/榜单/推荐 |
| `/voicelist/trans` | 播客声音排序 | 播客详情/分类/榜单/推荐 |
| `/voicelist/detail` | 播客列表详情 | 播客详情/分类/榜单/推荐 |
| `/djRadio/top` | 电台排行榜获取 | 播客详情/分类/榜单/推荐 |
| `/voice/lyric` | 获取声音歌词 | 播客详情/分类/榜单/推荐 |
| `/playlist/detail/rcmd/get` | 相关歌单推荐 | 歌手页/歌单页延伸 |
| `/dj/difm/all/style/channel` | DIFM电台 - 分类 | 推荐流 + 收藏频道 |
| `/dj/difm/subscribe/channels/get` | DIFM电台 - 收藏列表 | 推荐流 + 收藏频道 |
| `/dj/difm/channel/subscribe` | DIFM电台 - 收藏频道 | 推荐流 + 收藏频道 |
| `/dj/difm/channel/unsubscribe` | DIFM电台 - 取消收藏频道 | 推荐流 + 收藏频道 |
| `/dj/difm/playing/tracks/list` | DIFM电台 - 播放列表 | 推荐流 + 收藏频道 |
| `/song/copyright/rcmd` | 灰色歌曲的其他版本推荐 | 不可播时找替代版本/直链 |
| `/song/simi/get` | 插播相似歌曲 | 连续播放补歌 |
| `/recommend/category/songs` | 每日指定风格歌曲推荐 | 按曲风浏览/每日风格推荐 |
| `/recommend/category/configs` | 获取每日指定风格歌曲推荐的风格列表 | 按曲风浏览/每日风格推荐 |
| `/recommend/category/config` | 设置每日指定风格歌曲推荐的风格 | 按曲风浏览/每日风格推荐 |

### P2 · 等宿主能力（当前插件层做不了）

| 接口 | 名称 | 落地说明 |
| --- | --- | --- |
| `/video/sub` | 收藏视频 | 需宿主视频能力 |
| `/mv/sub` | 收藏/取消收藏 MV | 需宿主插件 MV 能力 |
| `/mv/sublist` | 收藏的 MV 列表 | 需宿主插件 MV 能力 |
| `/playlist/video/recent` | 最近播放的视频 | 需宿主视频能力 |
| `/comment/floor` | 楼层评论 | 宿主评论只支持一级 |
| `/comment/mv` | mv 评论 | 需宿主插件 MV 能力 |
| `/comment/video` | 视频评论 | 需宿主视频能力 |
| `/comment/info/list` | 评论统计数据 | 宿主评论只支持一级 |
| `/comment/hot` | 热门评论 | 宿主评论只支持一级 |
| `/comment/new` | 新版评论接口 | 宿主评论只支持一级 |
| `/banner` | banner | 宿主首页无轮播位 |
| `/artist/mv` | 获取歌手 mv | 需宿主插件 MV 能力 |
| `/simi/mv` | 相似 mv | 需宿主插件 MV 能力 |
| `/top/artists` | 热门歌手 | 需要歌手列表页 |
| `/mv/all` | 全部 mv | 需宿主插件 MV 能力 |
| `/mv/first` | 最新 mv | 需宿主插件 MV 能力 |
| `/mv/exclusive/rcmd` | 网易出品 mv | 需宿主插件 MV 能力 |
| `/personalized/mv` | 推荐 mv | 需宿主插件 MV 能力 |
| `/top/mv` | mv 排行 | 需宿主插件 MV 能力 |
| `/mv/detail` | 获取 mv 数据 | 需宿主插件 MV 能力 |
| `/mv/detail/info` | 获取 mv 点赞转发评论数数据 | 需宿主插件 MV 能力 |
| `/mv/url` | mv 地址 | 需宿主插件 MV 能力 |
| `/video/group/list` | 获取视频标签列表 | 需宿主视频能力 |
| `/video/category/list` | 获取视频分类列表 | 需宿主视频能力 |
| `/video/group` | 获取视频标签/分类下的视频 | 需宿主视频能力 |
| `/video/timeline/all` | 获取全部视频列表 | 需宿主视频能力 |
| `/video/timeline/recommend` | 获取推荐视频 | 需宿主视频能力 |
| `/related/allvideo` | 相关视频 | 需宿主视频能力 |
| `/video/detail` | 视频详情 | 需宿主视频能力 |
| `/video/detail/info` | 获取视频点赞转发评论数数据 | 需宿主视频能力 |
| `/video/url` | 获取视频播放地址 | 需宿主视频能力 |
| `/user/cloud/detail` | 云盘数据详情 | 上传/删除需文件权限 |
| `/user/cloud/del` | 云盘歌曲删除 | 上传/删除需文件权限 |
| `/cloud` | 云盘上传 | 上传/删除需文件权限 |
| `/cloud/match` | 云盘歌曲信息匹配纠正 | 上传/删除需文件权限 |
| `/cloud/lyric/get` | 获取云盘歌词 | 上传/删除需文件权限 |
| `/mlog/mycollect` | 我收藏的播客(按时间分页) | 需宿主视频能力 |
| `/mlog/url` | 获取 mlog 播放地址 | 需宿主视频能力 |
| `/mlog/to/video` | 将 mlog id 转为视频 id | 需宿主视频能力 |
| `/mlog/music/rcmd` | 歌曲相关视频 | 需宿主视频能力 |
| `/artist/video` | 获取歌手视频 | 需宿主视频能力 |
| `/record/recent/video` | 最近播放-视频 | 宿主最近播放类型有限 |
| `/record/recent/voice` | 最近播放-声音 | 宿主最近播放类型有限 |
| `/record/recent/playlist` | 最近播放-歌单 | 宿主最近播放类型有限 |
| `/record/recent/album` | 最近播放-专辑 | 宿主最近播放类型有限 |
| `/record/recent/dj` | 最近播放-播客 | 宿主最近播放类型有限 |
| `/voice/delete` | 播客删除 | 上传需文件权限 |
| `/voice/upload` | 播客上传声音 | 上传需文件权限 |
| `/summary/annual` | 年度听歌报告 | 等宿主统计页 |
| `/personal/fm/mode` | 私人 FM 模式选择 | 私人 FM 模式选择 |
| `/recent/listen/list` | 最近听歌列表 | 需要宿主最近播放扩展 |
| `/cloud/import` | 云盘导入歌曲 | 上传/删除需文件权限 |
| `/listen/data/year/report` | 听歌足迹 - 年度听歌足迹 | 等宿主统计页 |
| `/listen/data/today/song` | 听歌足迹 - 今日收听 | 等宿主统计页 |
| `/listen/data/song/play/rank` | 听歌足迹 - 歌曲播放排行 | 等宿主统计页 |
| `/listen/data/total` | 听歌足迹 - 总收听时长 | 等宿主统计页 |
| `/listen/data/realtime/report` | 听歌足迹 - 本周/本月收听时长 | 等宿主统计页 |
| `/listen/data/report` | 听歌足迹 - 周/月/年收听报告 | 等宿主统计页 |
| `/broadcast/category/region/get` | 广播电台 - 分类/地区信息 | 直播流需宿主支持 |
| `/broadcast/channel/collect/list` | 广播电台 - 我的收藏 | 直播流需宿主支持 |
| `/broadcast/channel/currentinfo` | 广播电台 - 电台信息 | 直播流需宿主支持 |
| `/broadcast/channel/list` | 广播电台 - 全部电台 | 直播流需宿主支持 |
| `/broadcast/sub` | 广播电台 - 收藏/取消收藏电台 | 直播流需宿主支持 |
| `/banner/v3` | 首页轮播（v3） | 宿主首页无轮播位 |
| `/voicelist/my/created` | 我创建的播客声音 | 上传需文件权限 |
| `/sati/timescene/resources/get` | 助眠解压 - 特定时间场景下的推荐资源 | 助眠/跑步场景 |
| `/sati/tag/list` | 助眠解压 - 标签列表 | 助眠/跑步场景 |
| `/sati/resource/list` | 助眠解压 - 获取标签下资源列表 | 助眠/跑步场景 |
| `/sati/resource/list/more` | 助眠解压 - 查看同类推荐 | 助眠/跑步场景 |
| `/sati/resource/sub/list` | 助眠解压 - 收藏列表 | 助眠/跑步场景 |
| `/sati/resource/sub` | 助眠解压 - 收藏 | 助眠/跑步场景 |
| `/radio/sport/get` | 跑步漫游 | 助眠/跑步场景 |
| `/song/cloud/download` | 直接获取云盘歌曲下载链接 | 上传/删除需文件权限 |

### P3 · 明确不做（账号、社交、运营、音乐人后台）

**账号与安全**

`/login/cellphone` 登录；`/captcha/sent` 发送验证码；`/captcha/sent/v1` 新版发送验证码；`/captcha/verify` 验证验证码；`/register/cellphone` 注册(修改密码)；`/cellphone/existence/check` 检测手机号码是否已注册；`/activate/init/profile` 初始化昵称；`/nickname/check` 重复昵称检测；`/rebind` 更换绑定手机；`/user/detail` 获取用户详情；`/user/subcount` 获取用户信息 , 歌单，收藏，mv, dj 数量；`/user/level` 获取用户等级信息；`/user/binding` 获取用户绑定信息；`/user/replacephone` 用户绑定手机；`/user/update` 更新用户信息；`/avatar/upload` 更新头像；`/pl/count` 私信和通知接口；`/countries/code/list` 国家编码列表；`/setting` 设置；`/batch` batch 批量请求接口；`/inner/version` 内部版本接口；`/lbs/city/code` 多级行政区划数据；`/device/list` 获取在线设备列表；`/captcha/safe/sent` 发送安全验证码；`/device/kickoff` 强制下线设备；`/deviceinfo/center/upload` 上报设备中心设备名称

**工具与旧版**

`/playlist/update` 更新歌单；`/playlist/desc/update` 更新歌单描述；`/playlist/tags/update` 更新歌单标签；`/playlist/cover/update` 歌单封面上传；`/playlist/order/update` 调整歌单顺序；`/playlist/update/playcount` 歌单更新播放量；`/song/url/v1/302` 302到音乐 url - 新版；`/search/multimatch` 搜索多重匹配；`/playlist/track/add` 收藏视频到视频歌单；`/playlist/track/delete` 删除视频歌单里的视频；`/recommend/songs/dislike` 每日推荐歌曲-不感兴趣；`/top/list` 排行榜详情；`/toplist/artist` 歌手榜；`/dj/banner` 电台 banner；`/audio/match` 听歌识曲；`/get/userids` 根据 nickname 获取 userid；`/search/match` 本地歌曲文件匹配网易云歌曲信息；`/user/playlist/create` 用户的创建歌单列表；`/user/playlist/collect` 用户的收藏歌单列表；`/search/suggest/mobile` 搜索联想词（App 移动端版）；`/search/song/list/page` 新版单曲搜索（分页）；`/search/lyric` 按歌词搜索；`/search/suggest/pc` 搜索建议 - PC端；`/chart/detail` 指定维度音乐排行榜详情；`/chart/song/detail` 指定维度音乐排行榜列表

**社交与动态**

`/user/comment/history` 获取用户历史评论；`/user/dj` 获取用户电台；`/user/follows` 获取用户关注列表；`/user/followeds` 获取用户粉丝列表；`/user/event` 获取用户动态；`/user/event/all` 获取当前登录用户的全部可枚举动态；`/event/privacy` 修改动态可见权限；`/event/forward` 转发用户动态；`/event/del` 删除用户动态；`/share/resource` 分享文本、歌曲、歌单、mv、电台、电台节目到动态；`/comment/event` 获取动态评论；`/follow` 关注/取消关注用户；`/hot/topic` 获取热门话题；`/topic/detail` 获取话题详情；`/topic/detail/event/hot` 获取话题详情热门动态；`/comment/hotwall/list` 云村热评(官方下架,暂不能用)；`/event` 获取动态列表；`/topic/sublist` 收藏的专栏；`/hug/comment` 抱一抱评论；`/comment/hug/list` 评论抱一抱列表；`/resource/like` 资源点赞( MV,电台,视频)；`/playlist/mylike` 获取点赞过的视频；`/simi/user` 获取最近 5 个听了这首歌的用户；`/dislike/list` 获取不感兴趣歌曲列表；`/fm_trash` 垃圾桶；`/dj/subscriber` 电台订阅者列表；`/user/audio` 用户电台；`/msg/private` 通知 - 私信；`/send/text` 发送私信；`/send/song` 发送私信(带歌曲)；`/send/album` 发送私信(带专辑)；`/send/playlist` 发送私信(带歌单)；`/msg/recentcontact` 最近联系人；`/msg/comments` 通知 - 评论；`/msg/forwards` 通知 - @我；`/msg/notices` 通知 - 通知；`/artist/fans` 歌手粉丝；`/artist/follow/count` 歌手粉丝数量；`/sheet/list` 乐谱列表；`/sheet/preview` 乐谱内容；`/starpick/comments/summary` 云村星评馆 - 简要评论；`/music/first/listen/info` 回忆坐标；`/verify/getQr` 验证接口-二维码生成；`/verify/qrcodestatus` 验证接口-二维码检测；`/ugc/album/get` 专辑简要百科信息；`/ugc/song/get` 歌曲简要百科信息；`/ugc/artist/get` 歌手简要百科信息；`/ugc/mv/get` mv 简要百科信息；`/ugc/artist/search` 搜索歌手；`/ugc/detail` 用户贡献内容；`/ugc/user/devote` 用户贡献条目、积分、云贝数量；`/user/follow/mixed` 当前账号关注的用户/歌手；`/user/mutualfollow/get` 用户是否互相关注；`/user/medal` 用户徽章；`/user/social/status` 用户状态；`/user/social/status/support` 用户状态 - 支持设置的状态；`/user/social/status/rcmd` 用户状态 - 相同状态的用户；`/user/social/status/edit` 用户状态 - 编辑；`/event/search` 动态搜索；`/comment/default/text` 评论默认文案；`/comment/hotwall/square/info` 热评墙广场信息；`/comment/report` 举报评论；`/rep/ugc/user/get` 云小编 - 获取用户详情；`/rep/ugc/user/sign` 云小编 - 每日签到；`/rep/ugc/user/vip` 云小编 - 查询会员任务状态；`/rep/ugc/activity/get` 云小编 - 活动信息；`/thinktank/audit/resource/detail` 云小编 - 获取任务；`/thinktank/audit/resource/update` 云小编 - 提交任务；`/rep/ugc/activity/collect` 云小编 - 领取任务积分；`/rep/ugc/user/collect-vip` 云小编 - 领取一日会员；`/fans/group/user/groups` 获取用户乐迷团列表；`/fans/group/detail` 获取乐迷团详情；`/fans/group/user/group/detail` 获取用户在乐迷团的详情；`/fans/group/feed/recommend` 获取乐迷团推荐笔记

**百科与元数据**

`/playlist/detail/dynamic` 歌单详情动态；`/playlist/subscribers` 歌单收藏者；`/album/detail/dynamic` 专辑动态信息；`/artist/desc` 获取歌手描述；`/song/wiki/summary` 音乐百科 - 简要信息；`/song/wiki/info` 音乐百科；`/artist/detail/dynamic` 歌手详情动态

**会员与运营**

`/daily_signin` 签到；`/sign/happy/info` 乐签信息；`/album/list` 数字专辑-新碟上架；`/album_songsaleboard` 数字专辑&数字单曲-榜单；`/album/list/style` 数字专辑-语种风格馆；`/album/detail` 数字专辑详情；`/digitalAlbum/purchased` 我的数字专辑；`/digitalAlbum/ordering` 购买数字专辑；`/yunbei` 云贝；`/yunbei/today` 云贝今日签到信息；`/yunbei/sign` 云贝签到；`/yunbei/info` 云贝账户信息；`/yunbei/tasks` 云贝所有任务；`/yunbei/tasks/todo` 云贝 todo 任务；`/yunbei/task/finish` 云贝完成任务；`/yunbei/task/list/v1` 云贝广告任务 - 今日任务状态；`/yunbei/task/recommend/song` 云贝广告任务 - 获取推荐歌曲；`/yunbei/task/finish/v1` 云贝广告任务 - 完成任务领取云贝；`/yunbei/tasks/receipt` 云贝收入；`/yunbei/tasks/expense` 云贝支出；`/yunbei/rcmd/song` 云贝推歌；`/yunbei/rcmd/song/history` 云贝推歌历史记录；`/song/purchased` 已购单曲；`/vip/growthpoint` vip 成长值；`/vip/growthpoint/details` vip 成长值获取记录；`/vip/tasks` vip 任务；`/vip/growthpoint/get` 领取 vip 成长值；`/vip/growthpoint/getall` 一键领取所有 vip 成长值；`/digitalAlbum/detail` 数字专辑详情；`/digitalAlbum/sales` 数字专辑销量；`/vip/info` 获取 VIP 信息；`/vip/info/v2` 获取 VIP 信息(app 端)；`/playlist/privacy` 公开隐私歌单；`/song/download/url` 获取客户端歌曲下载 url；`/signin/progress` 签到进度；`/vip/timemachine` 黑胶时光机；`/song/music/detail` 歌曲音质详情；`/song/red/count` 歌曲红心数量；`/album/privilege` 获取专辑歌曲的音质；`/song/download/url/v1` 获取客户端歌曲下载链接 - 新版；`/song/downlist` 会员下载歌曲记录；`/song/monthdownlist` 会员本月下载歌曲记录；`/song/singledownlist` 已购买单曲；`/song/dynamic/cover` 歌曲动态封面；`/song/chorus` 副歌时间；`/song/lyrics/mark` 歌词摘录 - 歌词摘录信息；`/song/lyrics/mark/user/page` 歌词摘录 - 我的歌词本；`/song/lyrics/mark/add` 歌词摘录 - 添加/修改摘录歌词；`/song/lyrics/mark/del` 歌词摘录 - 删除摘录歌词；`/vip/sign` 黑胶乐签打卡；`/vip/sign/info` 黑胶乐签未来打卡信息；`/song/creators` 歌曲创作者信息；`/vip/task/v1` 会员任务 - 新版；`/vip/sign/detail` 黑胶乐签详情；`/vip/sign/history` 黑胶乐签历史；`/ad/get` 获取广告；`/ad/listening/rights/gain` 看广告领取权益（免费听歌时长 / 云贝等）；`/ad/listening/rights` 获取免费听时长状态；`/middle/play/lottery/remain/chance` 云小编 - 剩余抽奖次数；`/middle/play/do/lottery` 云小编 - 每日抽奖

**音乐人与云小编**

`/musician/data/overview` 音乐人数据概况；`/musician/play/trend` 音乐人播放趋势；`/musician/tasks` 音乐人任务；`/musician/tasks/new` 音乐人任务(新)；`/musician/vip/tasks` 音乐人黑胶会员任务；`/musician/cloudbean` 账号云豆数；`/musician/cloudbean/obtain` 领取云豆；`/musician/sign` 音乐人签到
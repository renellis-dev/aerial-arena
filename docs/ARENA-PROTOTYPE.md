# 异步挑战原型

使用 0.31.1 / 0837243 的模拟基线、Node 24 和锁文件中的依赖。命令行只跑可信程序，独立浏览器进程也没有赛事服务所需的宿主资源隔离。所有演示均在本机完成。

## 从两个示例开赛

在仓库根目录安装依赖后运行以下命令。先把原有示例封成飞行员文件，再加入内置三档。再次开赛换一个空输出目录，已有示例无需重复封装。

```sh
node tools/league-examples.mjs .cache/league-pilots
node tools/league.mjs .cache/league-pilots --builtin=rookie,hunter,ace --out=.cache/node-cup
```

- 目录内的 `*.pilot.js` 按文件名排序，然后追加指定的内置选手。每对选手打两局，第二局换座，机型和整备跟随选手。按配对顺序分别循环取 `--maps=coast,city` 和 `--seeds=0,10,20` 的值。默认六图轮转，种子从零递增。一次双循环不覆盖地图与开局的所有组合。
- 每局写出 `0001.sortie.json` 等并回读校验，全部通过才写 `league.json`。每对的 `wins` 顺序对应 `players` 和 `versions`，单场 `winner` 取蓝 0、红 1、平 2。允许同呼号不同文件版本，拒绝重复 SHA-256。
- 全员从 1500 开始，按一个 Elo 计分期同时更新。每对贡献 `32 × (两局平均得分 − 0.5)`，每局胜、平、负各得 1、0.5、0 分。固定赛果换结算顺序不改分。更换文件排序可能改变开局分配。
- `rating` 显示分数 ± 95% 保守半宽，数值另存于 `elo` 和 `eloPlusMinus95`。按地图和种子分组，同开局出现 w 对就赋权 w，换座两局计一对。假设各组独立，Hoeffding 半宽为 `32 × sqrt(ln(40) × Σw² / 2)`，向上取到百分位。它描述本批开局抽样带来的计分波动。小样本可宽过理论分差，固定赛程无法保证随机独立，不能据此推断长期实力。
- contact 统计发生过接触的局数，collisionEnd 是相撞结局，timeLimit 是达到时限，quietEnd 是末段至少 30 秒没有机况下降。这些可以重叠。faultEvents 统计全部程序故障，timeoutEvents 和 matchLimitEvents 分别统计单次和整局超限。

## 体检、额度和原开局复赛

```sh
node tools/league.mjs --preflight .cache/league-pilots/pilot.pilot.js --budget=50 --match-budget=50000
node tools/league.mjs .cache/league-pilots --rematch=.cache/node-cup/0001.sortie.json --snapshots --out=.cache/control
node tools/avoidance-study.mjs .cache/avoidance 4
node tools/league.mjs .cache/league-pilots --rematch=.cache/node-cup/0001.sortie.json --blue=.cache/avoidance/avoid-lead.pilot.js --out=.cache/changed
```

- CLI 体检固定对手 hunter，coast 11011 蓝席、pillars 17171 红席各最多 200 个决策时隙。提前终局即停，有故障退出码为 1。浏览器赛程工具也支持此命令。工坊「检验并保存」仍是原来的两秒试飞。
- 默认每席每局一个 QuickJS 实例，单次决策第 50 次中断回调停止，加载用六倍额度。含加载的整局中断总数达到 50000 也停止，同时触发优先记整局。两个数字都是试案。日常游戏仍用墙钟。用 `node tools/brain-budget.mjs` 测本机回调序列和三类 14 ms 负载，不能把回调等价换算为毫秒或字节码条数。预算不隔离宿主，也不会禁用时间和随机源。内置席直接运行，无 QuickJS 额度。
- `--rematch` 先严格验证原录像，再从原开局重新运行程序。未换席按原 SHA-256 在目录中找源码，内置席按档位恢复。可传 `--blue`、`--red` 任意一方或双方的文件路径。地图、种子、座位、机型、整备和预算固定。格式 1 没有整局额度，用最大安全整数兼容。汇总保留新旧身份和结果，不入榜。
- 避战实验把 `examples/avoid-lead.js` 追加到示例 A，生成可参赛文件和 `study.json`。上述命令按每图 4 个种子与内置三档、示例 B 换座，逐局比较原版与领先后避战版。改用 `node tools/avoidance-study.mjs .cache/late 4 late` 只在最后 30 秒领先时切换。两种实验均另算到时判平和按机况差折分的结果，游戏规则不变。

## 浏览器同环境录制

完整状态严格校验。即便版本相同，Node 与浏览器的数学函数也可能在末位不同。正式归档应保留比赛环境、代码、依赖、离线构建和录像。需要在浏览器回看时可选用相同浏览器无画面跑赛程，单独安装到本机缓存即可。默认 Node 赛程和游戏构建不需要 Playwright。

```sh
npm install --prefix .cache/browser --no-save playwright-core@1.66.0
node .cache/browser/node_modules/playwright-core/cli.js install chromium --only-shell
node tools/league-browser.mjs chromium .cache/league-pilots --builtin=rookie,hunter,ace --out=.cache/browser-cup
node tools/league-browser.mjs chromium --verify .cache/browser-cup
```

也可安装并指定 firefox，或用环境变量 `ARENA_BROWSER` 选择已有的对应浏览器可执行文件。校验失败会列出所有失败场次并返回非零。不同环境重新开赛是另一批比赛，不能拿它替换旧局或覆盖原哈希。

定位差异可用以下命令。第一条对同一份 Node 录像二分查找首个分叉帧，用源码位置与数学调用替换验证成因。第二条按原动作重新模拟，在每步后对状态保留 6 或 9 位小数，比较校验点及原终局帧的结果。两个脚本都只做诊断，不修改原始录像或游戏。

```sh
node tools/trace-sortie.mjs chromium .cache/node-cup/0001.sortie.json 600
node tools/precision-study.mjs chromium .cache/node-cup
```

## 飞行员与录像

```js
/* @aerial-pilot
callsign: 白鹞
author: someone
jet: raven
gun: classic
pack: MMSSFF--
engine: 0.31.1
*/
function pilot(view){ return {thrust: 0.4} }
```

六个字段各一行，整备按游戏八格规则校验。完整 UTF-8 文本含注释头、BOM 和换行一起计算 SHA-256。程序接口见 [BOT.md](../BOT.md)。内置席用基线提交和档位标识生成身份。

`src/sortie.ts` 的 recordSortie 返回录像和终局。replaySortie 只读清洗后的动作，每 6 帧取一次，每 600 帧及终局检查完整状态与输入段的 SHA-256。检查失败给出第一个失败的校验点。请保留原始字段顺序。哈希用于发现差异，不能证明签发者身份。forkSortie 校验整局并返回终局前指定帧的独立副本。原程序的闭包没有保存在录像里。

新写格式 2，保留格式 1 的读取与校验。赛程在每份文件标明录制环境 `runtime`。终局 `result` 增加两席机况 `life` 和最后一次完整状态的 `stateHash`。故障记入 `events`，公开帧、席位、阶段与类别，超限另记计量单位、用量和额度。类别为 `timeout`、`match_cpu_limit`、`invalid`、`crash`、`output_limit`、`oom`。故障席从该时隙起给空操作，照常结算。文件配置错误、裁判错误和读写错误仍会停止赛程。

传 `--snapshots` 可在每个校验点附完整状态。调用 `snapshotAtOrBefore(sortie,tick)` 只校验并解码该帧及之前最近的快照，无需步进，找不到返回 undefined。它适合快速预览。正式回放与接管仍从头校验。快照不包含程序、VM 和渲染资源。

## 只在指定网址显示文件按钮

构建后给正常入口加 `?arena=1`，直接打开程序工坊。后台验证用 `?silent=1&arena=1&frame=607`。普通地址不显示这三个按钮。

- 导入飞行员只填入当前草稿。检查源码后再点「检验并保存」。在此入口从工坊对战，程序使用文件声明的机型和整备。编辑前先导出需要保留的草稿。
- 有注释头时按当前草稿原文导出。没有时填写呼号和作者，程序 A 取大厅蓝方配置、B 取红方。导出不执行代码。
- 打开同环境的 `*.sortie.json`，校验通过后从开头或指定帧暂停。Tab 换座，T 接管，Esc 可选「回看原局」。内置对手在分支上继续决策。自编对手按原时间读取录像动作，到原局末尾后给空操作，不会响应玩家改线。要和真实程序比赛，请导入飞行员文件并点「我来挑战」。

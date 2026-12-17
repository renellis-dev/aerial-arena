# 异步挑战原型

使用 0.31.1 / 0837243 的模拟基线、Node 24 和锁文件中的依赖。命令行只跑可信程序，独立浏览器进程也没有赛事服务所需的宿主资源隔离。所有演示均在本机完成。

## 从两个示例开赛

在仓库根目录安装依赖后运行以下命令。先把原有示例封成飞行员文件，再加入内置三档。再次开赛换一个空输出目录，已有示例无需重复封装。

```sh
node tools/league-examples.mjs .cache/league-pilots
node tools/league.mjs .cache/league-pilots --builtin=rookie,hunter,ace --out=.cache/node-cup
```

- 目录内的 `*.pilot.js` 按文件名排序，然后追加指定的内置选手。每对选手打两局，第二局换座，机型和整备跟随选手。按配对顺序分别循环取 `--maps=coast,city` 和 `--seeds=0,10,20` 的值。默认六图轮转，种子从零递增。一次双循环不覆盖地图与开局的所有组合。
- 每局写出 `0001.sortie.json` 等并回读校验，全部通过才写 `league.json`。其中的 `pairs` 给出每对选手的比赛文件及比分，`wins` 顺序对应 `players`，单场 `winner` 取蓝 0、红 1、平 2。Elo 从 1500 开始，按两局平均得分更新一次，K 为 32。分数依赖配对顺序。
- 沿用 duel 的计数。contact 是发生过接触的局数，collisionEnd 是相撞结局，timeLimit 是达到时限，quietEnd 是末段至少 30 秒没有机况下降。这些可以重叠。timeoutEvents 是程序超时事件数。
- 试用 `--budget=50`，QuickJS 在单次决策的第 50 次中断回调停止，加载用六倍额度。超时席从该刻起一直给空操作，照常结算。其他脚本错误终止赛程。日常游戏仍用墙钟。用 `node tools/brain-budget.mjs` 测本机回调序列和三类 14 ms 负载，五个分位为最小值、P10、P50、P90、最大值。回调不能等价换算为毫秒或字节码条数。

## 浏览器同环境录制

完整状态严格校验。即便版本相同，Node 与浏览器的数学函数也可能在末位不同。正式归档应保留比赛环境、代码、依赖、离线构建和录像。需要在浏览器回看时可选用相同浏览器无画面跑赛程，单独安装到本机缓存即可。默认 Node 赛程和游戏构建不需要 Playwright。

```sh
npm install --prefix .cache/browser --no-save playwright-core@1.66.0
node .cache/browser/node_modules/playwright-core/cli.js install chromium --only-shell
node tools/league-browser.mjs chromium .cache/league-pilots --builtin=rookie,hunter,ace --out=.cache/browser-cup
node tools/league-browser.mjs chromium --verify .cache/browser-cup
```

也可安装并指定 firefox，或用环境变量 `ARENA_BROWSER` 选择已有的对应浏览器可执行文件。校验失败会列出所有失败场次并返回非零。不同环境重新开赛是另一批比赛，不能拿它替换旧局或覆盖原哈希。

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

## 只在指定网址显示文件按钮

构建后给正常入口加 `?arena=1`，直接打开程序工坊。后台验证用 `?silent=1&arena=1&frame=607`。普通地址不显示这三个按钮。

- 导入飞行员只填入当前草稿。检查源码后再点「检验并保存」。在此入口从工坊对战，程序使用文件声明的机型和整备。编辑前先导出需要保留的草稿。
- 有注释头时按当前草稿原文导出。没有时填写呼号和作者，程序 A 取大厅蓝方配置、B 取红方。导出不执行代码。
- 打开同环境的 `*.sortie.json`，校验通过后从开头或指定帧暂停。Tab 换座，T 接管，Esc 可选「回看原局」。内置对手在分支上继续决策。自编对手按原时间读取录像动作，到原局末尾后给空操作，不会响应玩家改线。要和真实程序比赛，请导入飞行员文件并点「我来挑战」。

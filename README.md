# GameServer

Client → Gate → Game → Fight 的独立项目。客户端表现和战斗服务代码分别从 FightMud、FightServer 复制到本项目，共享协议也在项目内维护；构建、运行和测试不导入这些外部项目的源码。通信与战斗引擎使用 `@mosnpm/litesocket`、`@mosnpm/tb` 包。

## 目录

```text
src/
  client/
    GameClient.ts       登录、进入Game、聊天
    mudClient.ts        Mud客户端：通过Gate进入Game，再进入战斗
    mud/                从FightMud复制的终端、指令、战况与文字表现
  gate/
    GateServer.ts       对外、Game、Fight三个监听入口
    GateFights.ts       Fight注册、轮询委托、战斗路由、结果确认
  game/
    GameFights.ts       权威配置与玩家快照、开战校验、结果接收
  fight/
    FightWorker.ts      主动连接Gate，可同时承载多场独立战斗
    server.ts           战斗管理器
    shared/             本项目的战斗协议和共享类型
  GameData.ts           进程内共享只读基础表
  start.ts              dev/release配置入口
resource/               链接到../tb/resource，包含JSON和xls
vendor/                 本地战斗引擎安装包
test/
  test_mudClient.ts     Mud完整战斗链路集成测试
  fight/                战斗管理器回归测试
  mud/                  复制的Mud表现与指令单元测试
```

## 开发与运行

需要 Node.js 22+ 和 pnpm。

```sh
pnpm install
pnpm typecheck
pnpm build
pnpm test

# 同一个进程启动Gate、两个Game和两个Fight
pnpm start config/dev.json

# 另一个终端启动Mud，连接Gate的对外端口
pnpm start:mud --game 1 --player 123
```

连接后输入 `fight 361`，或者 `loadplayer 354` 选择默认攻方队伍，再输入 `fight 361`。其他指令保留 FightMud 的帮助、自动战斗、战况、技能、宠物和录像功能。使用 `--auto --line-ms 0` 可自动提交行动。多个客户端使用不同的 `--player`。

`pnpm test:mud` 运行Mud单元测试与完整链路测试，`pnpm test:fight` 运行战斗管理器回归测试。构建输出到 `lib/`，测试输出到 `.test-build/`，两者均不提交。

## 资源与依赖

`resource` 在 Windows 使用目录联接 Junction 指向 `../tb/resource`，其他平台使用目录符号链接。修改 tb 的 JSON 或 xls 只需改一份，测试资源目录也使用链接。构建和测试自动确认链接，也可单独运行 `pnpm link:resource`。现有真实资源目录不会被脚本覆盖。

战斗运行时读取 `resource/assets/json`；修改 xls 后仍需通过 tb 原有流程生成 JSON。修改战斗引擎源码后，需要重新打包并更新 `vendor` 中的引擎包；资源链接只共享资源，不自动更新已安装的引擎代码。

外部 FightMud、FightServer、FightShared 和 LiteSocket 源码目录保留。本项目客户端、服务端和共享协议均使用本地复制件。`@mosnpm/tb` 从项目内 `vendor/mosnpm-tb-0.2.9.tgz` 安装。

## 战斗流程

1. Mud连接Gate，登录并进入指定Game。
2. 开战请求由Gate转发到Game。Game验证玩家归属和战斗参数，生成唯一battleId，并打包玩家模板覆盖、队伍、战斗xls和所需表格快照。
3. Gate在规则匹配且在线的Fight连接中按 `index++ % FightNum` 分配一台。Fight确认创建成功后，Gate启用本场路由。
4. 战斗Input、Stop、Rendered走Client → Gate → Fight；战斗增量、窗口和描写确认走Fight → Gate → Client。聊天等消息继续走Game。
5. Fight结束后经Gate向原Game发送结果；Game按battleId去重、记录结果到 `GameFights.results` 和玩家的 `lastBattle`，再确认。
6. Gate收到确认后清理战斗路由、通知客户端结束。Fight在确认前保留结果并允许重试。

玩家的长期归属不切换，Game维护的 `Player.fightUsers` 可提供实际养成数据以覆盖表格模板。当前Game只记录结算结果，具体奖励与消耗可在Game结算处扩展。战斗和结算记录仍在内存中；Fight断线会将本场标记为异常取消，不迁移运行中的战斗。

## 启动配置

开发模式使用 `config/dev.json`。发布模式每个进程启动一个角色，先运行Gate：

```sh
pnpm start config/gate.json
pnpm start config/game1.json
pnpm start config/game2.json
pnpm start config/fight1.json
```

增加Fight进程时复制fight配置，并设置不同的 `fightIdStart`。

- `gate.open`：当前进程是否启动Gate。
- `gate.portGame`：Game内网端口，1–999；本地Gate允许0分配临时端口。
- `gate.portClient`：客户端端口，1000–65535；0分配临时端口。
- `gate.portFight`：Fight连接端口；本地Gate允许0，独立Fight必须填写实际端口。
- `games`：本进程启动的Game编号列表。
- `fightNum`：本进程启动的Fight数量。dev允许多个，release仅允许一个角色。
- `fightIdStart`：本进程Fight的起始编号，默认1；同一Gate下不能重复。
- `fightGlobalId`：Game和Fight共同使用的战斗规则编号，示例为2（西游）。1为PC，3为烟雨。未配置时读取GLOBAL配置。

独立进程仍连接本机地址 `127.0.0.1`。端口占用沿用LiteSocket的重试行为。启动失败清理本次创建的服务，正常运行时通过Ctrl+C或SIGTERM关闭。Game重连后的玩家状态恢复、进程崩溃后的结算恢复尚未持久化。

原战斗服务的独立IOServer入口仍可通过 `pnpm start:fight --port 8080` 使用；Mud新入口连接Gate。GLOBAL配置优先级为启动参数、进程环境变量、项目 `.env`、代码默认371；当前资源示例使用1/2/3，首次使用可将 `.env.example` 复制为 `.env`。

## 日志配置

顶层 `log` 是全局默认值。`gate.log`、`games[].log`、`fights[].log` 按字段覆盖全局值，未设置的字段继续继承：

```json
{
  "log": { "level": "info", "network": "warn" },
  "gate": {
    "open": true,
    "portGame": 100,
    "portClient": 2000,
    "portFight": 200,
    "log": { "level": "warn" }
  },
  "games": [
    { "id": 1, "log": { "network": "debug" } },
    { "id": 2 }
  ],
  "fights": [
    { "id": 1, "log": { "level": "info" } },
    { "id": 2, "log": { "level": "error" } }
  ]
}
```

以上为日志字段示例，启动配置还需设置 `mode` 和 `fightGlobalId`。完整可运行配置见 `config/dev.json`。

- `level`：启动、玩家进入/退出和战斗开始/结束等应用日志。默认 `info`。
- `network`：LiteSocket连接、协议收发及RPC明细。默认 `warn`，排查消息时对需要的服务设为 `debug`。
- 两者均支持 `debug`、`info`、`warn`、`error`、`off`。级别包含本级及更严重的日志；`off` 关闭该类输出。
- 例如上面Game1只开启自己的网络明细，应用级别仍继承全局 `info`；Game2完整继承全局配置。
- 显式提供 `fights` 时，编号和数量以该数组为准；不提供时继续支持 `fightNum` 和 `fightIdStart`，生成的Fight继承全局日志。
- 需要完全关闭某个服务的应用及网络日志时，同时设置 `level: "off"`、`network: "off"`。

默认配置不再打印网络协议大数组。启动失败仍由命令行输出错误；tb直接输出的表格校验告警不经过本项目的logger，不受此配置控制。

## 运行时日志控制台

通过 `pnpm start 配置文件` 启动后会自动打开readline控制台，无需重启服务即可调整现有logger：

```text
loglist                          列出所有logger的名字和level
loglevel GateGames debug        按名字修改单个logger
log                              列出全局和当前进程内所有服务的配置
log all debug                    开启所有服务的应用日志和网络明细
log game:1 debug network         只开启Game1的网络明细
log fight:2 error level          只修改Fight2的应用日志级别
log global warn                 修改全局默认值，保留各服务已有覆盖
log reset game:1                 恢复Game1启动时的覆盖配置
log reset                       恢复整个进程的启动日志配置
quit                             关闭本进程服务
```

目标为 `global`、`all`、`gate`、`game:编号`、`fight:编号`。最后一个类型参数支持 `level`、`network`、`all`，省略时同时修改应用和网络级别。修改只影响当前进程内存，不写回JSON配置文件。

程序调用 `start()` 不自动占用stdin；返回对象提供 `logs` 管理器（LogManager），其中 `list()` 返回已登记logger的名字和实时level，`setLevel(name, level)` 按名字调级；可通过 `startConsole(servers, input, output)` 开启控制台，当前readline实例保存在 `servers.rl`。输入EOF只关闭控制台，服务继续运行；`quit`、Ctrl+C或 `servers.stop()` 关闭服务及控制台。

LogManager只登记logger实例、名字和级别，不保存日志内容。按名字调级只影响该logger；全局修改保留logger自身的覆盖，服务级或all修改会清除对应logger覆盖，`log reset`恢复启动配置。`log`命令用于查看服务配置，`loglist`用于查看实际logger列表。

## 共享数据初始化

同进程的Game、Fight和Mud通过 `GameData.init()` 取得同一份基础表。按资源目录的真实路径缓存，目录链接与实际路径不会重复加载；读取、格式化、校验和引擎表注册只执行一次，基础表随后递归冻结。修改JSON/xls后需要重新启动进程。

`start.ts` 在创建Gate监听及服务连接之前完成数据初始化并校验全局规则。纯Gate进程不加载战斗表。独立部署的Game和Fight各自在自己的进程初始化，内存不跨进程共享；同进程服务使用同一个 `fightGlobalId`。

玩家养成覆盖保存在Game的 `Player.fightUsers`，Game打包独立委托快照；Fight为每场战斗复制数据，战斗状态与可修改快照互不共享。程序代码不要修改 `GameData.tables` 或服务的基础 `tables`。Gate连接上下文原来的GameData已改名为GateGameData，与共享表对象区分。

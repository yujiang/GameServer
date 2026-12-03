# 战斗配置示例表

所有工作簿（含formation.xlsx）的前四列固定为`id、name、desc、tags`，统一继承`XlsData`。id/name必填，desc可空白；tags列的Format填`|`，数据填写`增益|特殊`，无标签留空，导出为字符串数组或`[]`。formation表原有`Id/Name/Desc`已统一为小写，其他业务字段和分组保持原名。

当前15张战斗示例表共165条数据，另保留旧formation表19条：技能68条、Buff 29条、属性12条、队伍8条、人物描写11条、被动6条。第 1 行为中文列名，第 2 行为导出字段，`Desc` 行说明字段用途、默认值和单位。属性表和旧阵法表另有Group等控制行，数据从控制行之后开始。冻结位置随新增公共字段移动，原有行高、业务字段样式及分组保持对应关系。

运行仓库根目录的 `watch_xls.bat` 监听保存；运行 `watch_xls.bat --once` 单次导出。JSON 按工作表名生成到 `../json/<表名>_xls.json`，以首列 ID 为键。每张表都有Format行，承接转换及校验规则，Desc只放说明；对象和普通数组填写JSON5，标签使用竖线分隔。布尔开关使用 Excel 的TRUE/FALSE，不要填字符串。

## 表清单

玩家、怪物和宠物模板的`character`为客户端人物描述表数字编号，`weaponName`为实际兵器名，均写入display。技能表新增`action`列，68条示例均提供了出招描写，支持`$N`本人、`$n`目标、`$w`实际兵器、`$l`表现部位和`{技能}`。出手按各技能配置，闪避、Buff、受伤和死亡仍用通用表达。

`character.xlsx`按编号配置专属出场、出手、闪避、格挡、Buff变化、受伤、死亡、治疗和复活文本；对应字段为空时回退通用表达。$N始终是当前事件的主角，例如受伤者或死亡者；$n为对方或来源。现有九类单位及剑客、将军共11条示例，剑客391、将军392可由宿主模板引用。无年龄、门派、性别等组合条件；物理命中后可按parry点数招架，成功不暴击且伤害减半；示例属性parry均为0关闭。

`准备文本`用于每次行动前的unit.ready()，不同于首次入场的`出场文本`。支持$N、$w及候选数组，空白保留“凝神应战，准备出手”的默认句子；刀客、野狼、剑客已填示例。

| 表 | 示例 | 数据用途 |
| --- | --- | --- |
| [skill](skill.xlsx) | 68条，覆盖所有func及主要配置组合 | SkillData；攻击、治疗、毒、复活、无伤效果、洞察、托付、两种模仿 |
| [character](character.xlsx) | 11条，含野狼、剑客、将军 | CharacterData；客户端按编号直接选择专属表达，空字段回退通用 |
| [buff](buff.xlsx) | 29条，覆盖全部10种特殊类及通用配置 | BuffData；属性、状态、周期效果、事件次数、特殊反应 |
| passive | 原有3条及回风剑意、护体真气、掠水步共6条 | PassiveData；装配协战及附加Buff、速度、魔法属性 |
| ai | 攻击敌方法师、自疗、压制敌方输出 | AIData；职业、血量条件、贡献榜选人 |
| rule | 半血振奋、两回合摄魂、受击三次还手 | RuleData；血轴、回合轴、受伤轴 |
| attr | user/summon/monster/soldier各3套，等级60/70、难度1/2/3 | 显式attr或type+grade+diff组合查找 |
| monster | 山贼刀手、山贼术士、山贼医师 | 怪物模板，引用属性、技能、被动、AI和规则 |
| user | 刀客、方士、医者及佣兵队长314 | 玩家初始模板，不是宿主存档或角色成长系统 |
| [soldier](soldier.xlsx) | 331佣兵刀客、332佣兵术士、333佣兵医者 | XlsSoldierData；AI、属性、学习与装配，运行属性type=soldier |
| summon | 灵狼、灵狐、药灵 | 召唤物初始模板，主人由组队时绑定 |
| zhen | 前锋阵、纵列阵、三角阵 | ZhenData，mapsize=[3,3]，站位按3×3展开 |
| side | 三人冒险队、山贼巡逻队、携宠小队、单人冒险队 | 354为单人刀客；355为佣兵队长，按user.zhen带两名战士及灵狼；unitAttrs整组同类型 |
| fight | 切磋、山道遭遇、决战 | 单场FightData，只含逃跑和奖惩配置 |
| fight_global | PC、西游、烟雨测试 | 进程共享规则预设，启动时选一套 |
| fight_const | 默认常量、怒气测试、快速集气 | FightConstData，启动时选一套 |

原来的 `formation.xlsx` 和它导出的 `form_type_xls.json` 保留为旧项目格式示例。本套通过 `zhen.xlsx` 使用当前的 `id/pos` 结构，不读取旧表的 `Places`。

## 技能与Buff机制索引

Buff表`priorType`列用于beforeHurt分阶段，枚举`BuffPriorTypeEnum`：0 Transfer转移、1 Reduce减伤、2 Share分担、3 Survive保命。先按阶段再按同阶段prior，最后按添加顺序；任意prior都不能跨阶段。203保护填2、208不屈填3、210/211反射填0、229楚楚可怜填1；这些内置类留空沿用固定阶段，填错在注册时拒绝。普通event=beforeHurt的Buff必须显式填阶段；其他事件不分阶段，228怜香惜玉监听beforeDamage所以留空。新增Buff明确分类后补反向添加、减伤后不致死等组合测试，避免依赖添加顺序。

160“借力招架”配置`attack.parry=0.3`、`fbackSkill=161`。161“借力反击”配置`rand=1`、`nofback=true`。怪物304“招架卫士”学习两者并配置`parrySkill=160`；招架后临时替换单位反击，仍走原反击入口，整个action结束恢复，多段只保存一次原值，不额外插入反击行动。玩家、怪物、宠物和战士表均提供parrySkill列，空白不变、0卸下。

试玩：`npm run fmud -- 361 354 358 --no-color`。主动施放技能时，SkillData.fbackSkill仍按原效果入口常驻装配；只有作为已装配招架技能时才使用临时换装语义。

| 技能ID | 示例机制 | 关联配置 |
| --- | --- | --- |
| 101～105 | 单体物理、治疗、固定100%吸血、即时毒伤、主动复活 | 复活自动选择死亡队友，healRate=0.3 |
| 106～108 | 附加Buff、按tag驱散、按ID解毒 | 201振奋、204蛊毒；驱散power=2 |
| 109～112 | 洞察、PC托付、普通模仿、高级模仿 | mimic的sel.target=0/4区分两种模式 |
| 113～114 | 全体攻击、全体治疗 | sel.num=99；禁协战及保护 |
| 115～117 | 固定目标三段连招 | combo串联，后段不独立收费 |
| 118～119 | 重新选目标的概率连击 | next子技能，追加段rand=0.5 |
| 120～121 | 击杀后追击 | kill子技能，需先击杀才触发 |
| 122～123 | 主攻击与十字溅射 | spread子技能，副目标排除主目标 |
| 124～127 | 反击、协战、全体破盾大招、装配技能 | 分别装配到fbackSkill/supportSkill/ultimateSkill |
| 128～129 | 自身放陷阱、陷阱伤害并缠绕 | 205引用129，129施加206 |
| 130～135 | 嘲讽、不屈、自动复活、两种反射、攻击后休息 | 特殊Buff 207～212 |
| 136～138 | 回合前再生、周期治疗数值、按输入次数扣血 | 213引用137，204引用104 |
| 139～145 | 封印、沉默、眩晕、石化、禁疗、禁毒、禁复活 | 状态Buff 214～220 |
| 146～148 | 额外增加10%吸血、比例反伤、限次免伤 | final.bloodP加成、221反伤、222受伤两次到期 |
| 149～152 | 回合后再生、反击成长、输出限伤、隐藏加成 | Buff 223～226 |
| 153～156 | 净化、物理必中、属性减益、多资源费用 | 227虚弱；HP/MP/SP/JP同时配置 |
| 162～163 | 主目标治疗，再溅射两名队友 | 162引用spread=163；子技能num=2、按hpp升序，排除主目标 |

| BuffID | 类型 | 配置要点 |
| --- | --- | --- |
| 201 | 临时属性增益 | attack、attr.speed，3回合 |
| 202、224 | damageByUse | 分别只增强support、fback，0.05/次，上限0.5 |
| 203 | protect | 由保护指令附加，施加者是保护者 |
| 204、213、223 | 周期毒/回血 | 分别turnType=1输入、0回合前、2回合后；skillLevel独立 |
| 205～206 | trap、缠绕状态 | 陷阱一次，死亡保留；缠绕禁止移动 |
| 207 | taunt | 挂在被嘲讽者，实际诱导两次到期 |
| 208 | buqu | 本场一次，监听beforeHurt，优先级1000 |
| 209 | relife | 死亡保留，relifeRatio=0.3，整段动作后复活 |
| 210～211 | reflect | reflectMagicOnly分别TRUE/FALSE，治疗都会转移 |
| 212、214～220 | rest及通用状态 | 休息按输入计时，其他示例按全局回合计时 |
| 221～222 | 通用final属性 | 20%物理反伤、20%物理免伤；免伤按hurt限两次 |
| 225～227 | 公共属性、隐藏、覆盖 | 输出上限80、隐藏攻击成长、按power/等级覆盖减益 |
| 228 | lianxiangxiyu怜香惜玉 | 攻击者持有，对女性伤害乘sexDamageRate，示例0.5，持续3回合 |
| 229 | chuchukelian楚楚可怜 | 受击者持有，受到男性伤害乘sexDamageRate，示例0.5，持续3回合 |

Buff表`sexDamageRate`列配置性别匹配后的剩余伤害倍率，有限数[0,1]，空白默认0.5；0完全抵消、0.3保留30%伤害、1不减伤。仅228/229使用的两种特殊类读取，其他Buff忽略；双方各自的倍率相乘，示例0.5×0.5=0.25。

`attr.xlsx`末列`sex`使用`SexEnum { Male, Famale, Monster }`：0男性、1女性、2不参与男女条件判断，留空也不匹配。示例251/252及战士为男性、253为女性、怪物和宠物为Monster。男女判断读取被检查的对方，不限制Buff持有者自身性别；两个Buff同时触发时伤害乘0.25。此字段不参与等级数值成长，不放入只负责文案的character表。Buff仍可通过技能addBuff/afterSelfBuff或被动addbuff附加。

单位模板仍只学习少量基础技能。试用扩展技能时先加入对应单位的 `skills`；127装配前要先学习101、124、125、126。子技能及陷阱引用技能由结算管线读取，不需要逐段学习或收费。

user表不提供attackSkill、fbackSkill、supportSkill、ultimateSkill四个装配字段；被动仍可装配。summon表保留四个字段，当前示例均填0；monster按自己的模板配置装配。技能学习和被动配置保持不变。无替代普攻装配时输入a使用默认普攻，输入s 101主动施放斩击。

托付只在PC普通行动中有效；普通模仿需先有攻击记录，高级模仿需指定已有行动记录的来源。全体破盾大招还需配置单位弱点盾、装配大招并开启共享规则；单独放入技能表不会自动触发。石化等状态按当前状态表工作，不另外增加解除石化的特殊规则。

## 引用与装载边界

side成员字段统一为`unitAttrs`，仍填写同类型模板ID数组。monster表新增`gradeType`：`avg`取A方玩家平均等级（向下取整），`max`取最高玩家等级，均不含战士和宠物；空白沿用grade。fmud先创建A方，再通过`createMonsterByGrade(BSide,{avg,max})`创建B方怪物；显式attr仍最高优先级。动态等级继续匹配同类型、同diff的基准属性行，并按levelXls成长；若目标等级不在精确档位，须先配置对应成长引用。

导表工具只转换单元格。宿主先调用 `initFightXls(tables, random)` 绑定组队表与随机源，之后只调用 `createSideByXls(sideId)`。技能/Buff/被动须预先注册，可使用initAllDatas；创建时展开属性、AI、规则及出战宠物。不读取文件、不设置全局规则，也不自动开始战斗。

单位和队伍的以下字段属于宿主表格结构，不能直接当作战斗类已经支持的字段：

- `attr`：显式属性表ID，0有效；省略时用单位所在表的类型与 `grade/diff` 查找唯一属性。显式ID错误或类型不匹配会报错，不回退；单位的 `grade/diff` 此时不参与查找，战斗等级取所选属性行。
- `aiId`：查询 `ai`，展开为 `MonsterData.ai`；留空无AI。
- `ruleIds`：按顺序查询 `rule`，展开为 `MonsterData.rules`；空数组为无规则。
- `side.type/unitAttrs`：user队的全部ID查user表，monster队的全部ID查monster表，不混填，不单列宠物。战斗UID由FightUnit全局分配，范围1～1,000,000，到上限后回到1；原始模板ID保存在dataId和display.dataId，重复模板仍创建独立实例。
- `user.fightSummon/summons`：分别是出战宠物ID和可替换宠物ID数组，前者可同时包含在后者中；省略fightSummon不出战，0是合法ID。初始只生成出战宠物，其余注册到玩家的备用宠物工厂。`summon 宠物配置ID`占主人一次行动，替换当前宠物，新宠下回合行动；每只宠物本场只能出战一次，换下不能再上。`summons`查看尚可出战的备用宠物。
- `side.zhen`：阵法必须配置 `mapsize:[宽,高]` 正整数，例如 `[3,3]`；按unitAttrs顺序分配主人或怪物的pos，并先预留全部阵位。宠物依次尝试前 `(x,y-1)`、左 `(x-1,y)`、右 `(x+1,y)`、后 `(x,y+1)`，跳过越界和已占位置；四邻都不可用时用初始化注册的随机源从全图空格选择，无空格报错。宠物 `user` 绑定主人运行UID。返回单位顺序为主人、其宠物、下一主人；显示站位以pos为准。

生成的FightSide带独立的mapsize副本；`fight.createSide(attack, defend)` 自动建立对应尺寸地图。双方尺寸不一致，或宿主已有地图的尺寸不同，都会报错。旧代码手动构造的FightSide不带mapsize时仍沿用宿主地图。

装载顺序：初始化表格 → 设置全局预设 → 绑定组队依赖 → 创建队伍与战斗。单位先学习主动，再初始化被动，最后应用模板的显式装配。每次实例化都创建独立属性和AI/规则实例，不共用运行状态。

```ts
const tables = initAllDatas('resource/assets/json');
setFightGlobalData(tables.fight_global[1]);
const fight = new Fight(361, tables.fight[361], 0);
initFightXls(tables, () => fight.random());
const attack = createSideByXls(351);
const defend = createSideByXls(352);
fight.createSide(attack, defend);
```

属性行的组合键为 `(type, grade, diff)`。示例每种type各有60级难度1、70级难度2、60级难度3；难度允许1～5，使用其他组合前需要先补对应属性行。缺失或重复组合直接报错，不取最近等级或其他类型。

### 属性预设展开

为了直接修改血量和攻防而不用在一个单元格维护整份嵌套JSON，`attr` 表采用扁平的基础属性列。本表是示例宿主格式，不是完整 `FightAttr` 的所有字段清单：

- `hp/mp` 分别同时填入 `point.hp/hpMax`、`point.mp/mpMax`；`sp/jp` 初始0，最大值分别取 `spMax/jpMax`。
- `speed/grade/career/weapon/charProp/weaponProp/damageLimit` 同名映射。
- `physicAttack/physicDefend`、`magicAttack/magicDefend` 分别填入对应分组的 `base/next/kill/spread/fback` 的 `attack/defend`。每个阶段均创建独立对象。
- 所有BaseAttack的 `hit/critP` 取表中值。`base.rand=1`，其他阶段 `rand=0`，避免未配置就随机追击、连击或反击。
- `heal.attack=healAttack`、`poison.attack=0`；治疗和毒的 `rand=0`。其余BaseAttack数值均0，包括闪避、固定/比例增减伤和暴击增减值。
- 两组FinalAttack的 `bloodP/dbackP/immunity/immunityP` 初始均0。公共资源增长属性采用 `new FightAttr()` 的常量默认值，因此先调用 `initFightConsts` 再创建属性。

具体展开、跨表校验、全部技能实际执行及陷阱消息顺序可参考 [整套表验证用例](../../../tests/core/xls/test_xls_data.ts)。终端输入现已提供 [fmud](../../../src/tools/fmud.ts)，使用方式见 [项目说明](../../../README.MD#fmud终端试玩)，当前没有图形客户端。

## 示例组合

医者313已学习114“群体回春”和162“回春涟漪”。114治疗全部可治疗队友（包含自己）；162先治疗指定主目标，再由163治疗另外最多两名血量比例最低的队友。主技能与子技能都用heal，子技能不需单独学习，费用及冷却只结算主技能。可运行`npm run fmud -- 361 351 352 --no-color`，轮到医者时输入`s 114`或`s 162 目标UID`。

阵法示例：`zhen=344`“健步法术阵”，`pos=[3,4,5]`、`zhenSkill=232`、`zhenLevel=2`、`posSkills=[233,0,0]`。占主阵位的单位都获得2级健步（该被动为固定速度+5）；只有槽位0额外获得1级法术精通（魔法攻击+10），宠物不继承阵法加成。

- 单人队356引用玩家315，玩家配置`zhen=344`、`zhenPos=[2,0,1]`及两名战士；玩家、战士依次站在5、3、4，第一名战士获得位置被动。
- 多人队357配置`zhen=344`、`zhenPos=[1,2,0]`，成员311、312、313依次站在4、5、3，医者获得位置被动。
- `zhenPos`填阵法`pos`的下标，空白默认`[0,1,2,...]`。单人读user列，多人及怪物读side列；普通宠物仍找主人邻位。

试玩单人阵法：`npm run fmud -- 361 356 352 --no-color`；多人阵法将356改为357。

可用于 `fmud fightId [aside] [dside] [seed]` 的组合：

| 战斗ID | 攻方队伍 | 守方队伍 | 场景 |
| --- | --- | --- | --- |
| 361 | 354 | 352 | 单人刀客带灵狼，减少待输入单位，适合初次试玩 |
| 361 | 351 | 352 | 三人队切磋山贼，验证攻击、治疗、吸血、协战 |
| 362 | 353 | 352 | 两名玩家带出战宠物遭遇山贼，验证主人绑定 |
| 363 | 351 | 352 | 禁止逃跑的决战，验证奖惩入口配置 |

fmud最多允许一边user队；两边monster自动打完，不等待输入或绘制。此限制只属于试玩宿主，不改变底层库允许双方玩家控制的能力。共享fight_global和常量预设由.env配置。

4个阵法均使用mapsize=[3,3]，无需手动createMap。fight_global的loopType区分循环：1=pc、2=west、3=yanyu。宿主调用createFightLoop(fight)创建对应FightLoop，fmud已接入；.env的FMUD_GLOBAL_ID选择这套共享配置，不把循环类型放入单场fight行。常量预设默认381。全体破盾开关示例只展示配置，本套单位没有配盾和大招，不会自动触发大招。

单场 `FightData` 不包含队伍、地图、循环类型和共享全局字段。奖惩数字的含义由宿主定义，库不会把示例奖励数值自动当作金币。

武学表现：passive表新增action；234回风剑意用于招架，235护体真气用于所有减伤，236掠水步用于闪避。user/monster示例分别引用这3项，summon暂填0。只选择文案，不自动加入passiveSkills。character对应专属文案优先，空字段再读武学被动action，最后回退通用表达；新增减伤文本可覆盖内功描写。

`fmud fightId [aside] [dside] [seed]` 中，省略的阵营使用 fight 表的 `aSide`、`dSide`；命令行传入的阵营优先。未提供且表中未配置时会报错。种子默认为 0。宿主可用 `initAllDatas(JSON目录)` 读取并注册表数据，返回表集合；全局规则仍由宿主选取并设置，组队前须调用 `initFightXls` 提供随机源。

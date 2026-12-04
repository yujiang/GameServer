# 12.3

- fightServer
首先，一个gate可能连多个FightServer。
我们推敲这个流程，玩家在game上玩，进入战斗，game把这个战斗委托给FightServer，我们不用刻意做负载均衡，比如就用index++%FightNum决定委托给谁即可。
然后把玩家的数据和战斗的xls传给FgihtServer
接下来FightServer接受，玩家的战斗消息就从Gate->fightServer不再经过Game
战斗结束，FightServer把结果返回给game。

请按照我的要求实现
1. game上的player并没有战斗数据, 无法启动战斗
   我们为了简化提供一个cmd，initFightData，用来初始化战斗数据 -> 需要 MsgClientEnum 添加消息  init_fight id
   直接把表格数据复制给Player，以及其对应部位
2. client发起战斗 -> MsgClientEnum 添加消息 start_fight id
    game拿到战斗，确定可以战斗（比如战斗中不能再次战斗等）-> 序列化 
        sessionid = g_sessionid++;
        ok = rpc(g2f_start fightserverid, mygameid, sessionid, xlsid, buildFightUnit(player))
        if (ok) { 
            fightsession = new fightsession(sessionid, player)
            player.fightsession = fightsession... 
        }    
3. fightserver接手后面的逻辑，完成之后
    1. 如果逃跑
        sendGame(f2g_runaway, gameid, sessionid, userid)
        game收到解除战斗 player.fightsession = undefiend
    2. 如果战斗结束
        sendGame(f2g_fightover, gameid, sessionid, userid, {win, hpmp(user,summon,soldiers) })
        game收到解除战斗 player.fightsession = undefiend        
        把hpmp赋值给user(user,summon,soldiers)       
        if (win) {
            reward();
        } else {
            punish();
        }

- db
现在必须处理player的load和save，才能更好的验证
在entergame时loadPlayer, 可以为空。
在exit时savePlayer

- 规则
玩家在fighting的时候无法退出，即使断线还在游戏里，
fighting之后，如果断线自动退出。

- 录像
fightServer无法处理list，record等cmd，因为他的gameId是虚拟的，这些必须由game来处理

- 顶号
1. client A entergame player = 123
2. 当 client B entergame player = 123 ，发现123已经在游戏中了，
    给clientA 发消息 顶号。
    就不新建player，而是把这个player的client改为B，然后通知gate，gate把
    如果在fight中，还要通知fight
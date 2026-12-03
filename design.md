# 12.3
首先，一个gate可能连多个FightServer。
我们推敲这个流程，玩家在game上玩，进入战斗，game把这个战斗委托给FightServer，我们不用刻意做负载均衡，比如就用index++%FightNum决定委托给谁即可。
然后把玩家的数据和战斗的xls传给FgihtServer
接下来FightServer接受，玩家的战斗消息就从Gate->fightServer不再经过Game
战斗结束，FightServer把结果返回给game。

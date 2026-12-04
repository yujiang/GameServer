// Client → Gate → Game 的公共业务接口。
export * from './MsgGame';
export * from './client/GameClient';
export * from './gate/GateServer';
export * from './gate/GateClients';
export * from './gate/GateGames';
export * from './game/GameServer';
export * from './game/GameGate';
export * from './game/GlobalContext';
export * from './game/db';
export * from './game/player/Player';
export * from './game/player/Players';

// 战斗执行与网络适配；导入库入口不会启动战斗服务进程。
export * from './fight/server';
export * from './fight/peer';
export * from './fight/network';
export * from './fight/shared/protocol';

export * from './client/mudClient';
export * from './game/GameFights';
export * from './fight/FightWorker';
export * from './fight/shared/gate';
export * from './gate/GateFights';

export * from './config/log';

export { startConsole } from './console';

export * from './GameData';

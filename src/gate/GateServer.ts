import { strict as assert } from 'node:assert';
import { LiteLogger, LiteOptionsInput } from '@mosnpm/litesocket';
import { GateClients } from './GateClients';
import { GateGames } from './GateGames';
import { ListenResult } from '@mosnpm/litesocket';
import { bindClientMessage } from './msghandle/client';
import { bindGameMessage } from './msghandle/game';

// 各种消息
// client->'g'->gateclients
// client->'gb'->gateclients--'cb2'-->client

// client->'mod'->gateclients->gategames--'gmod'->game
// client->'cb'->gateclients->->gategames--'gcb'->game->gate--'cb2'->client

// game->'mod'->gategames
// game->'cb'->gategames-'cb2'->game

// game->'gmod'->gategames->gateclients--'mod'->client
// game->'gcb'->gategames->gateclients--'cb'->client->gate--'cb2'->game

import { GateFights } from './GateFights';

/** 组装客户端、Game、Fight 三个监听入口，并连接各入口之间的路由。 */
export class GateServer {
    fights: GateFights;

    clients: GateClients;

    games: GateGames;

    id: number;

    constructor(
        id: number,
        loggerClients: LiteLogger,
        loggerGames: LiteLogger,
        businessLogger: LiteLogger = loggerClients,
        fightLogger: LiteLogger = loggerGames,
    ) {
        this.id = id;
        this.clients = new GateClients('GateClients' + id, loggerClients, { checktimeout: true });
        this.games = new GateGames('GateGames' + id, loggerGames, { checktimeout: true });
        this.games.route = this.clients;
        this.clients.route = this.games;
        this.clients.businessLogger = businessLogger;
        this.fights = new GateFights('GateFights' + id, fightLogger, this.clients, this.games);
        this.clients.fights = this.fights;

        this.fillMessages();
        // this.roomMessage();
    }

    /** 先启动内网入口，再开放客户端入口；端口 0 可用于测试时动态分配。 */
    async start(
        gateport: number,
        opts1: LiteOptionsInput,
        clientport: number,
        opts2: LiteOptionsInput,
        fightport?: number,
    ): Promise<ListenResult> {
        // 先对内,后对外
        assert(gateport < 1000, 'gateport < 1000');
        // 0 由系统分配端口，供测试使用。
        assert(clientport === 0 || clientport >= 1000, 'clientport >= 1000 or 0');
        const [rt1, error1] = await this.games.listen(gateport, opts1);
        if (!rt1) {
            return [rt1, error1];
        }

        if (fightport !== undefined) {
            const result = await this.fights.listen(fightport);
            if (!result[0]) {
                this.close();
                return result;
            }
        }

        const [rt2, error2] = await this.clients.listen(clientport, opts2);
        if (!rt2) {
            this.games.close();
            return [rt2, error2];
        }

        return [true];
    }

    close(): void {
        this.clients.close();
        this.fights.close();
        this.games.close();
    }

    // 装配消息
    fillMessages() {
        bindClientMessage(this.clients);
        bindGameMessage(this.games);
    }
}

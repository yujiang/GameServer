import { Player } from "../..";
import { AttrObj } from "./AttrObj";

export class PlayerAttr extends AttrObj {       
    player: Player;
    constructor(p:Player) {
        super();
        this.player = p;
    }
}
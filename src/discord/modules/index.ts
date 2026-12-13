import action from "@/discord/modules/action"
import cooldown from "@/discord/modules/cooldown"
import embed from "@/discord/modules/embed"
import entity from "@/discord/modules/entity"
import message from "@/discord/modules/message"
import variable from "@/discord/modules/variable"

export const builtinModules = [message, embed, entity, action, variable, cooldown]

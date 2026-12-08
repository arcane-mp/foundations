import type { HmpLibServer } from "../../hmp-lib/types";
import messagesModule = require("./messages");
import type { InteractConfig } from "./internal";

const { DEFAULT_MESSAGES, normalizeMessages } = messagesModule;

function loadConfig(Hmp: Pick<HmpLibServer, "config" | "text">, options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}): InteractConfig {
    const env = options.env || process.env;
    // The closed-test command is opt-in: a server that never configures it gets no /interact.
    const defaults: InteractConfig = { enableCommands: false, command: "interact", entityPrompts: true, entityScanMs: 250, swallowKey: true, messages: DEFAULT_MESSAGES };
    const loaded = Hmp.config.load<InteractConfig & Record<string, unknown>>(env.HMP_INTERACT_CONFIG || "data/hmp-interact.json", {
        cwd: options.cwd || process.cwd(),
        defaults: defaults as InteractConfig & Record<string, unknown>,
    });
    const command = Hmp.text.clean(env.HMP_INTERACT_COMMAND || loaded.command || "interact", 32).toLowerCase();
    if (!/^[a-z0-9_-]+$/.test(command)) throw new TypeError("hmp-interact command contains unsupported characters");
    return {
        enableCommands: env.HMP_INTERACT_COMMANDS === undefined ? loaded.enableCommands === true : Hmp.config.env.boolean(env.HMP_INTERACT_COMMANDS, false),
        command,
        entityPrompts: env.HMP_INTERACT_ENTITY_PROMPTS === undefined ? loaded.entityPrompts !== false : Hmp.config.env.boolean(env.HMP_INTERACT_ENTITY_PROMPTS, true),
        entityScanMs: Hmp.config.env.number(env.HMP_INTERACT_ENTITY_SCAN_MS ?? loaded.entityScanMs, 250, { integer: true, min: 100, max: 2000 }) ?? 250,
        swallowKey: env.HMP_INTERACT_SWALLOW_KEY === undefined ? loaded.swallowKey !== false : Hmp.config.env.boolean(env.HMP_INTERACT_SWALLOW_KEY, true),
        messages: normalizeMessages(loaded.messages),
    };
}

export = { loadConfig };

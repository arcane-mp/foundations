const text = require("../shared/text");
const number = require("../shared/number");
const position = require("../shared/position");
const validation = require("../shared/validation");
const rateLimit = require("../shared/rate-limit");
const locale = require("../shared/locale");
const logger = require("../shared/logger");
const { createInputApi } = require("./input");

// ArcaneMP 1.18 or newer puts labelled shortcuts on the game's Controls page; an older host keeps Key.bind.
const input = createInputApi({ key: Key, game: Game, console, keybinds: typeof Keybinds === "undefined" ? null : Keybinds, events: Events });
const api = { text, number, position, validation, rateLimit, locale, logger, input };
for (const [name, value] of Object.entries(api)) Exports.register(name, value);

Events.on("resourceStop", (name?: string) => {
    if (!name || name === "hmp-lib") input.stop();
    else input.cleanup(name);
});

console.info("[hmp-lib] client utilities ready");
// TypeScript source.

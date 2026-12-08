import normalizeModule = require("../shared/normalize");
import type { InteractMessages } from "./internal";

const { clean } = normalizeModule;

const DEFAULT_MESSAGES: Readonly<InteractMessages> = Object.freeze({
    standUp: "Stand up",
    seatTaken: "Someone is already sitting there.",
    inUse: "Someone else is using that right now.",
    cooldown: "Try again in {seconds}s.",
    characterRequired: "Select a character first.",
    groupRequired: "You do not have the required group access.",
    itemRequired: "You need {amount} {item}.",
    unavailable: "That interaction is unavailable.",
    failed: "That interaction could not be completed.",
});

/** The configured texts over the English ones; a missing, empty or non-string text keeps its default. */
function normalizeMessages(raw: unknown): InteractMessages {
    const configured = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
    const messages: InteractMessages = { ...DEFAULT_MESSAGES };
    for (const key of Object.keys(DEFAULT_MESSAGES) as Array<keyof InteractMessages>) {
        const value = configured[key];
        if (typeof value === "string") messages[key] = clean(value, 160) || DEFAULT_MESSAGES[key];
    }
    return messages;
}

/** Fills each {name} the caller has a value for and leaves any other as written. */
function fillMessage(template: string, values: Record<string, string | number>): string {
    return template.replace(/\{(\w+)\}/g, (placeholder, name: string) => Object.hasOwn(values, name) ? String(values[name]) : placeholder);
}

export = { DEFAULT_MESSAGES, normalizeMessages, fillMessage };

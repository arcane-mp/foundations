import type { HmpCore } from "../../hmp-core/types";

/** The highest priority an account's hmp-core groups give it; null when it has none, or hmp-core cannot tell before a join. */
async function groupPriority(core: HmpCore | null, rules: ReadonlyArray<{ key: string; minimumGrade: number; priority: number }>, accountId: string): Promise<number | null> {
    if (!core || typeof core.accounts?.getByIdentity !== "function") return null;
    const account = await core.accounts.getByIdentity("host-account", accountId);
    if (!account) return null;
    const groups = await core.groups.listAccount(account.id);
    const matched = rules.filter((rule) => groups.some((group) => group.key === rule.key && group.grade >= rule.minimumGrade));
    return matched.length ? Math.max(...matched.map((rule) => rule.priority)) : null;
}

export { groupPriority };

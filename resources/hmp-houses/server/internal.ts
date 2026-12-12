import type { HmpCore } from "../../hmp-core/types";
import type { HmpLogger } from "../../hmp-lib/types";
import type { HmpMySQL, HmpMySQLMigration, HmpMySQLTransaction } from "../../hmp-mysql/types";
import type {
    HmpHouseId,
    HmpHouseMembership,
    HmpHouseMembershipAudit,
    HmpHousePlayer,
    HmpHousePointTransaction,
    HmpHouseStanding,
    HmpHouses,
    HmpNativeHouse,
} from "../types";

export type Player = HogwartsMpPlayer & HmpHousePlayer;
export type Core = HmpCore<Player>;
export type Database = HmpMySQL;
export type Logger = Pick<HmpLogger, "info" | "warn" | "error">;

export interface HouseConfig {
    enableCommands: boolean;
    houseCommand: string;
    pointsCommand: string;
    adminGroups: Array<{ key: string; minimumGrade: number }>;
    groupPrefix: string;
    allowNegativePoints: boolean;
    /** Members of any of these groups may enter every house's common room. */
    commonRoomGroups: Array<{ key: string; minimumGrade: number }>;
    /** "game" leaves the Great Hall's banners alone; "leader" hangs the House Cup leader's. */
    greatHallBanners: HmpHouseId | "none" | "game" | "leader";
    /** Shows the House Cup standings on the Reception Hall hourglasses and refuses the game's own awards. */
    hourglasses: boolean;
}

/** The host's house standings behind the Reception Hall hourglasses; absent on a host without HousePoints. */
export interface NativeHousePoints {
    setAll?(points: Partial<Record<Exclude<HmpNativeHouse, "Unaffiliated">, number>>): boolean;
}

/** The host's Great Hall banners; absent on a host older than World.setGreatHallBanners. */
export interface NativeWorldBanners {
    setGreatHallBanners?(banners: Exclude<HmpNativeHouse, "Unaffiliated"> | "none" | "game"): boolean;
}

export interface MembershipMutation {
    characterId: number;
    house: HmpHouseId;
    actorCharacterId: number | null;
    resource: string;
    reason: string;
}

export interface PointDraft {
    reference: string;
    house: HmpHouseId;
    amount: number;
    actorCharacterId: number | null;
    resource: string;
    reason: string;
    metadata: Record<string, unknown>;
}

/** A point filter as the repository takes it: the time bound is an age, so the database measures it on its own clock. */
export interface PointFilter {
    resource?: string;
    ageSeconds?: number;
}

export interface HousesRepository {
    migrate(migrations: HmpMySQLMigration[]): Promise<unknown>;
    membership(characterId: number): Promise<HmpHouseMembership | null>;
    setMembership(mutation: MembershipMutation): Promise<{ membership: HmpHouseMembership; previousHouse: HmpHouseId | null }>;
    clearMembership(characterId: number, actorCharacterId: number | null, resource: string, reason: string): Promise<HmpHouseId | null>;
    members(house: HmpHouseId, limit: number): Promise<HmpHouseMembership[]>;
    membershipHistory(characterId: number, limit: number): Promise<HmpHouseMembershipAudit[]>;
    standing(house: HmpHouseId, tx?: HmpMySQLTransaction, lock?: boolean): Promise<HmpHouseStanding>;
    standings(): Promise<HmpHouseStanding[]>;
    pointTransaction(reference: string, tx?: HmpMySQLTransaction, lock?: boolean): Promise<HmpHousePointTransaction | null>;
    beginPoint(draft: PointDraft): Promise<{ created: boolean; transaction: HmpHousePointTransaction }>;
    applyPoint(reference: string, allowNegative: boolean): Promise<{ applied: boolean; transaction: HmpHousePointTransaction }>;
    failPoint(reference: string, error: string): Promise<HmpHousePointTransaction>;
    pointHistory(house: HmpHouseId | undefined, limit: number, filter?: PointFilter): Promise<HmpHousePointTransaction[]>;
    pointTotal(house: HmpHouseId, filter?: PointFilter): Promise<number>;
    pendingPoints(limit: number): Promise<HmpHousePointTransaction[]>;
}

export interface HousesDependencies {
    repository: HousesRepository;
    core: Core;
    events: { emit(eventName: string, ...args: unknown[]): unknown };
    logger: Logger;
    config: HouseConfig;
    migrations: HmpMySQLMigration[];
    /** Absent where the host has no server `World` builtin. */
    world?: NativeWorldBanners;
    housePoints?: NativeHousePoints;
    now?: () => number;
}

export interface HousesService extends HmpHouses<Player> {
    start(): Promise<void>;
    /** Applies the common-room grants and bars of every player with a character, for a restarted resource. */
    resume(): Promise<void>;
    characterLoaded(player: Player): Promise<void>;
    /** An `hmp:groups:changed` payload; only a change to a `commonRoomGroups` key re-syncs anyone. */
    groupsChanged(change: unknown): Promise<void>;
    disconnect(player: Player): boolean;
    stop(): Promise<void>;
}

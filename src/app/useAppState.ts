import { isTableTab, type TableTab } from "./tableTabs.ts";
import { useEffect, useState } from "react";
import { noteSettingsChange } from "./pickerChange.ts";
import {
  AttackPowerType,
  type Attribute,
  type EnemyType,
  type WeaponType,
  type CriticalEffects,
  type Defense,
  type Objective,
  type AttackChoice,
  type StackTier,
  type StartingClassName,
  type Stats,
  allPhysicalTypes,
  type PhysicalType,
} from "../engine/types.ts";
import { defaultWeaponFilters, type WeaponFilters } from "./weaponFilters.ts";
import { isPin, type Pin } from "./pins.ts";
import { isGroupBy, type GroupBy } from "./rowGroups.ts";
import { isCompareDim, isResultsView, type CompareDim, type ResultsView } from "./compareGrid.ts";
import { ashAttack, fixedSkillsChoice, startingClasses } from "../engine/constants.ts";

/** The least equip weight there can be with the Blue Dancer Charm on: the charm's own */
export const minEquipWeight = 0.9;

export interface LimitSetting {
  enabled: boolean;
  value: number;
}

/** What the level limit limits: levels to gain, the level to stop at, or runes to spend */
export type LevelLimitMode = "additional" | "absolute" | "runes";

export interface LevelLimit {
  enabled: boolean;
  mode: LevelLimitMode;
  /** The value for each mode, so switching modes doesn't reinterpret the number */
  values: Record<LevelLimitMode, number>;
}

export interface LimitSettings {
  maxLevels: LevelLimit;
  /** Minimum gain per level, in points or percent of the current value if relative */
  minGain: LimitSetting & { relative: boolean };
  targetValue: LimitSetting;
  /** Stop once the potential reaches this percentage */
  targetPotential: LimitSetting;
  /** Stop once the potential left, per level it takes to gain, falls below this percentage */
  minPotentialPerRemainingLevel: LimitSetting;
}

/**
 * Planned stats to respec into or level towards before optimizing damage. Stats that aren't
 * planned are the same as the current ones.
 */
export type PlannedStats = Partial<Stats>;

export type DamageTypeDefenses = Record<
  | typeof AttackPowerType.PHYSICAL
  | typeof AttackPowerType.MAGIC
  | typeof AttackPowerType.FIRE
  | typeof AttackPowerType.LIGHTNING
  | typeof AttackPowerType.HOLY,
  Defense
>;

export { allPhysicalTypes, type PhysicalType };

export interface TooltipTimings {
  /** When each hit lands */
  readonly hits: boolean;
  /** When each step can first be cancelled into another attack, and which */
  readonly cancel: boolean;
  /** When each step can be rolled out of */
  readonly roll: boolean;
  /** When each step can be blocked out of */
  readonly block: boolean;
  /** When moving can end each step */
  readonly move: boolean;
  /** When the same attack can start again (the next chain) */
  readonly nextChain: boolean;
}

export interface ChainLimitSetting {
  readonly mode: "none" | "steps" | "seconds";
  readonly steps: number;
  /** From the press until a roll can start after the last step */
  readonly seconds: number;
}

/** A named set of buff settings the user saved, to load again later */
export interface BuffSetup
  extends Pick<
    AppState,
    "buffs" | "stackTier" | "catalyst" | "catalystUpgradeLevel" | "equipWeight" | "health"
  > {
  readonly name: string;
}

/** How a weapon is held */
export type Grip = "1h" | "2h";

export interface AppState {
  readonly startingClass: StartingClassName;
  readonly stats: Stats;
  /** Selected buffs (talismans, armor, etc.), by getBuffKey(), which also give bonus stats */
  readonly buffs: readonly string[];
  /** The tier of successive attack stacks, for buffs like the Winged Sword Insignia */
  readonly stackTier: StackTier;
  /** The staff or seal weapon buff spells are cast with, by weapon name ("" for none) */
  readonly catalyst: string;
  /** The catalyst's upgrade level (its own, e.g. at most 10 for a somber one) */
  readonly catalystUpgradeLevel: number;
  /**
   * Equip weight besides the weapons', for the Blue Dancer Charm (each weapon's own weight, and the
   * left hand weapon's when powerstancing, are added)
   */
  readonly equipWeight: number;
  /** The character's HP percentage, for buffs that depend on it */
  readonly health: number;
  /** Buff settings saved by name, in the order they were first saved */
  readonly buffSetups: readonly BuffSetup[];
  /** The weapon upgrade levels to compare, on the regular scale (+25), each a row of its own */
  readonly upgradeLevels: readonly number[];
  /** One handed, two handed, or both, each a row of its own: at least one */
  readonly grips: readonly Grip[];
  readonly showScaling: boolean;
  readonly showStatus: boolean;
  /** Show the chosen attack's stance damage */
  readonly showStance: boolean;
  /** Show the chosen attack's stamina cost */
  readonly showStamina: boolean;
  /** Show the chosen attack's damage per point of stamina */
  readonly showDamagePerStamina: boolean;
  /** Show the chosen attack's stance damage per point of stamina */
  readonly showStancePerStamina: boolean;
  /** Show how many of the chosen attack it takes to break the enemy's stance */
  readonly showStanceBreak: boolean;
  /**
   * Show where each weapon's value sits between its value with each damage stat at the higher of
   * the weapon's requirement and the class's base, and with 99 in each
   */
  readonly showPotential: boolean;
  /**
   * Show each weapon's value at the end of its no-respec path (every stat only rises), and what it
   * loses against the unconstrained value
   */
  readonly showNoRespec: boolean;
  /**
   * Show the chosen attack's damage, stance, stamina, and status per second, repeated as fast as
   * possible, instead of per attack
   */
  readonly showDps: boolean;
  /** Timings shown in the hits tooltip, from the start of the chain */
  readonly tooltipTimings: TooltipTimings;
  /** Chains cut short: to a number of steps, or the steps that fit a time budget */
  readonly chainLimit: ChainLimitSetting;
  readonly showRequirements: boolean;
  /**
   * Only optimize the level the level limit stops at (faster, but no chart, and the minimum gain
   * and target value limits don't apply)
   */
  readonly fastMode: boolean;
  /** Legacy: alerts closed by ID, before notes became info buttons. Still read from old links and storage, but unused */
  readonly closedAlerts: readonly string[];
  readonly meetRequirements: boolean;
  /** Only include weapons that can be buffed, e.g. with greases */
  readonly onlyBuffable: boolean;
  /** The weapon settings' other filters: damage types, statuses, weight, and top N */
  readonly weaponFilters: WeaponFilters;
  readonly sortBy: SortBy;
  /** What the results table's rows are grouped by (a view setting, not part of share links) */
  readonly groupBy: GroupBy;
  /** The table's tab of optional columns (a view setting, like groupBy) */
  readonly tableTab: TableTab;
  /** Whether the results show as the table or as compare grids (a view setting, like groupBy) */
  readonly resultsView: ResultsView;
  /** The choices the compare grids' rows and columns are, where the rows vary in them */
  readonly compareAxes: { readonly rows: CompareDim; readonly columns: CompareDim };
  /**
   * Weapons (full names, including affinity) checked to be shown on the chart, and pinned rows (by
   * getPinChartKey)
   */
  readonly chartWeapons: string[];
  /** Rows kept at the top of the table until they're unpinned, in the order they were pinned */
  readonly pins: readonly Pin[];
  /** Character levels shown at the left and right of the chart, or null for automatic */
  readonly chartRange: { min: number | null; max: number | null };
  /** Reverse the default order for sortBy (highest total, lowest level, highest value per level) */
  readonly reverse: boolean;
  readonly objective: Objective;
  readonly limits: LimitSettings;
  readonly plannedStats: PlannedStats;
  /** Physical defense is in `defenses`, but negation depends on the attack's physical type */
  readonly defenses: DamageTypeDefenses;
  readonly physicalNegation: Record<PhysicalType, number>;
  /** The area and enemy last picked to fill in the defenses, cleared when they're edited */
  readonly enemyArea: string | null;
  readonly enemyKey: string | null;
  /** The enemy's max HP, for damage that's a percentage of it (e.g. black flame), or 0 if unknown */
  readonly enemyHp: number;
  /** How much stance damage breaks the enemy's stance, or 0 if unknown (or it has none) */
  readonly enemyStance: number;
  /** What the picked enemy's own animations do to it on critical hits (none for most) */
  readonly criticalEffects: CriticalEffects;
  /** The picked enemy's stance damage multiplier (1 for most, e.g. 0.2 for ancient dragons) */
  readonly stanceDamageRate: number;
  /** The picked enemy's multiplier for max-HP burns (1 for most, e.g. 0.5 for Rellana) */
  readonly hpBurnDamageRate: number;
  /** The picked enemy's ripostes, to only offer those, or null without an enemy */
  readonly enemyRipostes: readonly string[] | null;
  /** The enemy's types, for weapons and buffs that do more damage to them (e.g. dragons) */
  readonly enemyTypes: readonly EnemyType[];
  /**
   * Whether the picked enemy is in the Realm of Shadow, where the Scadutree Blessing applies, or
   * null without an enemy. A picked enemy decides this instead of scadutreeBlessing.
   */
  readonly enemyInRealmOfShadow: boolean | null;
  /** Apply the Scadutree Blessing's damage bonus (unless a picked enemy decides it) */
  readonly scadutreeBlessing: boolean;
  /** The Scadutree Blessing's level, 0 to 20 */
  readonly scadutreeBlessingLevel: number;
  /** The NG+ level the picked enemy's or area's HP and defenses are for (0 for NG, up to 7) */
  readonly ngPlus: number;
  /**
   * Whether Promised Consort Radahn was beaten in an earlier journey, which raises some of the DLC's
   * enemies' HP in NG+
   */
  readonly radahnBeaten: boolean;
  readonly showFriendlyEnemies: boolean;
  /** The attacks to compare, each a row of its own for every weapon */
  readonly attacks: readonly AttackChoice[];
  /**
   * The skills to compare, each a row of its own for every weapon that can use it: Ash of War
   * picker choices, and fixedSkillsChoice for weapons' fixed skills
   */
  readonly ashesOfWar: readonly string[];
  /**
   * For powerstance attacks, the off hand weapon (a base weapon name), or null for the same weapon in
   * both hands
   */
  readonly offhandWeapon: string | null;
  /** The off hand weapon's upgrade level, on the regular scale like upgradeLevels */
  readonly offhandUpgradeLevel: number;
  /** The off hand weapon's affinity, or null for its standard (or unique) version */
  readonly offhandAffinityId: number | null;
  /** The off hand weapon's weapon buff (a buff key), or null for none */
  readonly offhandBuff: string | null;
  /** How much each step of a chain counts relative to the one before it */
  readonly chainWeight: number;
  /** Add up a chain's steps rather than taking their weighted average */
  readonly sumChains: boolean;
  /** Base weapon names, e.g. "Uchigatana" rather than "Keen Uchigatana" */
  readonly selectedWeapons: string[];
  readonly affinityIds: number[];
  /** Ammunition fired from ranged weapons (keys from getAmmoKey) */
  readonly selectedAmmo: string[];
  /** Every weapon of these types is included, as well as the selected weapons */
  readonly weaponTypes: WeaponType[];
}

/**
 * Columns the results can be sorted by, including one per status effect, e.g. "status:7", and one
 * per attribute for scaling and requirements, e.g. "scaling:str"
 */
export type SortBy =
  | "total"
  | "name"
  | "level"
  | "stance"
  | "stamina"
  | "damagePerStamina"
  | "stancePerStamina"
  | "potential"
  | "repeatTime"
  | `status:${AttackPowerType}`
  | `scaling:${Attribute}`
  | `requirement:${Attribute}`;

export const statusSortBy = (statusType: AttackPowerType): SortBy => `status:${statusType}`;

export function isSortBy(value: unknown): value is SortBy {
  return (
    value === "total" ||
    value === "name" ||
    value === "level" ||
    value === "stance" ||
    value === "stamina" ||
    value === "damagePerStamina" ||
    value === "stancePerStamina" ||
    value === "potential" ||
    value === "repeatTime" ||
    (typeof value === "string" &&
      (/^status:\d+$/.test(value) || /^(scaling|requirement):(str|dex|int|fai|arc)$/.test(value)))
  );
}

export type UpdateAppState = (update: Partial<AppState>) => void;

export const defaultAppState: AppState = {
  startingClass: "Vagabond",
  stats: startingClasses.Vagabond,
  buffs: [],
  stackTier: 3,
  catalyst: "",
  catalystUpgradeLevel: 25,
  equipWeight: minEquipWeight,
  health: 100,
  buffSetups: [],
  upgradeLevels: [25],
  grips: ["1h"],
  showScaling: false,
  showStatus: false,
  showStance: true,
  showStamina: false,
  showDamagePerStamina: false,
  showStancePerStamina: false,
  showStanceBreak: false,
  showPotential: false,
  showNoRespec: true,
  showDps: false,
  tooltipTimings: {
    hits: true,
    cancel: true,
    roll: true,
    block: false,
    move: false,
    nextChain: true,
  },
  chainLimit: { mode: "none", steps: 3, seconds: 2 },
  showRequirements: false,
  closedAlerts: [],
  fastMode: false,
  meetRequirements: true,
  onlyBuffable: false,
  weaponFilters: defaultWeaponFilters,
  sortBy: "total",
  groupBy: "none",
  tableTab: "damage",
  resultsView: "table",
  compareAxes: { rows: "weapon", columns: "affinity" },
  chartWeapons: [],
  pins: [],
  chartRange: { min: null, max: null },
  reverse: false,
  objective: "totalAttack",
  limits: {
    maxLevels: {
      enabled: true,
      mode: "additional",
      values: { additional: 50, absolute: 100, runes: 1000000 },
    },
    minGain: { enabled: false, value: 2, relative: false },
    targetValue: { enabled: false, value: 600 },
    targetPotential: { enabled: false, value: 80 },
    minPotentialPerRemainingLevel: { enabled: false, value: 0.3 },
  },
  plannedStats: {},
  defenses: {
    [AttackPowerType.PHYSICAL]: { defense: 125, negation: 0 },
    [AttackPowerType.MAGIC]: { defense: 125, negation: 0 },
    [AttackPowerType.FIRE]: { defense: 125, negation: 0 },
    [AttackPowerType.LIGHTNING]: { defense: 125, negation: 0 },
    [AttackPowerType.HOLY]: { defense: 125, negation: 0 },
  },
  physicalNegation: { standard: 0, slash: 0, strike: 0, pierce: 0 },
  enemyArea: null,
  enemyKey: null,
  enemyHp: 0,
  enemyStance: 0,
  criticalEffects: {},
  stanceDamageRate: 1,
  hpBurnDamageRate: 1,
  enemyRipostes: null,
  enemyTypes: [],
  enemyInRealmOfShadow: null,
  scadutreeBlessing: false,
  scadutreeBlessingLevel: 0,
  ngPlus: 0,
  radahnBeaten: false,
  showFriendlyEnemies: false,
  attacks: ["R1"],
  ashesOfWar: [],
  offhandWeapon: null,
  offhandUpgradeLevel: 25,
  offhandAffinityId: null,
  offhandBuff: null,
  chainWeight: 0.5,
  sumChains: false,
  selectedWeapons: ["Uchigatana"],
  affinityIds: [0, 1, 2, 3, -1],
  selectedAmmo: [],
  weaponTypes: [],
};

const storageKey = "statCalculatorState";

/** Attacks saved under an earlier name: mounted attacks are named with both sides' buttons */
export const renamedAttacks: Record<string, AttackChoice> = {
  "Mounted R1": "Mounted R1/L1",
  "Mounted R2": "Mounted R2/L2",
  "Mounted Charged R2": "Mounted Charged R2/L2",
};

/**
 * Earlier versions stored the level limit as { enabled, value, absolute }, with a separate rune
 * budget limit
 */
function getStoredLevelLimit(stored: Record<string, unknown> | undefined): LevelLimit {
  const defaults = defaultAppState.limits.maxLevels;
  const maxLevels = stored?.maxLevels as Partial<LevelLimit & { value: number; absolute: boolean }>;
  if (maxLevels?.mode && maxLevels.values) {
    return { ...defaults, ...maxLevels, values: { ...defaults.values, ...maxLevels.values } };
  }
  const runeBudget = stored?.runeBudget as LimitSetting | undefined;
  const values = { ...defaults.values };
  if (maxLevels?.value != null)
    values[maxLevels.absolute ? "absolute" : "additional"] = maxLevels.value;
  if (runeBudget?.value != null) values.runes = runeBudget.value;
  return {
    enabled: (maxLevels?.enabled ?? defaults.enabled) || !!runeBudget?.enabled,
    mode:
      runeBudget?.enabled && !maxLevels?.enabled
        ? "runes"
        : maxLevels?.absolute
        ? "absolute"
        : "additional",
    values,
  };
}

/** Buff keys saved under an earlier kind */
export const renamedBuffs: Record<string, string> = {
  "weaponEffect:Twinbird Kite Shield": "offhand:Twinbird Kite Shield",
};

/** @returns buff keys saved by an earlier version, with renamed ones (renamedBuffs) updated */
function getStoredBuffs(buffs: readonly string[]): string[] {
  return buffs.map((key) => renamedBuffs[key] ?? key);
}

/** An attack saved by an earlier version, or undefined if it's one that's gone */
function getStoredAttack(attack: string): AttackChoice | undefined {
  // Earlier versions had a custom motion value instead of the base attack (the base attack is
  // gone: its ranged weapons' shot is the Standard Shot, and others' R1)
  if (attack === "custom" || attack === "base" || attack === ashAttack) return undefined;
  return renamedAttacks[attack] ?? (attack as AttackChoice);
}

/**
 * Earlier versions had one attack ("ash" for a skill, with one Ash of War, which weapons with a
 * fixed skill ignored) and one upgrade level
 */
function getStoredChoices(stored: {
  attacks?: unknown;
  ashesOfWar?: unknown;
  upgradeLevels?: unknown;
  attack?: string;
  ashOfWar?: string;
  upgradeLevel?: number;
}): Pick<AppState, "attacks" | "ashesOfWar" | "upgradeLevels"> {
  const upgradeLevels = Array.isArray(stored.upgradeLevels)
    ? (stored.upgradeLevels as number[])
    : [stored.upgradeLevel ?? defaultAppState.upgradeLevels[0]];
  if (Array.isArray(stored.attacks)) {
    return {
      attacks: (stored.attacks as string[]).flatMap((attack) => getStoredAttack(attack) ?? []),
      ashesOfWar: Array.isArray(stored.ashesOfWar) ? (stored.ashesOfWar as string[]) : [],
      upgradeLevels,
    };
  }
  if (stored.attack === ashAttack) {
    return {
      attacks: [],
      ashesOfWar: [fixedSkillsChoice, ...(stored.ashOfWar ? [stored.ashOfWar] : [])],
      upgradeLevels,
    };
  }
  return {
    attacks: [(stored.attack && getStoredAttack(stored.attack)) || "R1"],
    ashesOfWar: [],
    upgradeLevels,
  };
}

/**
 * @param json the settings saved in localStorage, by this or an earlier version
 * @returns the settings, with ones saved differently by earlier versions converted, and the defaults
 * for ones that weren't saved (all the defaults if they can't be read)
 */
export function parseStoredAppState(json: string | null): AppState {
  try {
    const { attack, ashOfWar, upgradeLevel, twoHanding, criticalDamageRate, ...stored } =
      JSON.parse(json ?? "{}") as Omit<Partial<AppState>, "limits"> & {
        criticalDamageRate?: number;
        limits?: Record<string, unknown> & Partial<LimitSettings>;
        attack?: string;
        ashOfWar?: string;
        upgradeLevel?: number;
        twoHanding?: boolean;
      };
    const choices = getStoredChoices({ ...stored, attack, ashOfWar, upgradeLevel });
    return {
      ...defaultAppState,
      ...stored,
      ...choices,
      // Only known limits, since their settings change between versions
      limits: {
        maxLevels: getStoredLevelLimit(stored.limits),
        minGain: { ...defaultAppState.limits.minGain, ...stored.limits?.minGain },
        targetValue: { ...defaultAppState.limits.targetValue, ...stored.limits?.targetValue },
        targetPotential: {
          ...defaultAppState.limits.targetPotential,
          ...stored.limits?.targetPotential,
        },
        minPotentialPerRemainingLevel: {
          ...defaultAppState.limits.minPotentialPerRemainingLevel,
          ...stored.limits?.minPotentialPerRemainingLevel,
        },
      },
      // Earlier versions had one critical damage rate (Crucible Knights' 0.7) for every critical hit
      ...(!stored.criticalEffects &&
        criticalDamageRate != null &&
        criticalDamageRate !== 1 && {
          criticalEffects: Object.fromEntries(
            ["Riposte", "Backstab", "Grab"].map((name) => [
              name,
              { damageRate: criticalDamageRate },
            ]),
          ),
        }),
      // Earlier versions saved 0 for stats that weren't planned
      plannedStats: Object.fromEntries(
        Object.entries(stored.plannedStats ?? {}).filter(([, value]) => value > 0),
      ),
      defenses: { ...defaultAppState.defenses, ...stored.defenses },
      tooltipTimings: { ...defaultAppState.tooltipTimings, ...stored.tooltipTimings },
      weaponFilters: { ...defaultAppState.weaponFilters, ...stored.weaponFilters },
      chainLimit: { ...defaultAppState.chainLimit, ...stored.chainLimit },
      physicalNegation: { ...defaultAppState.physicalNegation, ...stored.physicalNegation },
      // Great Arrows and Radahn's Spears were one choice before Radahn's Spears got the Lion
      // Greatbow's bonus
      selectedAmmo: (stored.selectedAmmo ?? defaultAppState.selectedAmmo).flatMap((key) =>
        key === "greatarrow:Great Arrow/Radahn's Spear"
          ? ["greatarrow:Great Arrow", "greatarrow:Radahn's Spear"]
          : [key],
      ),
      // The Twinbird Kite Shield was an active weapon effect before HP applied it as a passive
      buffs: getStoredBuffs(stored.buffs ?? defaultAppState.buffs),
      buffSetups: (stored.buffSetups ?? defaultAppState.buffSetups).map((setup) => ({
        ...setup,
        buffs: getStoredBuffs(setup.buffs),
      })),
      // Pins from before several upgrade levels could be compared had the one level, and from
      // before both grips could be compared, the two handing setting
      pins: Array.isArray(stored.pins)
        ? stored.pins
            .map((pin: Pin) =>
              pin && typeof pin.upgradeLevel !== "number"
                ? {
                    ...pin,
                    upgradeLevel:
                      pin.frozen?.request.regularUpgradeLevel ??
                      upgradeLevel ??
                      defaultAppState.upgradeLevels[0],
                  }
                : pin,
            )
            .map((pin: Pin) =>
              pin && typeof pin.twoHanding !== "boolean"
                ? { ...pin, twoHanding: pin.frozen?.request.twoHanding ?? twoHanding ?? false }
                : pin,
            )
            .filter(isPin)
        : [],
      // Earlier versions had a two handing checkbox
      grips:
        Array.isArray(stored.grips) && stored.grips.length
          ? stored.grips
          : twoHanding
          ? ["2h"]
          : defaultAppState.grips,
      // Sort columns can be removed between versions
      sortBy: isSortBy(stored.sortBy) ? stored.sortBy : defaultAppState.sortBy,
      groupBy: isGroupBy(stored.groupBy) ? stored.groupBy : defaultAppState.groupBy,
      tableTab: isTableTab(stored.tableTab) ? stored.tableTab : defaultAppState.tableTab,
      resultsView: isResultsView(stored.resultsView)
        ? stored.resultsView
        : defaultAppState.resultsView,
      compareAxes:
        isCompareDim(stored.compareAxes?.rows) &&
        isCompareDim(stored.compareAxes?.columns) &&
        stored.compareAxes.rows !== stored.compareAxes.columns
          ? { rows: stored.compareAxes.rows, columns: stored.compareAxes.columns }
          : defaultAppState.compareAxes,
    };
  } catch {
    return defaultAppState;
  }
}

function getInitialAppState(): AppState {
  try {
    return parseStoredAppState(localStorage.getItem(storageKey));
  } catch {
    // Storage may be unavailable (e.g. private browsing)
    return defaultAppState;
  }
}

/**
 * Manages all of the user's inputs, and saves/loads them in localStorage for future page loads
 */
export default function useAppState(): [AppState, UpdateAppState] {
  const [appState, setAppState] = useState<AppState>(getInitialAppState);

  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(appState));
    } catch {
      // Storage may be unavailable (e.g. private browsing); settings just won't persist
    }
  }, [appState]);

  const [updateAppState] = useState<UpdateAppState>(() => (update: Partial<AppState>) => {
    noteSettingsChange();
    setAppState((prevAppState) => ({ ...prevAppState, ...update }));
  });

  return [appState, updateAppState];
}

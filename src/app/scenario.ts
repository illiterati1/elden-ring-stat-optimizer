/**
 * A scenario: the settings that decide the results, with things named as the game names them rather
 * than by ID, for share links and agents. Display preferences (columns, chart, pins, tooltips) aren't
 * part of it.
 */
import {
  AttackPowerType,
  allAttributes,
  allEnemyTypes,
  type EnemyType,
  type Objective,
  allStats,
  type StartingClassName,
  type Stats,
  type StackTier,
  type EnemySettings,
  type AttackChoice,
} from "../engine/types.ts";
import type { WeaponFilters } from "./weaponFilters.ts";
import {
  affinityOptions,
  damageTypeLabels,
  objectiveOptions,
  statusTypes,
  weaponTypeLabels,
} from "./uiUtils.ts";
import {
  allPhysicalTypes,
  defaultAppState,
  isSortBy,
  renamedAttacks,
  renamedBuffs,
  type AppState,
  type ChainLimitSetting,
  type Grip,
  type LimitSettings,
  type PhysicalType,
  type SortBy,
} from "./useAppState.ts";
import {
  allAttacks,
  fixedSkillsChoice,
  maxNgPlus,
  stackTiers,
  startingClasses,
} from "../engine/constants.ts";
import { getEnemySettings } from "../engine/engine.ts";
import type { BuffItem, EnemyAreaItem, EnemyItem, PageData } from "../engine/pageData.ts";

const damageTypeKeys = {
  physical: AttackPowerType.PHYSICAL,
  magic: AttackPowerType.MAGIC,
  fire: AttackPowerType.FIRE,
  lightning: AttackPowerType.LIGHTNING,
  holy: AttackPowerType.HOLY,
} as const;
type DamageTypeKey = keyof typeof damageTypeKeys;
const elementalTypeKeys = ["magic", "fire", "lightning", "holy"] as const;
type NegationKey = PhysicalType | typeof elementalTypeKeys[number];

/** The name ashesOfWar gives fixedSkillsChoice, as the picker labels it */
const fixedSkillsName = "Fixed skills";

export interface Scenario {
  class: string;
  stats: Stats;
  plannedStats: Partial<Stats>;
  limits: LimitSettings;
  /** "Total damage", "Spell scaling" or "<damage type> damage" */
  objective: string;
  meetRequirements: boolean;
  /** The rows' stats and values are where the best path that never lowers a stat ends */
  neverRespec: boolean;
  onlyBuffable: boolean;
  /** As in the app, but with damage types and statuses by name */
  weaponFilters: Omit<WeaponFilters, "damageTypes" | "statusTypes"> & {
    damageTypes: string[];
    statusTypes: string[];
  };
  /** Base weapon names, without an affinity */
  weapons: string[];
  weaponTypes: string[];
  affinities: string[];
  /** Ammunition, each a group's names joined by "/" (one of them is enough when reading) */
  ammo: string[];
  upgradeLevels: number[];
  grips: Grip[];
  attacks: string[];
  /** Ash of War picker choices, and "Fixed skills" for weapons' own skills */
  ashesOfWar: string[];
  /** The off hand weapon for powerstance attacks ("" for the same weapon), its affinity and buff */
  offhand: { weapon: string; upgradeLevel: number; affinity: string; buff: string };
  /** By name, or "kind:name" for the few names several kinds of buff share */
  buffs: string[];
  stackTier: number;
  catalyst: { weapon: string; upgradeLevel: number };
  equipWeight: number;
  health: number;
  enemy: {
    area: string;
    /** By name, or by key (name|NpcParam ID) where several in the area share it */
    name: string;
    ngPlus: number;
    radahnBeaten: boolean;
    // Without an enemy, only those that differ from the area's (or the defaults, without an area)
    hp?: number;
    stance?: number;
    types?: string[];
    defense?: Partial<Record<DamageTypeKey, number>>;
    negation?: Partial<Record<NegationKey, number>>;
  };
  blessing: { enabled: boolean; level: number };
  chainWeight: number;
  sumChains: boolean;
  chainLimit: ChainLimitSetting;
  /** As in the app, but with statuses by name, e.g. "status:Bleed" */
  sortBy: string;
  reverse: boolean;
  showDps: boolean;
}

/** The app settings a scenario sets: opening one replaces these and keeps the rest */
export type ScenarioSettings = Pick<
  AppState,
  | "startingClass"
  | "stats"
  | "plannedStats"
  | "limits"
  | "objective"
  | "meetRequirements"
  | "showNoRespec"
  | "onlyBuffable"
  | "weaponFilters"
  | "selectedWeapons"
  | "weaponTypes"
  | "affinityIds"
  | "selectedAmmo"
  | "upgradeLevels"
  | "grips"
  | "attacks"
  | "ashesOfWar"
  | "offhandWeapon"
  | "offhandUpgradeLevel"
  | "offhandAffinityId"
  | "offhandBuff"
  | "buffs"
  | "stackTier"
  | "catalyst"
  | "catalystUpgradeLevel"
  | "equipWeight"
  | "health"
  | "ngPlus"
  | "radahnBeaten"
  | "scadutreeBlessing"
  | "scadutreeBlessingLevel"
  | "chainWeight"
  | "sumChains"
  | "chainLimit"
  | "sortBy"
  | "reverse"
  | "showDps"
  | keyof EnemySettings
>;

/** The game data names are looked up in (the engine's page data) */
export type ScenarioData = Pick<
  PageData,
  "weapons" | "buffs" | "ammo" | "ashChoices" | "enemyAreas"
>;

/** An area's settings (the engine's, as getAreaSettings) */
const getAreaSettings = (area: EnemyAreaItem, ngPlus: number) =>
  getEnemySettings(area.name, undefined, ngPlus, false);

/** The game data writing a scenario needs: names that need more than a name to tell them apart */
export type ScenarioNames = Pick<ScenarioData, "buffs" | "enemyAreas">;

const afterColon = (key: string) => key.slice(key.indexOf(":") + 1);

/**
 * @returns a function that gives a buff key's name in a scenario: the buff's name, or its key
 * ("kind:name") for the few names several kinds of buff share
 */
export function getBuffNamer(buffs: readonly Pick<BuffItem, "name">[]) {
  const counts = new Map<string, number>();
  for (const { name } of buffs) counts.set(name, (counts.get(name) ?? 0) + 1);
  return (key: string) => ((counts.get(afterColon(key)) ?? 0) > 1 ? key : afterColon(key));
}

/** The enemy settings without an area or enemy */
const defaultEnemySettings: EnemySettings = {
  enemyArea: defaultAppState.enemyArea,
  enemyKey: defaultAppState.enemyKey,
  enemyInRealmOfShadow: defaultAppState.enemyInRealmOfShadow,
  enemyHp: defaultAppState.enemyHp,
  enemyStance: defaultAppState.enemyStance,
  criticalEffects: defaultAppState.criticalEffects,
  stanceDamageRate: defaultAppState.stanceDamageRate,
  hpBurnDamageRate: defaultAppState.hpBurnDamageRate,
  enemyRipostes: defaultAppState.enemyRipostes,
  enemyTypes: defaultAppState.enemyTypes,
  defenses: defaultAppState.defenses,
  physicalNegation: defaultAppState.physicalNegation,
};

const withoutBossTag = (name: string) => name.replace(" [Boss]", "");

/**
 * @returns an enemy's name in a scenario: as the picker shows it, without "[Boss]", or its key if
 * another enemy in the area has that name
 */
export function getEnemyScenarioName(area: EnemyAreaItem | undefined, enemyKey: string) {
  const name = withoutBossTag(enemyKey.split("|")[0]);
  const shared = area?.enemies.filter((other) => withoutBossTag(other.name) === name).length !== 1;
  return shared ? enemyKey : name;
}

function getEnemyFields(state: AppState, data: ScenarioNames): Scenario["enemy"] {
  const area = data.enemyAreas.find(({ name }) => name === state.enemyArea);
  const enemy: Scenario["enemy"] = {
    area: state.enemyArea ?? "",
    name: "",
    ngPlus: state.ngPlus,
    radahnBeaten: state.radahnBeaten,
  };
  if (state.enemyKey != null) {
    return { ...enemy, name: getEnemyScenarioName(area, state.enemyKey) };
  }

  // Edited by hand, or the area's
  const base = area ? getAreaSettings(area, state.ngPlus) : defaultEnemySettings;
  const defense: Partial<Record<DamageTypeKey, number>> = {};
  for (const [key, type] of Object.entries(damageTypeKeys) as [DamageTypeKey, AttackPowerType][]) {
    const value = state.defenses[type as keyof AppState["defenses"]].defense;
    if (value !== base.defenses[type as keyof AppState["defenses"]].defense) defense[key] = value;
  }
  const negation: Partial<Record<NegationKey, number>> = {};
  for (const type of allPhysicalTypes) {
    if (state.physicalNegation[type] !== base.physicalNegation[type]) {
      negation[type] = state.physicalNegation[type];
    }
  }
  for (const key of elementalTypeKeys) {
    const type = damageTypeKeys[key];
    const value = state.defenses[type].negation;
    if (value !== base.defenses[type].negation) negation[key] = value;
  }
  return {
    ...enemy,
    ...(state.enemyHp !== base.enemyHp && { hp: state.enemyHp }),
    ...(state.enemyStance !== base.enemyStance && { stance: state.enemyStance }),
    ...(state.enemyTypes.join() !== base.enemyTypes.join() && { types: [...state.enemyTypes] }),
    ...(Object.keys(defense).length > 0 && { defense }),
    ...(Object.keys(negation).length > 0 && { negation }),
  };
}

const objectiveLabel = (objective: Objective) =>
  objectiveOptions.find(([value]) => value === objective)?.[1] ?? "";

/** @returns the scenario of the app's settings */
export function toScenario(state: AppState, data: ScenarioNames): Scenario {
  const buffName = getBuffNamer(data.buffs);
  const affinityName = (id: number) => affinityOptions.get(id)?.text ?? String(id);
  return {
    class: state.startingClass,
    stats: { ...state.stats },
    plannedStats: { ...state.plannedStats },
    limits: state.limits,
    objective: objectiveLabel(state.objective),
    meetRequirements: state.meetRequirements,
    neverRespec: state.showNoRespec,
    onlyBuffable: state.onlyBuffable,
    weaponFilters: {
      ...state.weaponFilters,
      damageTypes: state.weaponFilters.damageTypes.map((type) => damageTypeLabels.get(type) ?? ""),
      statusTypes: state.weaponFilters.statusTypes.map(
        (type) => statusTypes.get(type)?.label ?? "",
      ),
    },
    weapons: [...state.selectedWeapons],
    weaponTypes: state.weaponTypes.map((type) => weaponTypeLabels.get(type) ?? String(type)),
    affinities: state.affinityIds.map(affinityName),
    ammo: state.selectedAmmo.map(afterColon),
    upgradeLevels: [...state.upgradeLevels],
    grips: [...state.grips],
    attacks: [...state.attacks],
    ashesOfWar: state.ashesOfWar.map((choice) =>
      choice === fixedSkillsChoice ? fixedSkillsName : choice,
    ),
    offhand: {
      weapon: state.offhandWeapon ?? "",
      upgradeLevel: state.offhandUpgradeLevel,
      affinity: state.offhandAffinityId == null ? "" : affinityName(state.offhandAffinityId),
      buff: state.offhandBuff == null ? "" : buffName(state.offhandBuff),
    },
    buffs: state.buffs.map(buffName),
    stackTier: state.stackTier,
    catalyst: { weapon: state.catalyst, upgradeLevel: state.catalystUpgradeLevel },
    equipWeight: state.equipWeight,
    health: state.health,
    enemy: getEnemyFields(state, data),
    blessing: { enabled: state.scadutreeBlessing, level: state.scadutreeBlessingLevel },
    chainWeight: state.chainWeight,
    sumChains: state.sumChains,
    chainLimit: state.chainLimit,
    sortBy: state.sortBy.replace(
      /^status:(\d+)$/,
      (match, type) => `status:${statusTypes.get(Number(type) as AttackPowerType)?.label ?? type}`,
    ),
    reverse: state.reverse,
    showDps: state.showDps,
  };
}

/** The scenario of the default settings: what a scenario's missing settings are */
export const defaultScenario: Scenario = toScenario(defaultAppState, { buffs: [], enemyAreas: [] });

/**
 * @returns the settings a scenario with a class has when it leaves them out: the defaults, with the
 * class's starting stats
 */
export function getScenarioDefaults(startingClass: string | undefined): Scenario {
  const stats = startingClasses[startingClass as StartingClassName];
  return stats ? { ...defaultScenario, stats } : defaultScenario;
}

/**
 * Every setting a scenario can have, with a value of its type: the defaults, and the settings only
 * some scenarios have. Lists of numbers have a number in them.
 */
export const scenarioSchema: Scenario = {
  ...defaultScenario,
  plannedStats: defaultScenario.stats,
  enemy: {
    ...defaultScenario.enemy,
    hp: 0,
    stance: 0,
    types: [],
    defense: { physical: 0, magic: 0, fire: 0, lightning: 0, holy: 0 },
    negation: {
      standard: 0,
      slash: 0,
      strike: 0,
      pierce: 0,
      magic: 0,
      fire: 0,
      lightning: 0,
      holy: 0,
    },
  },
};

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** @returns "number" for lists like the schema's upgradeLevels, otherwise "string" */
export const listItemType = (schemaList: readonly unknown[]) =>
  typeof schemaList[0] === "number" ? "number" : "string";

const describeType = (schemaValue: unknown) =>
  Array.isArray(schemaValue)
    ? `a list of ${listItemType(schemaValue)}s`
    : isObject(schemaValue)
    ? "an object"
    : `a ${typeof schemaValue}`;

/**
 * @returns the input's settings that the schema has, with its types (finite numbers), reporting the
 * others
 */
export function pickValid(
  schema: unknown,
  input: unknown,
  path: string,
  errors: string[],
): unknown {
  const valid = Array.isArray(schema)
    ? Array.isArray(input) &&
      input.every((item) =>
        listItemType(schema) === "number" ? Number.isFinite(item) : typeof item === "string",
      )
    : isObject(schema)
    ? isObject(input)
    : typeof schema === "number"
    ? Number.isFinite(input)
    : typeof input === typeof schema;
  if (!valid) {
    errors.push(`${path} should be ${describeType(schema)}`);
    return undefined;
  }
  if (!isObject(schema)) return Array.isArray(input) ? [...input] : input;

  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const keyPath = path ? `${path}.${key}` : key;
    if (!Object.hasOwn(schema, key)) {
      errors.push(`Unknown setting: ${keyPath}`);
      continue;
    }
    const picked = pickValid(schema[key], value, keyPath, errors);
    if (picked !== undefined) result[key] = picked;
  }
  return result;
}

/** @returns the base with the values of the settings over it, objects merged */
export function mergeSettings<T>(base: T, over: unknown): T {
  if (!isObject(base) || !isObject(over)) return (over ?? base) as T;
  const result: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(over)) result[key] = mergeSettings(result[key], value);
  return result as T;
}

/** Ignores case, accents, apostrophes and extra spaces */
export const looseName = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/['‘’`]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

/** The most of the values an ambiguous name could be that its error lists */
const maxAmbiguousShown = 5;

/**
 * @returns a function that finds the value with a name, an exact match first, reporting names that
 * match none or several
 */
export function nameLookup<T>(
  what: string,
  entries: Iterable<readonly [name: string, value: T]>,
  errors: string[],
  describe: (value: T) => string = String,
) {
  const exact = new Map<string, T[]>();
  const loose = new Map<string, T[]>();
  const add = (map: Map<string, T[]>, name: string, value: T) => {
    const values = map.get(name) ?? [];
    if (!values.includes(value)) values.push(value);
    map.set(name, values);
  };
  for (const [name, value] of entries) {
    add(exact, name, value);
    add(loose, looseName(name), value);
  }
  return (name: string): T | undefined => {
    const values = exact.get(name) ?? loose.get(looseName(name));
    if (!values) errors.push(`Unknown ${what}: ${name}`);
    else if (values.length > 1) {
      const shown = values.slice(0, maxAmbiguousShown).map(describe).join(", ");
      const more = values.length - maxAmbiguousShown;
      errors.push(
        `Ambiguous ${what}: ${name} (one of ${shown}${more > 0 ? ` and ${more} more` : ""})`,
      );
    } else return values[0];
    return undefined;
  };
}

/** @returns the values of the names found, each once */
function lookUpAll<T>(names: readonly string[], lookup: (name: string) => T | undefined): T[] {
  return [...new Set(names.flatMap((name) => lookup(name) ?? []))];
}

/** @returns the value if it's an integer from min to max, otherwise reports it and returns undefined */
function checkRange(
  what: string,
  value: number,
  min: number,
  max: number,
  errors: string[],
): number | undefined {
  if (Number.isInteger(value) && value >= min && value <= max) return value;
  errors.push(`${what} should be a whole number from ${min} to ${max}: ${value}`);
  return undefined;
}

function getEnemySettingsOf(
  enemy: Scenario["enemy"],
  data: ScenarioData,
  errors: string[],
): EnemySettings {
  const area = enemy.area
    ? nameLookup(
        "area",
        data.enemyAreas.map((area) => [area.name, area] as const),
        errors,
        (area) => area.name,
      )(enemy.area)
    : undefined;

  if (enemy.name) {
    const candidates = (area ? [area] : data.enemyAreas).flatMap((area) =>
      area.enemies.map((enemy) => ({ area, enemy })),
    );
    // The same enemy in several areas is one enemy, in the first of them
    const byKey = new Map<string, { area: EnemyAreaItem; enemy: EnemyItem }>();
    for (const candidate of candidates) {
      const { key } = candidate.enemy;
      if (!byKey.has(key)) byKey.set(key, candidate);
    }
    const found = nameLookup(
      "enemy",
      [...byKey].flatMap(([key, candidate]) => [
        [key, candidate] as const,
        [candidate.enemy.name, candidate] as const,
        [withoutBossTag(candidate.enemy.name), candidate] as const,
      ]),
      errors,
      ({ area, enemy }) => `${enemy.key} in ${area.name}`,
    )(enemy.name);
    if (found) {
      return getEnemySettings(found.area.name, found.enemy.key, enemy.ngPlus, enemy.radahnBeaten);
    }
  }

  // Without an enemy: the area's defenses (or the defaults), and any edited
  const base = area ? getAreaSettings(area, enemy.ngPlus) : defaultEnemySettings;
  const defenses = { ...base.defenses };
  for (const [key, value] of Object.entries(enemy.defense ?? {}) as [DamageTypeKey, number][]) {
    const type = damageTypeKeys[key];
    defenses[type] = { ...defenses[type], defense: value };
  }
  const physicalNegation = { ...base.physicalNegation };
  for (const [key, value] of Object.entries(enemy.negation ?? {}) as [NegationKey, number][]) {
    if (key in physicalNegation) physicalNegation[key as PhysicalType] = value;
    else {
      const type = damageTypeKeys[key as DamageTypeKey];
      defenses[type] = { ...defenses[type], negation: value };
    }
  }
  const enemyTypes = enemy.types
    ? lookUpAll(
        enemy.types,
        nameLookup(
          "enemy type",
          allEnemyTypes.map((type) => [type, type] as const),
          errors,
        ),
      )
    : base.enemyTypes;
  return {
    ...base,
    defenses,
    physicalNegation,
    enemyHp: enemy.hp ?? base.enemyHp,
    enemyStance: enemy.stance ?? base.enemyStance,
    enemyTypes,
    // As when editing defenses by hand: every ancient dragon takes 0.2x stance damage
    stanceDamageRate: (enemyTypes as readonly EnemyType[]).includes("ancientDragon") ? 0.2 : 1,
  };
}

/**
 * @param input a scenario, or part of one (the rest are the defaults), e.g. from JSON
 * @returns the app settings the scenario sets, and what in it couldn't be read (left out, or the
 * default in its place)
 */
export function fromScenario(
  input: unknown,
  data: ScenarioData,
): { settings: ScenarioSettings; errors: string[] } {
  const errors: string[] = [];
  const valid = pickValid(scenarioSchema, input, "", errors) as Partial<Scenario> | undefined;
  const startingClass = nameLookup(
    "class",
    Object.keys(startingClasses).map((name) => [name, name as StartingClassName] as const),
    errors,
  )(valid?.class ?? defaultScenario.class);
  const scenario = mergeSettings(getScenarioDefaults(startingClass), valid);
  const defaults = defaultAppState;

  const weaponNames = [...new Set(data.weapons.map(({ weaponName }) => weaponName))];
  const findWeapon = nameLookup(
    "weapon",
    weaponNames.map((name) => [name, name] as const),
    errors,
  );
  const findCatalyst = nameLookup(
    "catalyst",
    data.weapons
      .filter((weapon) => weapon.sorceryTool || weapon.incantationTool)
      .map(({ weaponName }) => [weaponName, weaponName] as const),
    errors,
  );
  const findAffinity = nameLookup(
    "affinity",
    [...affinityOptions].map(([id, { text }]) => [text, id] as const),
    errors,
  );
  const findBuff = nameLookup(
    "buff",
    [
      ...data.buffs.flatMap((buff) => [
        [buff.key, buff.key] as const,
        // (a name several kinds share is ambiguous without its kind)
        [buff.name, buff.key] as const,
      ]),
      ...Object.entries(renamedBuffs),
    ],
    errors,
  );
  const findStatus = nameLookup(
    "status",
    [...statusTypes].map(([type, { label }]) => [label, type] as const),
    errors,
  );

  const classStats = startingClasses[startingClass ?? defaults.startingClass];
  const stats = { ...classStats };
  for (const stat of allStats) {
    stats[stat] = checkRange(stat, scenario.stats[stat], 1, 99, errors) ?? classStats[stat];
  }
  const plannedStats: Partial<Stats> = {};
  for (const stat of allStats) {
    const value = scenario.plannedStats[stat];
    // (0 is not planned)
    const planned = value ? checkRange(`Planned ${stat}`, value, 1, 99, errors) : undefined;
    if (planned) plannedStats[stat] = planned;
  }
  const upgradeLevel = (what: string, value: number, fallback: number) =>
    checkRange(what, value, 0, 25, errors) ?? fallback;

  const objective =
    nameLookup(
      "objective",
      objectiveOptions.flatMap(([value, label]) => [
        [label, value] as const,
        [String(value), value] as const,
      ]),
      errors,
    )(scenario.objective) ?? defaults.objective;

  const sortBy = scenario.sortBy.replace(/^status:(.+)$/, (match, name: string) =>
    /^\d+$/.test(name) ? match : `status:${findStatus(name) ?? name}`,
  );

  const offhandWeapon = scenario.offhand.weapon
    ? findWeapon(scenario.offhand.weapon) ?? null
    : null;
  const offhandBuff = scenario.offhand.buff ? findBuff(scenario.offhand.buff) ?? null : null;
  const catalyst = scenario.catalyst.weapon ? findCatalyst(scenario.catalyst.weapon) ?? "" : "";

  const settings: ScenarioSettings = {
    startingClass: startingClass ?? defaults.startingClass,
    stats,
    plannedStats,
    limits: {
      ...scenario.limits,
      maxLevels: {
        ...scenario.limits.maxLevels,
        mode: (["additional", "absolute", "runes"] as const).includes(
          scenario.limits.maxLevels.mode,
        )
          ? scenario.limits.maxLevels.mode
          : defaults.limits.maxLevels.mode,
      },
    },
    objective,
    meetRequirements: scenario.meetRequirements,
    showNoRespec: scenario.neverRespec,
    onlyBuffable: scenario.onlyBuffable,
    weaponFilters: {
      ...scenario.weaponFilters,
      damageTypes: lookUpAll(
        scenario.weaponFilters.damageTypes,
        nameLookup(
          "damage type",
          [...damageTypeLabels].map(([type, label]) => [label, type] as const),
          errors,
        ),
      ),
      statusTypes: lookUpAll(scenario.weaponFilters.statusTypes, findStatus),
      scalesWith: scenario.weaponFilters.scalesWith.filter((attribute) =>
        ["str", "dex", "int", "fai", "arc"].includes(attribute),
      ),
      physicalTypes: scenario.weaponFilters.physicalTypes.filter((type) =>
        allPhysicalTypes.includes(type),
      ),
    },
    selectedWeapons: lookUpAll(scenario.weapons, findWeapon),
    weaponTypes: lookUpAll(
      scenario.weaponTypes,
      nameLookup(
        "weapon type",
        [...weaponTypeLabels].map(([type, label]) => [label, type] as const),
        errors,
      ),
    ),
    affinityIds: lookUpAll(scenario.affinities, findAffinity),
    selectedAmmo: lookUpAll(
      scenario.ammo,
      nameLookup(
        "ammunition",
        data.ammo.flatMap((group) => [
          [group.names.join("/"), group.key] as const,
          ...group.names.map((name) => [name, group.key] as const),
        ]),
        errors,
      ),
    ),
    upgradeLevels: [
      ...new Set(
        scenario.upgradeLevels.flatMap(
          (level) => checkRange("Upgrade level", level, 0, 25, errors) ?? [],
        ),
      ),
    ],
    grips: lookUpAll(
      scenario.grips,
      nameLookup(
        "grip",
        (["1h", "2h"] as const).map((grip) => [grip, grip] as const),
        errors,
      ),
    ),
    attacks: lookUpAll(
      scenario.attacks,
      nameLookup(
        "attack",
        [
          ...allAttacks.map((attack) => [attack, attack] as const),
          ...Object.entries(renamedAttacks),
        ] as [string, AttackChoice][],
        errors,
      ),
    ),
    ashesOfWar: lookUpAll(
      scenario.ashesOfWar,
      nameLookup(
        "Ash of War",
        [
          [fixedSkillsName, fixedSkillsChoice] as const,
          [fixedSkillsChoice, fixedSkillsChoice] as const,
          ...data.ashChoices.flatMap(({ value, label }) => [
            [value, value] as const,
            [label, value] as const,
          ]),
        ],
        errors,
      ),
    ),
    offhandWeapon,
    offhandUpgradeLevel: upgradeLevel(
      "Off hand upgrade level",
      scenario.offhand.upgradeLevel,
      defaults.offhandUpgradeLevel,
    ),
    offhandAffinityId:
      offhandWeapon && scenario.offhand.affinity
        ? findAffinity(scenario.offhand.affinity) ?? null
        : null,
    offhandBuff,
    buffs: lookUpAll(scenario.buffs, findBuff),
    stackTier: stackTiers.includes(scenario.stackTier as StackTier)
      ? (scenario.stackTier as StackTier)
      : defaults.stackTier,
    catalyst,
    catalystUpgradeLevel: upgradeLevel(
      "Catalyst upgrade level",
      scenario.catalyst.upgradeLevel,
      defaults.catalystUpgradeLevel,
    ),
    equipWeight: scenario.equipWeight,
    health: checkRange("Health", scenario.health, 0, 100, errors) ?? defaults.health,
    ngPlus: checkRange("NG+", scenario.enemy.ngPlus, 0, maxNgPlus, errors) ?? defaults.ngPlus,
    radahnBeaten: scenario.enemy.radahnBeaten,
    ...getEnemySettingsOf(scenario.enemy, data, errors),
    scadutreeBlessing: scenario.blessing.enabled,
    scadutreeBlessingLevel:
      checkRange("Blessing level", scenario.blessing.level, 0, 20, errors) ??
      defaults.scadutreeBlessingLevel,
    chainWeight: scenario.chainWeight,
    sumChains: scenario.sumChains,
    chainLimit: {
      ...scenario.chainLimit,
      mode: (["none", "steps", "seconds"] as const).includes(scenario.chainLimit.mode)
        ? scenario.chainLimit.mode
        : defaults.chainLimit.mode,
    },
    sortBy: isSortBy(sortBy) ? (sortBy as SortBy) : defaults.sortBy,
    reverse: scenario.reverse,
    showDps: scenario.showDps,
  };
  if (!isSortBy(sortBy)) errors.push(`Unknown sort column: ${scenario.sortBy}`);
  return { settings, errors };
}

/** The sort columns a scenario can have, with statuses by name */
function getSortByNames() {
  return [
    "total",
    "name",
    "level",
    "stance",
    "stamina",
    "damagePerStamina",
    "stancePerStamina",
    "repeatTime",
    ...[...statusTypes.values()].map(({ label }) => `status:${label}`),
    ...["scaling", "requirement"].flatMap((kind) =>
      allAttributes.map((attribute) => `${kind}:${attribute}`),
    ),
  ];
}

/** What some settings are, for agents: what can't be told from their names and values */
const scenarioDescriptions: Record<string, string> = {
  stats: "The character's current stats",
  plannedStats: "Stats to respec into or level towards before optimizing (0 or left out: as now)",
  weapons: "Base weapon names, without an affinity (see list_weapons)",
  weaponTypes: "Every weapon of these types is included, as well as the weapons",
  upgradeLevels: "Upgrade levels to compare, on the regular scale (0 to 25)",
  buffs: "By name (see list_buffs)",
  catalyst: "The staff or seal weapon buff spells are cast with",
  "offhand.weapon": 'For powerstance attacks: a base weapon name, or "" for the same weapon',
  "enemy.area": "See list_enemies",
  "enemy.name": "See list_enemies. Its defenses and HP are filled in.",
  "enemy.hp": "Without an enemy: its max HP (0 if unknown)",
  "enemy.stance": "Without an enemy: the stance damage that breaks its stance (0 if unknown)",
  "enemy.defense": "Without an enemy: defenses that differ from the area's (or the defaults)",
  "enemy.negation": "Without an enemy: negations (percent) that differ from the area's",
  equipWeight: "Equip weight besides the weapons', for the Blue Dancer Charm",
  health: "HP percentage, for buffs that depend on it",
  chainWeight: "How much each step of a chain counts relative to the one before it",
  sumChains: "Add up a chain's steps rather than taking their weighted average",
  neverRespec:
    "Each row's stats and values are where the best leveling path that never lowers a stat (no respec) ends, rather than the best stats at that level",
  showDps: "Damage and the rest per second, repeating the attack as fast as possible",
  reverse: "Reverse the sort column's order",
};

/**
 * @returns a JSON Schema of a scenario, or part of one: each setting's type, and the names it can
 * have where there are few enough to list
 */
export function getScenarioJsonSchema(data: Pick<ScenarioData, "ashChoices" | "ammo">) {
  const affinities = [...affinityOptions.values()].map(({ text }) => text);
  const enums: Record<string, readonly (string | number)[]> = {
    class: Object.keys(startingClasses),
    objective: objectiveOptions.map(([, label]) => label),
    "weaponFilters.damageTypes": [...damageTypeLabels.values()],
    "weaponFilters.statusTypes": [...statusTypes.values()].map(({ label }) => label),
    "weaponFilters.scalesWith": allAttributes,
    "weaponFilters.physicalTypes": allPhysicalTypes,
    "limits.maxLevels.mode": ["additional", "absolute", "runes"],
    weaponTypes: [...weaponTypeLabels.values()],
    affinities,
    ammo: data.ammo.map((group) => group.names.join("/")),
    grips: ["1h", "2h"],
    attacks: allAttacks,
    ashesOfWar: [fixedSkillsName, ...data.ashChoices.map(({ value }) => value)],
    "offhand.affinity": ["", ...affinities],
    stackTier: stackTiers,
    "enemy.types": allEnemyTypes,
    "chainLimit.mode": ["none", "steps", "seconds"],
    sortBy: getSortByNames(),
  };
  const toJsonSchema = (value: unknown, path: string): Record<string, unknown> => {
    const names = enums[path];
    const description = scenarioDescriptions[path];
    const schema: Record<string, unknown> = Array.isArray(value)
      ? {
          type: "array",
          items: names ? { enum: names } : { type: listItemType(value) },
        }
      : isObject(value)
      ? {
          type: "object",
          properties: Object.fromEntries(
            Object.entries(value).map(([key, child]) => [
              key,
              toJsonSchema(child, path ? `${path}.${key}` : key),
            ]),
          ),
          additionalProperties: false,
        }
      : names
      ? { enum: names }
      : { type: typeof value };
    return description ? { description, ...schema } : schema;
  };
  return toJsonSchema(scenarioSchema, "");
}

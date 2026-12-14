import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  Button,
  Box,
  CircularProgress,
  Collapse,
  CssBaseline,
  Drawer,
  Fab,
  IconButton,
  Link,
  Snackbar,
  Stack,
  SvgIcon,
  ThemeProvider,
  Typography,
} from "@mui/material";
import {
  allAttributes,
  AttackPowerType,
  type Attributes,
  type BuildResult,
  type Stats,
  type Weapon,
  type AttackChoice,
} from "../engine/types.ts";
import {
  getAttributes,
  getChosenAshes,
  getChosenAttacks,
  getOffhandWeaponData,
  getPickedWeapons,
  getPlan,
  getScadutreeBlessing,
  getUpgradeLevels,
  getValidSelectedWeapons,
} from "./pageState.ts";
import type { BuildRequest } from "../engine/types.ts";
import theme from "./theme.ts";
import { CloseIcon, useBackClosable, useTouch } from "./Details.tsx";
import useAppState, { defaultAppState, statusSortBy } from "./useAppState.ts";
import BuffSettings from "./BuffSettings.tsx";
import ReportIssueDialog from "./ReportIssueDialog.tsx";
import useBuildResults, { useDpsCurves } from "./useBuildResults.ts";
import useStableArray from "./useStableArray.ts";
import useStableMap from "./useStableMap.ts";
import useStableObject from "./useStableObject.ts";
import CharacterSettings from "./CharacterSettings.tsx";
import SaveImport from "./SaveImport.tsx";
import InfoButton from "./InfoButton.tsx";
import { toScenario } from "./scenario.ts";
import { getScenarioLink, useScenarioLink } from "./scenarioLink.ts";
import { useWebMcp } from "./webMcp.ts";
import BuildSettings from "./BuildSettings.tsx";
import TimingSettings from "./TimingSettings.tsx";
import LimitSettings from "./LimitSettings.tsx";
import DefenseSettings from "./DefenseSettings.tsx";
import WeaponPicker from "./WeaponPicker.tsx";
import { attackKey, splitRowName, type RowParts } from "./rowColumns.ts";
import Assumptions from "./Assumptions.tsx";
import { getAssumptions, getChoiceColumns, type RowAssumption } from "./assumptions.ts";
import { openSection, type SectionId } from "./Section.tsx";
import ResultsTable, { type PinnedRow } from "./ResultsView.tsx";
import GroupByControl from "./GroupByControl.tsx";
import type { GroupBy } from "./rowGroups.ts";
import CompareView from "./CompareView.tsx";
import ResultsViewControl from "./ResultsViewControl.tsx";
import { attackLabels, getCompareDims } from "./compareGrid.ts";
import RunProgressBar from "./RunProgressBar.tsx";
import {
  describePinSettings,
  getKeyOfPin,
  getPinChartKey,
  getPinSettings,
  parseRowKey,
  pinSettingKeys,
  restoreRequest,
  stableStringify,
  type Pin,
  type PinSettings,
} from "./pins.ts";
import {
  getFreezeBlocked,
  getFrozenKeys,
  getRestoredSettings,
  restoreChangesSettings,
  mergeChartKeys,
  toggleFreeze,
  unpin,
  unpinAll,
} from "./pinActions.ts";
import ValueChart from "./ValueChart.tsx";
import {
  formatNoRespecGap,
  getRequestKey,
  getResultKey,
  getStatusTypesBuiltUp,
  getTableResults,
  getTableSort,
  isSortHidden,
  sortResults,
} from "./results.ts";
import { defaultWeaponFilters } from "./weaponFilters.ts";
import {
  affinityOptions,
  compareWeaponTypes,
  damageTypeLabels,
  objectiveOptions,
  statusTypes,
  weaponTypeLabels,
} from "./uiUtils.ts";
import { countRender } from "./perfProbe.ts";
import { isMobile } from "./mobile.ts";
import { withAssumedStats } from "./assumedStats.ts";
import usePageData from "./usePageData.ts";
import {
  requestStateKeys,
  RustRequestBuilder,
  StableRequests,
  StableRequestsById,
  type RequestState,
} from "./rustRequests.ts";
import {
  ashAttack,
  attackTimingNotes,
  chainAttacks,
  labelSeparator,
  maxSpecialUpgradeLevel,
  mountedAttacks,
  oneOffAttacks,
  startingClasses,
} from "../engine/constants.ts";
import {
  findWeapon,
  getAttackChoices,
  getCharacterLevel,
  getOffhandBuffChoices,
  getPlannedStats,
  getUsableAshChoices,
  toSpecialUpgradeLevel,
  withGrip,
  withUpgradeLevel,
} from "../engine/engine.ts";
import type { AmmoItem, BuffItem, WeaponSummary } from "../engine/pageData.ts";

/** No requests (the same array each time) */
const noRequests: BuildRequest[] = [];
// Before the engine's game data has loaded: no weapons, buffs, ammunition or choices
const noWeapons: WeaponSummary[] = [];
const noBuffs: BuffItem[] = [];
const noAmmo: AmmoItem[] = [];
const noAttackChoices: AttackChoice[] = [];
const noAshChoices: { value: string; label: string }[] = [];

/** A row's final stats assumed for every other row (see App's assumed) */
interface AssumedStats {
  /** The row's: a table row's result key, or "pin:" and a pinned row's pin ID */
  key: string;
  stats: Stats;
}

export default function App() {
  countRender("App");
  const [appState, updateAppState] = useAppState();
  // The engine's lists of the game data, once it has loaded it (requests are built in Rust on the
  // page too: none before then)
  const { data: pageData, loading, error } = usePageData();
  const rustReady = !loading && !error;
  const link = useScenarioLink(updateAppState, pageData, error);
  const [linkCopied, setLinkCopied] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [featureRequestOpen, setFeatureRequestOpen] = useState(false);
  // On touch devices, the settings are in a drawer opened from a menu button, closed with the back
  // button too
  const touch = useTouch();
  const settingsDrawer = useBackClosable();
  const {
    startingClass,
    stats,
    buffs: selectedBuffKeys,
    stackTier,
    health,
    catalyst: catalystName,
    catalystUpgradeLevel,
    equipWeight,
    buffSetups,
    upgradeLevels: savedUpgradeLevels,
    grips,
    showScaling,
    showStatus: savedShowStatus,
    showStance: savedShowStance,
    showStamina: savedShowStamina,
    showDamagePerStamina: savedShowDamagePerStamina,
    showStancePerStamina: savedShowStancePerStamina,
    showStanceBreak: savedShowStanceBreak,
    showPotential,
    showNoRespec,
    showDps: savedShowDps,
    tooltipTimings,
    chainLimit,
    showRequirements,
    meetRequirements,
    onlyBuffable,
    weaponFilters,
    sortBy,
    groupBy: savedGroupBy,
    tableTab,
    resultsView: savedResultsView,
    compareAxes,
    reverse,
    chartWeapons,
    pins,
    fastMode,
    chartRange,
    objective,
    limits,
    plannedStats,
    defenses,
    physicalNegation,
    enemyArea,
    enemyKey,
    enemyHp,
    enemyStance,
    enemyTypes,
    enemyInRealmOfShadow,
    ngPlus,
    radahnBeaten,
    scadutreeBlessing: savedScadutreeBlessing,
    scadutreeBlessingLevel,
    attacks: savedAttacks,
    chainWeight,
    sumChains,
    ashesOfWar: savedAshesOfWar,
    offhandWeapon: offhandWeaponName,
    offhandUpgradeLevel,
    offhandAffinityId,
    offhandBuff: offhandBuffKey,
    selectedWeapons,
    affinityIds,
    selectedAmmo,
    weaponTypes,
  } = appState;
  // Spell scaling has no attack, so no stance, stamina, status, or timing (the settings are kept)
  const spellScalingMode = objective === "spellScaling";
  const showStatus = savedShowStatus && !spellScalingMode;
  const showStance = savedShowStance && !spellScalingMode;
  const showStamina = savedShowStamina && !spellScalingMode;
  const showDamagePerStamina = savedShowDamagePerStamina && !spellScalingMode;
  const showStancePerStamina = savedShowStancePerStamina && !spellScalingMode;
  const showStanceBreak = savedShowStanceBreak && !spellScalingMode;
  const showDps = savedShowDps && !spellScalingMode;

  const weapons = pageData?.weapons ?? noWeapons;
  const ammo = pageData?.ammo ?? noAmmo;
  const scadutreeBlessing = getScadutreeBlessing({
    enemyKey,
    enemyInRealmOfShadow,
    scadutreeBlessing: savedScadutreeBlessing,
  });
  // Buffs give bonus stats (not counted towards level) and damage multipliers
  const allBuffs = pageData?.buffs ?? noBuffs;

  function copyLink() {
    const url = getScenarioLink(
      toScenario(appState, {
        buffs: pageData?.buffs ?? [],
        enemyAreas: pageData?.enemyAreas ?? [],
      }),
    );
    navigator.clipboard
      .writeText(url)
      .then(() => setLinkCopied(true))
      // e.g. without clipboard access: the link to copy by hand
      .catch(() => window.prompt("Copy this link:", url));
  }

  // Staves and seals for weapon buff spells that scale with them (one of each)
  const catalysts = useMemo(() => {
    const names = new Set(pageData?.catalysts);
    return weapons.filter((weapon) => names.has(weapon.name));
  }, [pageData, weapons]);

  // Weapon names in the game's order
  const weaponOrder = useMemo(
    () => new Map(pageData?.weaponOrder.map((weaponName, index) => [weaponName, index])),
    [pageData],
  );

  // Filtered before optimizing, so weapons filtered out aren't calculated at all. (Top N needs the
  // results, so it's applied after sorting.)
  const {
    baseGameOnly,
    damageTypes: filterDamageTypes,
    statusTypes: filterStatusTypes,
    maxWeight,
    maxRequirements,
    scalesWith,
    physicalTypes: filterPhysicalTypes,
  } = weaponFilters;
  // (without top N)
  const requestFilters = useMemo(
    () => ({
      ...defaultWeaponFilters,
      baseGameOnly,
      damageTypes: filterDamageTypes,
      statusTypes: filterStatusTypes,
      maxWeight,
      maxRequirements,
      scalesWith,
      physicalTypes: filterPhysicalTypes,
    }),
    [
      baseGameOnly,
      filterDamageTypes,
      filterStatusTypes,
      maxWeight,
      maxRequirements,
      scalesWith,
      filterPhysicalTypes,
    ],
  );
  // The settings the requests are built from (the same object while none of them change)
  const requestState = useStableObject({
    ...(Object.fromEntries(requestStateKeys.map((key) => [key, appState[key]])) as RequestState),
    // (without top N, which is applied after optimizing)
    weaponFilters: requestFilters,
  });

  const startAttributes = useMemo(() => getAttributes(stats), [stats]);
  const validSelectedWeapons = useMemo(
    () => getValidSelectedWeapons(weapons, selectedWeapons),
    [weapons, selectedWeapons],
  );
  const pickedWeapons = useMemo(
    () => getPickedWeapons(weapons, validSelectedWeapons, weaponTypes),
    [weapons, validSelectedWeapons, weaponTypes],
  );
  // (worked out again whenever a request setting changes, so kept while they're the same)
  const attackChoices = useStableArray(
    useMemo(
      () => (rustReady ? (getAttackChoices(requestState) as AttackChoice[]) : noAttackChoices),
      [rustReady, requestState],
    ),
  );
  // Spell scaling doesn't use an attack
  const attackActive = objective !== "spellScaling";
  const attacks = useMemo(
    () => getChosenAttacks(savedAttacks, attackChoices),
    [savedAttacks, attackChoices],
  );
  const upgradeLevels = useMemo(() => getUpgradeLevels(savedUpgradeLevels), [savedUpgradeLevels]);
  // (the page data's, so they're the same objects each time)
  const allAshChoices = useMemo(
    () => new Map(pageData?.ashChoices.map((choice) => [choice.value, choice])),
    [pageData],
  );
  const ashChoices = useStableArray(
    useMemo(
      () =>
        rustReady
          ? getUsableAshChoices(requestState).map(
              (choice) => allAshChoices.get(choice.value) ?? choice,
            )
          : noAshChoices,
      [rustReady, requestState, allAshChoices],
    ),
  );
  const ashesOfWar = useMemo(
    () => getChosenAshes(savedAshesOfWar, ashChoices),
    [savedAshesOfWar, ashChoices],
  );
  const ashLabels = useMemo(
    () => new Map(ashChoices.map(({ value, label }) => [value, label])),
    [ashChoices],
  );
  // Each row's name says which attack or skill it is
  const showRowLabels = attackActive && attacks.length + ashesOfWar.length > 0;

  const startLevel = getCharacterLevel(stats);
  const plan = useMemo(
    () => getPlan({ stats, plannedStats, startingClass }),
    [stats, plannedStats, startingClass],
  );
  const planLevel = getCharacterLevel(plan);

  // A powerstance attack's off hand weapon, if one is picked: any weapon (by base name) with
  // powerstance attacks that isn't paired, in one affinity, with an optional weapon buff
  // Like the weapon picker: grouped by weapon type, in the game's order
  const offhandWeaponTypes = useMemo(() => {
    const types = new Map(weapons.map((weapon) => [weapon.weaponName, weapon.weaponType]));
    const order = (weaponName: string) => weaponOrder.get(weaponName) ?? Infinity;
    return new Map(
      [...(pageData?.powerstanceWeapons ?? [])]
        .sort(
          (a, b) =>
            compareWeaponTypes(types.get(a)!, types.get(b)!) ||
            order(a) - order(b) ||
            a.localeCompare(b),
        )
        .map((weaponName) => [weaponName, weaponTypeLabels.get(types.get(weaponName)!) ?? ""]),
    );
  }, [pageData, weapons, weaponOrder]);
  const offhandWeaponChoices = useMemo(() => [...offhandWeaponTypes.keys()], [offhandWeaponTypes]);
  // What importing from a save file needs, once it's all loaded
  const saveImportData = useMemo(() => {
    if (!pageData) return undefined;
    return {
      weapons: pageData.weapons,
      buffs: pageData.buffs,
      weaponSkills: pageData.weaponSkills,
      ashChoices: pageData.ashChoices.map(({ value }) => value),
      offhandChoices: new Set(pageData.powerstanceWeapons),
      catalystNames: new Set(catalysts.map((weapon) => weapon.weaponName)),
      ammo: pageData.ammo,
    };
  }, [pageData, catalysts]);
  const offhandVersions = useMemo(
    () => weapons.filter((weapon) => weapon.weaponName === offhandWeaponName),
    [weapons, offhandWeaponName],
  );
  const offhandWeaponData = useMemo(
    () => getOffhandWeaponData(offhandVersions, offhandWeaponName, offhandAffinityId),
    [offhandVersions, offhandWeaponName, offhandAffinityId],
  );
  const offhandAffinityChoices = useMemo(
    () => offhandVersions.map((weapon) => weapon.affinityId),
    [offhandVersions],
  );
  // (the page data's buffs, so the same objects each time)
  const buffsByKey = useMemo(() => new Map(allBuffs.map((buff) => [buff.key, buff])), [allBuffs]);
  const offhandBuffChoices = useStableArray(
    useMemo(
      () =>
        rustReady
          ? getOffhandBuffChoices(requestState).flatMap((key) => buffsByKey.get(key) ?? [])
          : noBuffs,
      [rustReady, requestState, buffsByKey],
    ),
  );

  // The requests: built in Rust from those settings, by one builder per settings, freed once
  // replaced
  const rustBuilder = useMemo(
    () => (rustReady ? new RustRequestBuilder(requestState) : undefined),
    [requestState, rustReady],
  );
  // (in development, StrictMode and Fast Refresh run this cleanup and keep the memo: a builder used
  // after free() builds its WASM builder again, freed here again later)
  useEffect(() => () => rustBuilder?.free(), [rustBuilder]);
  // (the previous request objects, and array, while their values are the same)
  const [stableRequests] = useState(() => new StableRequests());
  const rustTableRequests = useMemo(() => {
    if (!rustBuilder) return undefined;
    const { requests, movesetsMissing } = rustBuilder.appRequests(stableRequests);
    return { requests, movesetsMissing };
  }, [rustBuilder, stableRequests]);
  const requests = rustTableRequests?.requests ?? noRequests;
  const movesetsMissing = rustTableRequests?.movesetsMissing ?? false;

  // Weapons that are no longer picked come off the chart, rather than coming back if they're picked
  // again (or taking up its slots). Only after the selection changes, since on page load the data
  // the weapons are picked from is still loading.
  const selection = [
    selectedWeapons,
    weaponTypes,
    affinityIds,
    selectedAmmo,
    onlyBuffable,
    baseGameOnly,
    filterDamageTypes,
    filterStatusTypes,
    maxWeight,
    maxRequirements,
    scalesWith,
    filterPhysicalTypes,
    savedUpgradeLevels,
    savedAttacks,
    savedAshesOfWar,
  ];
  const lastSelection = useRef(selection);
  useEffect(() => {
    if (selection.every((value, i) => value === lastSelection.current[i])) return;
    lastSelection.current = selection;
    const requested = new Set(requests.map(getRequestKey));
    const kept = chartWeapons.filter((name) => requested.has(name) || name.startsWith("pin:"));
    if (kept.length < chartWeapons.length) updateAppState({ chartWeapons: kept });
  });

  // With Top N, the worker only fully calculates the first weapons by the sort column, sorted as
  // below. A status column it can't know is hidden yet (no weapon builds that status up) sorts
  // every weapon the same, so they fall back to the total like the table.
  const { topN } = weaponFilters;
  const sortColumns = {
    sortBy,
    showStance,
    showStamina,
    showDamagePerStamina,
    showStancePerStamina,
    showPotential,
  };
  const workerSortHidden = isSortHidden(sortColumns, () => showStatus);
  const workerTopN = useMemo(
    () =>
      topN.enabled
        ? {
            count: Math.max(topN.value, 1),
            ...getTableSort({ sortBy, reverse }, workerSortHidden, showDps),
          }
        : undefined,
    [topN, workerSortHidden, sortBy, reverse, showDps],
  );
  // The table shows the stats its results were worked out from, so it doesn't render again with
  // the old results whenever they change
  const tableContext = useMemo(() => ({ startAttributes, plan }), [startAttributes, plan]);
  const {
    results: optimizedResults,
    resultContext: resultTableContext = tableContext,
    current: optimizedResultsCurrent,
    pending: mainPending,
    poolRef,
    progress,
  } = useBuildResults(requests, workerTopN, undefined, tableContext);

  // Pinned rows, whether their weapons are picked or not: a live pin's values use the current
  // settings with its own weapon and attack, and a frozen pin's the request it was frozen with.
  // They're worked out by a worker of their own, so they don't wait for the table or count towards
  // top N.
  // A pin's weapons, from the engine's game data, each looked up once (a ranged weapon's name
  // includes its ammunition, e.g. "Longbow (Arrow)")
  const findPinWeapon = useMemo(() => {
    const found = new Map<string, Weapon | undefined>();
    return (name: string) => {
      if (!rustReady) return undefined;
      if (!found.has(name)) found.set(name, findWeapon(name));
      return found.get(name);
    };
  }, [rustReady]);
  const hasPinWeapon = useCallback(
    (name: string) => findPinWeapon(name) !== undefined,
    [findPinWeapon],
  );
  /** A pinned row's weapon's requests with its own choices */
  const getPinRequests = useMemo(
    () => (weaponName: string, pin: Pin) =>
      rustBuilder?.weaponRequests(weaponName, undefined, pin) ?? [],
    [rustBuilder],
  );
  // Which pin each request sent to the pins' worker is for, so results are matched to pins even
  // when they're for earlier requests
  const [pinRequestIds] = useState(() => new WeakMap<BuildRequest, string>());
  // (frozen pins' only when the pins or the weapon data change, so they aren't sent to the worker
  // again whenever the settings change)
  const frozenRequests = useMemo(
    () =>
      new Map(
        pins.flatMap((pin): [string, BuildRequest][] => {
          const request = pin.frozen && restoreRequest(pin.frozen.request, hasPinWeapon);
          return request ? [[pin.id, request]] : [];
        }),
      ),
    [pins, hasPinWeapon],
  );
  // (a live pin's request is kept while its values are the same, as each settings change builds it
  // again)
  const [stablePinRequests] = useState(() => new StableRequestsById());
  const pinRequests = useMemo(() => {
    const built = new Map(
      pins.flatMap((pin): [string, BuildRequest][] => {
        const request = pin.frozen
          ? frozenRequests.get(pin.id)
          : hasPinWeapon(pin.weaponName)
          ? getPinRequests(pin.weaponName, pin).find(
              (candidate) => candidate.skillVariant?.short === pin.skillVariant,
            )
          : undefined;
        if (!request) return [];
        pinRequestIds.set(request, pin.id);
        return [[pin.id, request]];
      }),
    );
    return stablePinRequests.update(built);
  }, [pins, frozenRequests, hasPinWeapon, getPinRequests, pinRequestIds, stablePinRequests]);
  const pinRequestList = useMemo(() => [...pinRequests.values()], [pinRequests]);
  // The settings the pinned rows are shown with: other settings, like the chart's range, don't
  // change them, and they're kept with the pins' results like the table's
  const pinSettingsRef = useRef<PinSettings>();
  const currentPinSettings = useMemo(() => {
    const settings = getPinSettings(appState);
    const previous = pinSettingsRef.current;
    if (previous && pinSettingKeys.every((key) => previous[key] === settings[key])) return previous;
    return (pinSettingsRef.current = settings);
  }, [appState]);
  const {
    results: pinResults,
    resultRequests: pinResultRequests,
    resultContext: pinResultSettings = currentPinSettings,
    pending: pinsPending,
    poolRef: pinPoolRef,
  } = useBuildResults(pinRequestList, undefined, 1, currentPinSettings);
  const pinResultsById = useMemo(
    () =>
      new Map(pinResultRequests.map((request, i) => [pinRequestIds.get(request), pinResults[i]])),
    [pinResultRequests, pinResults, pinRequestIds],
  );
  const pinResultRequestsById = useMemo(
    () => new Map(pinResultRequests.map((request) => [pinRequestIds.get(request), request])),
    [pinResultRequests, pinRequestIds],
  );
  // (the same array until a pin gains or loses its request, rather than whenever settings change)
  const pinIdsWithRequests = useStableArray(useMemo(() => [...pinRequests.keys()], [pinRequests]));

  // A row's final stats can be assumed for every other row (but frozen pins): they're all worked out
  // with those stats instead, without the optimizer, by workers of their own, so the optimized
  // results stay as they are (for the chart, and for assuming another row's stats). Not saved.
  const [assumed, setAssumed] = useState<AssumedStats>();
  const [toggleAssumed] = useState(
    () => (key: string, stats: Stats) =>
      setAssumed((previous) => (previous?.key === key ? undefined : { key, stats })),
  );
  const assumedTableRequests = useMemo(
    () => (assumed ? requests.map((request) => withAssumedStats(request, assumed.stats)) : []),
    [assumed, requests],
  );
  const assumedPinRequests = useMemo(
    () =>
      assumed
        ? pins.flatMap((pin) => {
            const request = !pin.frozen && pinRequests.get(pin.id);
            if (!request) return [];
            const assumedRequest = withAssumedStats(request, assumed.stats);
            pinRequestIds.set(assumedRequest, pin.id);
            return [assumedRequest];
          })
        : [],
    [assumed, pins, pinRequests, pinRequestIds],
  );
  const assumedRequestList = useMemo(
    () => [...assumedTableRequests, ...assumedPinRequests],
    [assumedTableRequests, assumedPinRequests],
  );
  const {
    results: assumedResults,
    resultRequests: assumedResultRequests,
    resultContext: assumedResultStats,
    pending: assumedPending,
  } = useBuildResults(assumedRequestList, undefined, undefined, assumed);
  // (shown once they're worked out with the stats assumed now, until then the optimized ones)
  const assumedShown = assumed && assumedResultStats === assumed ? assumed : undefined;
  const assumedPinResults = useMemo(
    () =>
      new Map(
        assumedResultRequests.flatMap((request, i): [string, BuildResult][] => {
          const pinId = pinRequestIds.get(request);
          return pinId ? [[pinId, assumedResults[i]]] : [];
        }),
      ),
    [assumedResultRequests, assumedResults, pinRequestIds],
  );
  const assumedTableResults = useMemo(
    () => assumedResults.filter((_, i) => !pinRequestIds.has(assumedResultRequests[i])),
    [assumedResultRequests, assumedResults, pinRequestIds],
  );
  // The table's results
  const results = assumedShown ? assumedTableResults : optimizedResults;
  // With stats assumed, the optimized result of each table row, whose final stats its button
  // assumes
  const assumeSources = useMemo(
    () =>
      assumedShown
        ? new Map(optimizedResults.map((result) => [getResultKey(result), result]))
        : undefined,
    [assumedShown, optimizedResults],
  );

  const pending = mainPending || (pins.length > 0 && pinsPending) || (!!assumed && assumedPending);

  // A column for each status effect that any weapon in the table builds up
  const statusTypesShown = useStableArray(
    useMemo(() => {
      if (!showStatus) return [];
      const builtUp = getStatusTypesBuiltUp([...results, ...pinResults]);
      return [...statusTypes.keys()].filter((statusType) => builtUp.has(statusType));
    }, [showStatus, results, pinResults]),
  );

  // Sorting by a hidden column falls back to the highest total first
  const sortHidden = isSortHidden(sortColumns, (sortBy) =>
    statusTypesShown.some((statusType) => statusSortBy(statusType) === sortBy),
  );
  const { sortBy: effectiveSortBy, reverse: effectiveReverse } = getTableSort(
    { sortBy, reverse },
    sortHidden,
    showDps,
  );
  const sortForTable = useCallback(
    (unsorted: BuildResult[]) =>
      getTableResults(unsorted, getTableSort({ sortBy, reverse }, sortHidden, showDps), topN),
    [sortBy, reverse, sortHidden, showDps, topN],
  );
  const sortedResults = useMemo(() => sortForTable(results), [sortForTable, results]);
  // (the chart's, which are the optimized ones with stats assumed too)
  const sortedOptimizedResults = useMemo(
    () => (assumedShown ? sortForTable(optimizedResults) : sortedResults),
    [assumedShown, sortForTable, optimizedResults, sortedResults],
  );

  // Agents' tools (WebMCP), once the engine has loaded the game data (and so can build requests)
  useWebMcp(
    pageData && rustReady
      ? {
          appState,
          data: pageData,
          requests,
          results: sortedOptimizedResults,
          resultsCurrent: optimizedResultsCurrent,
          plan,
          perSecond: showDps,
        }
      : undefined,
    updateAppState,
  );

  // Each pinned row with what it's shown with: its own attack's, and a frozen one's settings.
  // They're sorted like the table, after any that aren't worked out yet.
  const unstablePinnedRows = useMemo(() => {
    const defaultPinSettings = getPinSettings(defaultAppState);
    const frozenKeys = getFrozenKeys(pins);
    const rows = pins.map((pin): PinnedRow => {
      const settings = pin.frozen?.settings ?? pinResultSettings;
      const oneOffAttack = oneOffAttacks.has(pin.attack);
      const result =
        pinResultsById.get(pin.id) ??
        // (only what the table shows for a row that isn't applicable)
        ({
          weaponName: pin.weaponName,
          url: null,
          applicable: false,
          unavailableReason: pinIdsWithRequests.includes(pin.id)
            ? "Calculating…"
            : pin.frozen
            ? "Not available: a weapon it was frozen with wasn't found"
            : "Not available: the weapon or its attack wasn't found",
        } as BuildResult);
      return {
        pin,
        result,
        // (kept together with the weapon's last word, so it doesn't wrap onto a line alone)
        name: (() => {
          const name = withUpgradeLevel(
            findPinWeapon(pin.weaponName),
            pin.weaponName,
            pin.upgradeLevel,
          );
          return pin.label ? name + labelSeparator + pin.label : name;
        })(),
        chartKey: getPinChartKey(pin),
        ...(!pin.frozen && {
          freezeBlocked: getFreezeBlocked(pinResultRequestsById.get(pin.id), frozenKeys),
        }),
        skill: pin.attack === ashAttack,
        oneOffAttack,
        hitsNote: attackTimingNotes[pin.attack],
        tooltipTimings: oneOffAttack ? { ...tooltipTimings, nextChain: false } : tooltipTimings,
        startAttributes: Object.fromEntries(
          allAttributes.map((attribute) => [attribute, settings.stats[attribute]]),
        ) as Attributes,
        planStats: getPlannedStats(
          settings.stats,
          settings.plannedStats,
          startingClasses[settings.startingClass],
        ),
        settingLines:
          pin.frozen &&
          describePinSettings(
            pin.frozen.settings,
            pinResultSettings,
            defaultPinSettings,
            pin.attack,
            !!pin.frozen.request.attack?.chain,
            pageData?.buffs ?? noBuffs,
          ),
        ...(pin.frozen && {
          restorable: restoreChangesSettings(pin, {
            ...currentPinSettings,
            upgradeLevels,
            grips,
          }),
        }),
      };
    });
    // With stats assumed, a live pin shows its result with them, and its button assumes its
    // optimized final stats
    const shownRows = assumedShown
      ? rows.map((row): PinnedRow => {
          const assumedResult = !row.pin.frozen && assumedPinResults.get(row.pin.id);
          return assumedResult
            ? {
                ...row,
                result: assumedResult,
                planStats: assumedShown.stats,
                assumeResult: row.result,
                assumePlanStats: row.planStats,
              }
            : row;
        })
      : rows;
    const worked = shownRows.filter((row) => row.result.curve);
    const byResult = new Map(worked.map((row) => [row.result, row]));
    return [
      ...sortResults(
        worked.map((row) => row.result),
        effectiveSortBy,
        effectiveReverse,
        !sortHidden && showDps,
        (weaponName) => findPinWeapon(weaponName)?.weaponName,
      ).map((result) => byResult.get(result)!),
      ...shownRows.filter((row) => !row.result.curve),
    ];
  }, [
    assumedShown,
    assumedPinResults,
    pins,
    pinResultsById,
    pinResultRequestsById,
    pinIdsWithRequests,
    pinResultSettings,
    currentPinSettings,
    upgradeLevels,
    grips,
    pageData,
    tooltipTimings,
    findPinWeapon,
    effectiveSortBy,
    effectiveReverse,
    sortHidden,
    showDps,
  ]);
  // (the same empty array while there are no pins)
  const pinnedRows = useStableArray(unstablePinnedRows);
  // The table's rows that are pinned too: a live pin's are the same row. (A frozen pin isn't, so the
  // row can be pinned again to compare it with the current settings.)
  const rowPins = useMemo(() => {
    const pinsByKey = new Map(
      pins.filter((pin) => !pin.frozen).map((pin) => [getKeyOfPin(pin), pin]),
    );
    return new Map(
      sortedResults.flatMap((result): [BuildResult, Pin][] => {
        const pin = result.row && pinsByKey.get(result.row.id);
        return pin ? [[result, pin]] : [];
      }),
    );
  }, [pins, sortedResults]);

  // A row pinned live is charted by its pin's key (when it's pinned, a pin is unfrozen, or from
  // before they were merged)
  useEffect(() => {
    const merged = mergeChartKeys(chartWeapons, pins);
    if (merged.length !== chartWeapons.length || merged.some((key, i) => key !== chartWeapons[i])) {
      updateAppState({ chartWeapons: merged });
    }
  }, [chartWeapons, pins, updateAppState]);
  // The keys of the table's rows that are pinned live, by their pins' chart keys
  const rowKeysByPinChartKey = useMemo(
    () =>
      new Map(
        [...rowPins].map(([result, pin]) => [getPinChartKey(pin), getResultKey(result)] as const),
      ),
    [rowPins],
  );

  // Pinning, freezing, and restoring a frozen pin's settings, with the latest state (so the table
  // gets the same functions every time)
  const latest = useRef({
    pins,
    chartWeapons,
    pinRequests,
    appState,
    ashLabels,
    rowKeysByPinChartKey,
  });
  latest.current = { pins, chartWeapons, pinRequests, appState, ashLabels, rowKeysByPinChartKey };
  const [pinActions] = useState(() => ({
    pin: (result: BuildResult) => {
      const { pins, ashLabels, appState } = latest.current;
      if (!result.row) return;
      const choice = parseRowKey(result.row.id);
      const { attack, ashOfWar } = choice;
      const attackLabel =
        appState.objective === "spellScaling"
          ? ""
          : attack === ashAttack
          ? result.skillVariant?.label ?? result.fixedSkill ?? ashLabels.get(ashOfWar) ?? "Skill"
          : attack;
      // With its grip if the row has it (it has a row with the other grip)
      const label = result.row.name.includes(
        labelSeparator + withGrip(attackLabel, choice.twoHanding),
      )
        ? withGrip(attackLabel, choice.twoHanding)
        : attackLabel;
      const pin: Pin = {
        id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`,
        weaponName: result.weaponName,
        ...choice,
        ...(result.skillVariant && { skillVariant: result.skillVariant.short }),
        label,
      };
      updateAppState({ pins: [...pins, pin] });
    },
    unpin: (id: string) => {
      const { pins, chartWeapons, rowKeysByPinChartKey } = latest.current;
      updateAppState(unpin({ pins, chartWeapons }, id, rowKeysByPinChartKey));
    },
    unpinAll: () => {
      const { chartWeapons, rowKeysByPinChartKey } = latest.current;
      updateAppState(unpinAll({ chartWeapons }, rowKeysByPinChartKey));
    },
    toggleFreeze: (id: string) => {
      const { pins, pinRequests, appState } = latest.current;
      updateAppState({
        pins: toggleFreeze(pins, id, pinRequests.get(id), getPinSettings(appState)),
      });
    },
    restore: (id: string) => {
      const { pins, appState } = latest.current;
      const pin = pins.find((other) => other.id === id);
      const settings = pin && getRestoredSettings(pin, appState);
      if (settings) updateAppState(settings);
    },
  }));

  // The chart shows the weapons checked in the table, each version of a fixed skill (e.g. Moonveil's
  // R1 and R2) as its own line, and pinned rows checked, named with their attacks
  const livePinKeys = useMemo(
    () => new Set(pins.filter((pin) => !pin.frozen).map(getKeyOfPin)),
    [pins],
  );
  const chartedResults = useMemo(
    () =>
      sortedOptimizedResults.filter(
        (result) =>
          result.applicable &&
          !(result.row && livePinKeys.has(result.row.id)) &&
          chartWeapons.includes(getResultKey(result)),
      ),
    [sortedOptimizedResults, chartWeapons, livePinKeys],
  );
  const chartedPins = useMemo(
    () =>
      fastMode
        ? []
        : pinnedRows
            .map((row) => (row.assumeResult ? { ...row, result: row.assumeResult } : row))
            .filter((row) => row.result.applicable && chartWeapons.includes(row.chartKey)),
    [fastMode, pinnedRows, chartWeapons],
  );
  // With DPS shown it plots damage per second like the table, worked out only for the weapons
  // charted, and leaves out weapons whose attack's timing isn't known
  const dpsRequests = useMemo(
    () =>
      showDps && !fastMode
        ? requests.filter((request) =>
            chartedResults.some((result) => getResultKey(result) === getRequestKey(request)),
          )
        : [],
    [showDps, fastMode, requests, chartedResults],
  );
  const dpsCurves = useDpsCurves(poolRef, dpsRequests);
  const pinDpsRequests = useMemo(
    () =>
      showDps
        ? chartedPins.flatMap(({ pin }) => {
            const request = pinRequests.get(pin.id);
            return request ? [request] : [];
          })
        : [],
    [showDps, chartedPins, pinRequests],
  );
  const pinDpsCurves = useDpsCurves(pinPoolRef, pinDpsRequests);
  // (memoized: the chart renders again whenever this changes)
  const chartResults = useMemo(() => {
    const lines = chartedResults.map((result) => ({
      ...result,
      weaponName:
        (result.row?.name ?? result.weaponName) +
        // (named with its skill already when rows are named with their attacks)
        (result.skillVariant && !showRowLabels ? ` (${result.skillVariant.short})` : ""),
      // (until they're worked out, the last ones for the weapon)
      ...(showDps && {
        curve: {
          ...result.curve,
          // (the path is of damage, not DPS)
          path: undefined,
          values:
            dpsCurves.curves[
              dpsCurves.requests.findIndex(
                (request) => getRequestKey(request) === getResultKey(result),
              )
            ] ?? new Float64Array(0),
        },
      }),
    }));
    // A frozen pin's line says so (numbered if the same row is frozen more than once), since the row
    // can be pinned live too
    const frozenCounts = new Map<string, number>();
    for (const { pin, result, name } of chartedPins) {
      const frozenCount = pin.frozen ? (frozenCounts.get(name) ?? 0) + 1 : 0;
      if (pin.frozen) frozenCounts.set(name, frozenCount);
      lines.push({
        ...result,
        weaponName: pin.frozen
          ? `${name} (frozen${frozenCount > 1 ? ` ${frozenCount}` : ""})`
          : name,
        ...(showDps && {
          curve: {
            ...result.curve,
            path: undefined,
            values:
              pinDpsCurves.curves[
                pinDpsCurves.requests.findIndex((request) => pinRequestIds.get(request) === pin.id)
              ] ?? new Float64Array(0),
          },
        }),
      });
    }
    return lines;
  }, [chartedResults, chartedPins, showDps, showRowLabels, dpsCurves, pinDpsCurves, pinRequestIds]);

  const showChart = chartResults.length > 0 && !fastMode;
  // The chart's last results, so it keeps its curves while it collapses away
  const shownChartResults = useRef(chartResults);
  if (showChart) shownChartResults.current = chartResults;

  // Attacks other than the base one have hits to show. They don't apply to spell scaling.
  const attackMode = attackActive;
  // Also show hits for the base attack when a weapon fires several, e.g. the Spread Crossbow
  const showHits =
    attackMode ||
    (objective !== "spellScaling" &&
      sortedResults.some((result) => (result.attackHitCount ?? 0) > 1));
  const objectiveLabel = objectiveOptions.find(([value]) => value === objective)![1];
  // One-off attacks (running, guard counters, critical hits) don't say when they could
  // start again
  const oneOffTimings = useMemo(() => ({ ...tooltipTimings, nextChain: false }), [tooltipTimings]);
  // What each row's attack is shown with
  const rowAttacks = useMemo(
    () =>
      new Map(
        sortedResults.map((result) => {
          const attack = result.row ? parseRowKey(result.row.id).attack : "R1";
          const oneOffAttack = oneOffAttacks.has(attack);
          return [
            result,
            {
              skill: attack === ashAttack,
              oneOffAttack,
              hitsNote: attackTimingNotes[attack],
              tooltipTimings: oneOffAttack ? oneOffTimings : tooltipTimings,
            },
          ];
        }),
      ),
    [sortedResults, oneOffTimings, tooltipTimings],
  );
  // (the attack is in each row's name)
  const valueLabel = objectiveLabel;
  const pointLabel = objective === "spellScaling" ? "scaling" : "damage";
  // As the table's header labels it, without the attack, e.g. "DPS" or "Total damage"
  const chartValueLabel = showDps ? "DPS" : objectiveLabel;
  const movesetsMissingMessage = "No selected weapon has the chosen moveset(s).";
  const notApplicableLabel =
    objective === "spellScaling"
      ? "Not a catalyst"
      : objective === "totalAttack"
      ? "No damage"
      : `No ${damageTypeLabels.get(objective as AttackPowerType)} damage`;

  const saveImportSelection = useMemo(
    () => ({
      buffs: selectedBuffKeys,
      upgradeLevels: savedUpgradeLevels,
      affinityIds,
      ashesOfWar: savedAshesOfWar,
      selectedAmmo,
    }),
    [selectedBuffKeys, savedUpgradeLevels, affinityIds, savedAshesOfWar, selectedAmmo],
  );

  const settings = (
    <Stack spacing={2}>
      {/* No save file to open on a phone or tablet */}
      {isMobile ? (
        <CharacterSettings
          startingClass={startingClass}
          stats={stats}
          plannedStats={plannedStats}
          onChange={updateAppState}
        />
      ) : (
        <SaveImport data={saveImportData} selected={saveImportSelection} onChange={updateAppState}>
          {({ action, body }) => (
            <CharacterSettings
              startingClass={startingClass}
              stats={stats}
              plannedStats={plannedStats}
              onChange={updateAppState}
              saveAction={action}
              saveStatus={body}
            />
          )}
        </SaveImport>
      )}
      <BuildSettings
        upgradeLevels={upgradeLevels}
        grips={grips}
        showScaling={showScaling}
        showStatus={savedShowStatus}
        showStance={savedShowStance}
        showStamina={savedShowStamina}
        showDamagePerStamina={savedShowDamagePerStamina}
        showStancePerStamina={savedShowStancePerStamina}
        showStanceBreak={savedShowStanceBreak}
        showPotential={showPotential}
        showNoRespec={showNoRespec}
        showRequirements={showRequirements}
        onlyBuffable={onlyBuffable}
        weaponFilters={weaponFilters}
        weaponTypes={weaponTypes}
        attacks={attacks}
        chainWeight={chainWeight}
        sumChains={sumChains}
        hasChain={requests.some((request) => request.attack?.chain)}
        ashesOfWar={ashesOfWar}
        ashChoices={ashChoices}
        attackChoices={attackChoices}
        affinityIds={affinityIds}
        ammo={ammo}
        selectedAmmo={selectedAmmo}
        objective={objective}
        offhandWeapon={offhandWeaponName}
        offhandUpgradeLevel={offhandUpgradeLevel}
        offhandAffinityId={offhandAffinityId}
        offhandBuff={offhandBuffKey}
        offhandWeaponChoices={offhandWeaponChoices}
        offhandWeaponTypes={offhandWeaponTypes}
        offhandAffinityChoices={offhandAffinityChoices}
        offhandBuffChoices={offhandBuffChoices}
        scadutreeBlessing={scadutreeBlessing}
        scadutreeBlessingLevel={scadutreeBlessingLevel}
        scadutreeBlessingFromEnemy={enemyKey != null && enemyInRealmOfShadow != null}
        onChange={updateAppState}
      />
      <DefenseSettings
        defenses={defenses}
        physicalNegation={physicalNegation}
        enemyArea={enemyArea}
        enemyKey={enemyKey}
        enemyHp={enemyHp}
        enemyStance={enemyStance}
        enemyTypes={enemyTypes}
        ngPlus={ngPlus}
        radahnBeaten={radahnBeaten}
        onChange={updateAppState}
      />
      <BuffSettings
        buffs={allBuffs}
        selectedBuffs={selectedBuffKeys}
        stackTier={stackTier}
        catalysts={catalysts}
        catalyst={catalystName}
        catalystUpgradeLevel={catalystUpgradeLevel}
        equipWeight={equipWeight}
        health={health}
        buffSetups={buffSetups}
        leftHandWeapon={
          attacks.some((attackName) => attackName.startsWith("Powerstance")) && offhandWeaponData
            ? offhandWeaponData.name
            : null
        }
        pickedWeapons={pickedWeapons}
        onChange={updateAppState}
      />
      <LimitSettings
        limits={limits}
        fastMode={fastMode}
        meetRequirements={meetRequirements}
        pointLabel={pointLabel}
        currentLevel={startLevel}
        planLevel={planLevel}
        onChange={updateAppState}
      />
      <TimingSettings
        showDps={savedShowDps}
        spellScaling={spellScalingMode}
        tooltipTimings={tooltipTimings}
        chainLimit={chainLimit}
        mounted={attacks.some((attackName) => mountedAttacks.has(attackName))}
        onChange={updateAppState}
      />
    </Stack>
  );

  // The settings every row shares that the table doesn't show; its columns for the level and the
  // reason for stopping are hidden by the same check, so each is in the table or here. Each row
  // is described with its own settings: a frozen pin's, or the current ones.
  const liveRequestsByRowId = useMemo(
    () => new Map(requests.flatMap((request) => (request.row ? [[request.row.id, request]] : []))),
    [requests],
  );
  const rowPartsCache = useRef(new Map<string, RowParts>());
  const {
    assumptions,
    rowParts: unstableRowParts,
    choiceColumns: unstableChoiceColumns,
    attackKeys,
  } = useMemo(() => {
    const parts = new Map<BuildResult, RowParts>();
    // The live rows' attacks as the Attack column is decided by, for the compare grids
    const attackKeys = new Map<BuildResult, string>();
    // (the same object for the same parts, so rows that didn't change don't render again)
    const cachedParts = (rowPart: RowParts) => {
      const key = JSON.stringify(rowPart);
      const cached = rowPartsCache.current.get(key);
      if (cached) return cached;
      rowPartsCache.current.set(key, rowPart);
      return rowPart;
    };
    const weaponsByName = new Map<string, Weapon | undefined>();
    const shownLevel = (weaponName: string, regularLevel: number) => {
      if (!weaponsByName.has(weaponName)) weaponsByName.set(weaponName, findPinWeapon(weaponName));
      return weaponsByName.get(weaponName)?.maxUpgradeLevel === maxSpecialUpgradeLevel
        ? toSpecialUpgradeLevel(regularLevel)
        : regularLevel;
    };
    const describe = (
      result: BuildResult,
      name: string,
      request: BuildRequest | undefined,
      settings: PinSettings,
      choice: { attack: string; ashOfWar: string } | undefined,
    ): RowAssumption => {
      const { applicable, finalLevel, levels, reason } = result;
      if (!weaponsByName.has(result.weaponName)) {
        weaponsByName.set(result.weaponName, findPinWeapon(result.weaponName));
      }
      const weapon = weaponsByName.get(result.weaponName);
      const affinityId = weapon?.affinityId;
      const rowPart = splitRowName(
        name,
        affinityId != null ? affinityOptions.get(affinityId)?.text : undefined,
        labelSeparator,
        weapon?.weaponName,
      );
      parts.set(result, cachedParts(rowPart));
      if (!applicable || !request || !choice) {
        return { applicable: false, finalLevel, levels, reason };
      }
      const attackActive = settings.objective !== "spellScaling";
      const label =
        choice.attack === ashAttack
          ? result.skillVariant?.label ??
            result.fixedSkill ??
            ashLabels.get(choice.ashOfWar) ??
            "Skill"
          : choice.attack;
      const isChain = choice.attack !== ashAttack && chainAttacks.has(choice.attack);
      // (the path's values are damage, so not with DPS)
      const noRespecLoss =
        showNoRespec && !showDps && result.pathFinalValue != null
          ? formatNoRespecGap(result.pathFinalValue, result.finalValue) != null
          : undefined;
      return {
        noRespecLoss,
        applicable,
        finalLevel,
        levels,
        reason,
        affinity: rowPart.affinity,
        // (with the grip the row really has, not as its label says it)
        attackColumn: attackKey(rowPart.attack, request.twoHanding),
        planLevel: request.startLevel,
        startLevel: request.currentLevel ?? request.startLevel,
        attack: attackActive && label ? label + (isChain ? " chain" : "") : undefined,
        chain: attackActive
          ? isChain
            ? { sum: settings.sumChains, weight: settings.chainWeight }
            : null
          : undefined,
        twoHanding: attackActive ? request.twoHanding : undefined,
        upgradeLevel: shownLevel(result.weaponName, request.regularUpgradeLevel),
        buffs: settings.buffs.flatMap((key) => buffsByKey.get(key)?.name ?? []),
        enemy: {
          name: settings.enemyKey?.split("|")[0].replace(" [Boss]", ""),
          ngPlus: settings.ngPlus,
          customDefenses:
            stableStringify(settings.defenses) !== stableStringify(defaultAppState.defenses) ||
            stableStringify(settings.physicalNegation) !==
              stableStringify(defaultAppState.physicalNegation),
        },
      };
    };
    const rows = [
      ...pinnedRows.map(({ pin, result, name }) =>
        describe(
          result,
          name,
          pinRequests.get(pin.id),
          pin.frozen?.settings ?? pinResultSettings,
          pin,
        ),
      ),
      ...sortedResults.map((result) => {
        const row = describe(
          result,
          result.row?.name ?? result.weaponName,
          result.row ? liveRequestsByRowId.get(result.row.id) : undefined,
          currentPinSettings,
          result.row ? parseRowKey(result.row.id) : undefined,
        );
        if (row.applicable && row.attackColumn != null) attackKeys.set(result, row.attackColumn);
        return row;
      }),
    ];
    return {
      assumptions: getAssumptions(rows),
      rowParts: parts,
      choiceColumns: getChoiceColumns(rows),
      attackKeys,
    };
  }, [
    pinnedRows,
    sortedResults,
    pinRequests,
    pinResultSettings,
    currentPinSettings,
    liveRequestsByRowId,
    findPinWeapon,
    ashLabels,
    buffsByKey,
    showNoRespec,
    showDps,
  ]);
  // (worked out again whenever the requests change, e.g. a limit, which gives the same rows the
  // same parts: kept the same so the table doesn't render again until the results come)
  const rowParts = useStableMap(unstableRowParts);
  const choiceColumns = useStableObject(unstableChoiceColumns);
  // Rows can be grouped by a choice they differ in: the weapon, or a choice with its own column
  const groupByOptions = useMemo(() => {
    const weapons = new Set(
      sortedResults.flatMap((result) => {
        const parts = rowParts.get(result);
        return result.applicable && parts ? [parts.weapon] : [];
      }),
    );
    const options: GroupBy[] = [
      ...(weapons.size > 1 ? (["weapon"] as const) : []),
      ...(choiceColumns.affinity ? (["affinity"] as const) : []),
      ...(choiceColumns.attack ? (["attack"] as const) : []),
    ];
    return options.length > 0 ? (["none", ...options] as GroupBy[]) : [];
  }, [sortedResults, rowParts, choiceColumns]);
  // A saved grouping the rows don't differ in is none, until they differ in it again
  const groupBy = groupByOptions.includes(savedGroupBy) ? savedGroupBy : "none";
  // The compare grids lay out the choices the rows differ in, and need two; a saved compare view
  // shows the table while there aren't two, without forgetting it
  // (the live rows only, as pins aren't in the grids; the attack as the Attack column decides it)
  const compareItems = useMemo(() => {
    const live = sortedResults.filter(
      (result) => result.applicable && rowParts.has(result) && attackKeys.has(result),
    );
    const labels = attackLabels([...new Set(live.map((result) => attackKeys.get(result)!))]);
    // Attacks in the attack picker's order
    const attackRank = (result: BuildResult) => {
      const index = result.row ? attacks.indexOf(parseRowKey(result.row.id).attack) : -1;
      return index < 0 ? Infinity : index;
    };
    return live.map((result) => ({
      parts: { ...rowParts.get(result)!, attack: labels.get(attackKeys.get(result)!)! },
      value: showDps ? result.attackDps : result.finalValue,
      row: result,
      rank: { attack: attackRank(result) },
    }));
  }, [sortedResults, rowParts, attackKeys, showDps, attacks]);
  const compareDims = useMemo(() => {
    const dims = getCompareDims(compareItems);
    return dims.length >= 2 ? dims : [];
  }, [compareItems]);
  const compareShown = savedResultsView === "compare" && compareDims.length > 0;

  // On touch devices the panel is in the drawer: it's opened first, and the panel once the drawer
  // has slid in (it's kept mounted, so the panel is there to expand while it does)
  const showSettings = settingsDrawer.show;
  const sectionAfterDrawer = useRef<SectionId>();
  const openSettings = useCallback(
    (section: SectionId) => {
      if (touch) {
        sectionAfterDrawer.current = section;
        showSettings();
      } else {
        openSection(section);
      }
    },
    [touch, showSettings],
  );

  return (
    <ThemeProvider theme={theme}>
      <CssBaseline />
      {/* Room at the bottom for the settings button on touch devices */}
      <Box sx={{ maxWidth: 1600, mx: "auto", px: 2, pt: 3, pb: touch ? 10 : 3 }}>
        <Box display="flex" alignItems="baseline" flexWrap="wrap" columnGap={2} sx={{ mb: 0.5 }}>
          <Typography variant="h1" component="h1">
            Elden&nbsp;Ring Stat&nbsp;Optimizer
          </Typography>
          <Button
            size="small"
            title="Copy a link to these settings (not the columns, chart, or pins shown)"
            onClick={copyLink}
          >
            Copy link
          </Button>
        </Box>
        <Snackbar
          open={linkCopied}
          autoHideDuration={3000}
          onClose={() => setLinkCopied(false)}
          message="Link copied"
        />
        <Box display="flex" alignItems="center" sx={{ mb: 1.5 }}>
          <Typography variant="body2" color="text.secondary">
            Enter your current stats and the weapons you're considering to see where your next
            levels should go. Patch 1.17.2.
          </Typography>
          <InfoButton label="About the levels and attack names">
            <Typography variant="body2">
              The best allocation at each level is found separately, so levels don&apos;t
              necessarily build on each other: one more level can move points between stats rather
              than just adding one. A level can also have several allocations with the same best
              value, of which only one is shown.
            </Typography>
            <Typography variant="body2" sx={{ mt: 1 }}>
              For mouse &amp; keyboard players: R1 is light attack, R2 is heavy attack, L1 is left
              hand or powerstance attack, and L2 is weapon skill.
            </Typography>
          </InfoButton>
        </Box>
        {link.errors.length > 0 && (
          <Alert severity="warning" onClose={link.dismissErrors} sx={{ mb: 3 }}>
            Some of the link&apos;s settings couldn&apos;t be read, so they were left out or kept at
            their defaults:
            <ul style={{ margin: 0 }}>
              {link.errors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </Alert>
        )}

        <Box
          sx={{
            display: "grid",
            gridTemplateColumns: touch ? "1fr" : { xs: "1fr", lg: "400px 1fr" },
            gap: 2,
            alignItems: "start",
          }}
        >
          {!touch && (
            // Scrolls on its own beside the results when they're side by side
            <Box
              sx={{
                minWidth: 0,
                position: { lg: "sticky" },
                top: { lg: 0 },
                maxHeight: { lg: "100vh" },
                overflowY: { lg: "auto" },
                // Room for the panels' borders and the scrollbar
                p: { lg: "2px" },
                mx: { lg: "-2px" },
              }}
            >
              {settings}
            </Box>
          )}

          <Stack spacing={2} sx={{ minWidth: 0 }}>
            {error ? (
              <Alert severity="error">Couldn't load weapon data: {error.message}</Alert>
            ) : loading ? (
              <Box display="flex" justifyContent="center" p={4}>
                <CircularProgress />
              </Box>
            ) : (
              <>
                <WeaponPicker
                  weapons={weapons}
                  weaponOrder={weaponOrder}
                  selectedWeapons={validSelectedWeapons}
                  onSelectedWeaponsChanged={(newSelection) =>
                    updateAppState({ selectedWeapons: newSelection })
                  }
                />
                <Box>
                  <RunProgressBar progress={progress} pending={pending} />
                  {requests.length > 0 || pins.length > 0 ? (
                    <Stack spacing={2}>
                      <Collapse in={showChart} timeout={150} unmountOnExit>
                        <ValueChart
                          results={shownChartResults.current}
                          startLevel={planLevel}
                          valueLabel={chartValueLabel}
                          range={chartRange}
                          onChange={updateAppState}
                        />
                      </Collapse>
                      {movesetsMissing && (
                        <Typography color="text.secondary" px={2}>
                          {movesetsMissingMessage}
                        </Typography>
                      )}
                      {assumed && (
                        <Alert
                          severity="info"
                          action={
                            <Button
                              color="inherit"
                              size="small"
                              onClick={() => setAssumed(undefined)}
                            >
                              Stop
                            </Button>
                          }
                        >
                          Using assumed stats
                        </Alert>
                      )}
                      {(assumptions.length > 0 || groupByOptions.length > 0) && (
                        <Box
                          display="flex"
                          flexWrap="wrap"
                          alignItems="center"
                          justifyContent="space-between"
                          columnGap={2}
                          rowGap={1}
                        >
                          <Box flex="1 1 320px" minWidth={0}>
                            {assumptions.length > 0 && (
                              <Assumptions sentences={assumptions} onOpen={openSettings} />
                            )}
                          </Box>
                          {groupByOptions.length > 0 && (
                            <Box
                              display="flex"
                              flexWrap="wrap"
                              alignItems="center"
                              columnGap={2}
                              rowGap={1}
                              px={{ xs: 2, sm: 0 }}
                              pr={{ sm: 1 }}
                            >
                              {!compareShown && (
                                <GroupByControl
                                  value={groupBy}
                                  options={groupByOptions}
                                  onChange={updateAppState}
                                />
                              )}
                              {compareDims.length > 0 && (
                                <ResultsViewControl
                                  value={compareShown ? "compare" : "table"}
                                  onChange={updateAppState}
                                />
                              )}
                            </Box>
                          )}
                        </Box>
                      )}
                      {compareShown ? (
                        <CompareView
                          items={compareItems}
                          varying={compareDims}
                          savedAxes={compareAxes}
                          showDps={showDps}
                          valueLabel={valueLabel}
                          startAttributes={resultTableContext.startAttributes}
                          hasPins={pinnedRows.length > 0}
                          onChange={updateAppState}
                        />
                      ) : (
                        <ResultsTable
                          results={sortedResults}
                          pinnedRows={pinnedRows}
                          rowPins={rowPins}
                          pinActions={pinActions}
                          chartWeapons={chartWeapons}
                          chartDisabled={fastMode}
                          startAttributes={resultTableContext.startAttributes}
                          planStats={assumedShown?.stats ?? resultTableContext.plan}
                          assumedKey={assumed?.key}
                          assumeSources={assumeSources}
                          assumePlanStats={resultTableContext.plan}
                          valueLabel={valueLabel}
                          pointLabel={pointLabel}
                          notApplicableLabel={notApplicableLabel}
                          showScaling={showScaling}
                          statusTypes={statusTypesShown}
                          showHits={showHits}
                          showStance={showStance}
                          showStamina={showStamina}
                          showDamagePerStamina={showDamagePerStamina}
                          showStancePerStamina={showStancePerStamina}
                          stanceBreak={showStanceBreak ? enemyStance : undefined}
                          showPotential={showPotential}
                          // (the path's values are damage, not DPS)
                          showNoRespec={showNoRespec && !showDps && choiceColumns.noRespec}
                          showDps={showDps}
                          oneOffAttack={
                            attacks.length > 0 &&
                            !ashesOfWar.length &&
                            attacks.every((attackName) => oneOffAttacks.has(attackName))
                          }
                          rowAttacks={rowAttacks}
                          rowParts={rowParts}
                          choiceColumns={choiceColumns}
                          tableTab={tableTab}
                          showRequirements={showRequirements}
                          sortBy={sortBy}
                          reverse={reverse}
                          groupBy={groupBy}
                          onAssumeStats={toggleAssumed}
                          onChange={updateAppState}
                        />
                      )}
                    </Stack>
                  ) : (
                    <Typography color="text.secondary" p={2}>
                      {validSelectedWeapons.length === 0 && weaponTypes.length === 0
                        ? "Pick some weapons or weapon types to compare."
                        : upgradeLevels.length === 0
                        ? "Pick at least one weapon level."
                        : attackActive && attacks.length === 0 && ashesOfWar.length === 0
                        ? "Pick at least one attack or Ash of War."
                        : movesetsMissing
                        ? movesetsMissingMessage
                        : "Pick at least one affinity, or a weapon that can't be infused."}
                    </Typography>
                  )}
                </Box>
              </>
            )}
          </Stack>
        </Box>

        <Typography variant="body2" color="text.secondary" align="center" sx={{ mt: 4 }}>
          Found a bug or inaccuracy?{" "}
          <Link component="button" variant="body2" onClick={() => setReportOpen(true)}>
            Report it here
          </Link>
          . Have an idea?{" "}
          <Link component="button" variant="body2" onClick={() => setFeatureRequestOpen(true)}>
            Request a feature
          </Link>
          .
        </Typography>
        {touch && (
          <>
            <Fab
              color="primary"
              aria-label="Settings"
              onClick={settingsDrawer.show}
              sx={{ position: "fixed", right: 16, bottom: 16 }}
            >
              <SvgIcon>
                <path d="M3 18h18v-2H3v2zm0-5h18v-2H3v2zm0-7v2h18V6H3z" />
              </SvgIcon>
            </Fab>
            <Drawer
              anchor="left"
              open={settingsDrawer.open}
              onClose={settingsDrawer.hide}
              // Kept mounted, so the settings keep any state of their own while it's closed
              ModalProps={{ keepMounted: true }}
              SlideProps={{
                onEntered: () => {
                  if (sectionAfterDrawer.current) openSection(sectionAfterDrawer.current);
                  sectionAfterDrawer.current = undefined;
                },
              }}
              PaperProps={{ sx: { width: "min(400px, 90vw)", p: 2, pt: 1 } }}
            >
              <Box display="flex" alignItems="center" mb={1}>
                <Typography variant="h6" component="h2" sx={{ flex: 1 }}>
                  Settings
                </Typography>
                <IconButton aria-label="Close settings" onClick={settingsDrawer.hide}>
                  <CloseIcon />
                </IconButton>
              </Box>
              {settings}
            </Drawer>
          </>
        )}
        <ReportIssueDialog
          kind="bug"
          open={reportOpen}
          onClose={() => setReportOpen(false)}
          appState={appState}
        />
        <ReportIssueDialog
          kind="feature"
          open={featureRequestOpen}
          onClose={() => setFeatureRequestOpen(false)}
          appState={appState}
        />
        <Typography variant="body2" color="text.secondary" align="center" sx={{ mt: 1 }}>
          Weapon data and damage calculations are adapted from the{" "}
          <Link href="https://eldenring.tclark.io/" target="_blank" rel="noopener noreferrer">
            Elden Ring Weapon Calculator
          </Link>
          . Attack motion values come from the{" "}
          <Link
            href="https://docs.google.com/spreadsheets/d/1j4bpTbsnp5Xsgw9TP2xv6d8R4qk0ErpE9r_5LGIDraU"
            target="_blank"
            rel="noopener noreferrer"
          >
            ER - Motion Values and Attack Data
          </Link>{" "}
          spreadsheet, and skill damage follows the{" "}
          <Link
            href="https://docs.google.com/document/d/17og1zLnCfdL9TFvTnI4A9Nf9EwkBbutishHPTGBDAE8"
            target="_blank"
            rel="noopener noreferrer"
          >
            Weapon Art Damage Guide
          </Link>
          . Enemy data is extracted from the game files, with names cross-referenced against a{" "}
          <Link
            href="https://docs.google.com/spreadsheets/d/1BVwmKqB8pvuyJkSTGYOM2kAJxFMQ0jVsc6aKYz_Upes"
            target="_blank"
            rel="noopener noreferrer"
          >
            community datamining spreadsheet
          </Link>
          . ELDEN RING is a trademark of FromSoftware.
        </Typography>
        <Typography variant="body2" color="text.secondary" align="center" sx={{ mt: 1 }}>
          <Link
            href="https://github.com/illiterati1/elden-ring-stat-optimizer"
            target="_blank"
            rel="noopener noreferrer"
          >
            Source code on GitHub
          </Link>
          {" · "}
          <Link
            href="https://github.com/illiterati1/elden-ring-stat-optimizer/blob/main/known-issues.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            Known issues
          </Link>
        </Typography>
      </Box>
    </ThemeProvider>
  );
}

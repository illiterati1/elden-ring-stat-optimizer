import { memo, useMemo, useState } from "react";
import {
  Autocomplete,
  Box,
  Button,
  Checkbox,
  FormControlLabel,
  MenuItem,
  TextField,
  Typography,
} from "@mui/material";
import Section from "./Section.tsx";
import DismissableNote from "./DismissableNote.tsx";
import NumberTextField from "./NumberTextField.tsx";
import {
  minEquipWeight,
  type AppState,
  type BuffSetup,
  type UpdateAppState,
} from "./useAppState.ts";
import type { ArmorSlot, BuffKind, BuffType } from "../engine/types.ts";
import type { BuffItem, WeaponSummary } from "../engine/pageData.ts";
import { buffsConflict, getHpStops, getSpellScalingAttribute } from "../engine/engine.ts";
import {
  BuffOption,
  getTypedBuffs,
  groupBuffsByKind,
  groupByKind,
  typedKinds,
} from "./buffListing.tsx";
import { stackTiers } from "../engine/constants.ts";

interface Props {
  buffs: readonly BuffItem[];
  selectedBuffs: AppState["buffs"];
  stackTier: AppState["stackTier"];
  /** Staves and seals that weapon buff spells can be cast with, one of each */
  catalysts: readonly WeaponSummary[];
  catalyst: AppState["catalyst"];
  catalystUpgradeLevel: AppState["catalystUpgradeLevel"];
  equipWeight: AppState["equipWeight"];
  health: AppState["health"];
  buffSetups: AppState["buffSetups"];
  /** The weapon in the left hand when powerstancing, whose weight counts towards equip weight */
  leftHandWeapon: string | null;
  /** Names of the weapons picked by name or type, for buffs only some weapons get */
  pickedWeapons: ReadonlySet<string>;
  /** Alerts and notes the user closed */
  closedAlerts: AppState["closedAlerts"];
  onChange: UpdateAppState;
}

const maxTalismans = 4;
const maxTears = 2;

const armorSlots: [ArmorSlot, string][] = [
  ["head", "Head"],
  ["body", "Body"],
  ["arms", "Arms"],
  ["legs", "Legs"],
];

// Consumables, spells, skills, and spirit ashes, by stacking group: one body and aura buff (weapon
// buffs have their own picker)
const buffTypes: [BuffType, string][] = [
  ["body", "Body buff"],
  ["aura", "Aura buff"],
];

/**
 * Scrolls an open picker's list to its selected option (preferring a weapon buff to a weapon's own
 * skill's), since multiple selection pickers often open at the top
 */
function scrollToSelected(id: string) {
  requestAnimationFrame(() => {
    const listbox = document.getElementById(`${id}-listbox`);
    const option =
      listbox?.querySelector('[aria-selected="true"]:not([data-unique-skills])') ??
      listbox?.querySelector('[aria-selected="true"]');
    option?.scrollIntoView({ block: "nearest" });
  });
}

/** @returns true if the setups have the same settings (buffs in any order), whatever their names */
function sameSetup(a: Omit<BuffSetup, "name">, b: Omit<BuffSetup, "name">) {
  return (
    a.buffs.length === b.buffs.length &&
    a.buffs.every((key) => b.buffs.includes(key)) &&
    a.stackTier === b.stackTier &&
    a.catalyst === b.catalyst &&
    a.catalystUpgradeLevel === b.catalystUpgradeLevel &&
    a.equipWeight === b.equipWeight &&
    a.health === b.health
  );
}

/**
 * Saves the current buff settings by name, and loads or deletes saved ones. The setup matching the
 * current settings is shown as picked.
 */
function BuffSetupPicker({
  current,
  buffSetups,
  onChange,
}: {
  current: Omit<BuffSetup, "name">;
  buffSetups: AppState["buffSetups"];
  onChange: UpdateAppState;
}) {
  const matching = buffSetups.find((setup) => sameSetup(setup, current)) ?? null;
  const [name, setName] = useState(matching?.name ?? "");
  const trimmed = name.trim();
  const existing = buffSetups.find((setup) => setup.name === trimmed);
  return (
    <Box display="grid" gridTemplateColumns="1fr auto auto" gap={1} alignItems="center">
      <Autocomplete
        freeSolo
        size="small"
        options={buffSetups}
        value={matching}
        inputValue={name}
        // Changing a loaded setup's buffs keeps its name, to update it
        onInputChange={(_, value, reason) => {
          if (reason !== "reset" || value) setName(value);
        }}
        getOptionLabel={(option) => (typeof option === "string" ? option : option.name)}
        isOptionEqualToValue={(option, other) => option.name === other.name}
        onChange={(_, setup) => {
          if (setup && typeof setup !== "string") {
            const { name: _name, ...settings } = setup;
            onChange(settings);
          }
        }}
        renderInput={(params) => <TextField {...params} label="Saved buff setup" />}
      />
      <Button
        size="small"
        variant="outlined"
        disabled={!trimmed || (existing && sameSetup(existing, current))}
        onClick={() =>
          onChange({
            // A setup saved again under its name keeps its place
            buffSetups: existing
              ? buffSetups.map((setup) =>
                  setup === existing ? { ...current, name: trimmed } : setup,
                )
              : [...buffSetups, { ...current, name: trimmed }],
          })
        }
      >
        {existing ? "Update" : "Save"}
      </Button>
      <Button
        size="small"
        color="inherit"
        disabled={!existing}
        onClick={() => {
          onChange({ buffSetups: buffSetups.filter((setup) => setup !== existing) });
          setName("");
        }}
      >
        Delete
      </Button>
    </Box>
  );
}

/**
 * Pickers for talismans, armor, physick tears, consumables, spells, skills, spirit ashes, and
 * Godrick's Great Rune, which add stats and multiply damage, and enemy debuffs, which make the enemy
 * take more damage
 */
function BuffSettings({
  buffs,
  selectedBuffs,
  stackTier,
  catalysts,
  catalyst,
  catalystUpgradeLevel,
  equipWeight,
  health,
  buffSetups,
  leftHandWeapon,
  pickedWeapons,
  closedAlerts,
  onChange,
}: Props) {
  const byKind = useMemo(() => groupBuffsByKind(buffs), [buffs]);
  const selected = buffs.filter((buff) => selectedBuffs.includes(buff.key));
  const selectedOf = (kinds: BuffKind[]) => selected.filter((buff) => kinds.includes(buff.kind));
  // A buff that needs no armor (the Lamenter's Mask) can't be picked while any armor is, and the
  // other way around
  const wearingArmor = selected.some((buff) => buff.kind === "armor");
  const noArmor = selected.some((buff) => buff.exclusive?.includes("armor"));
  /** True if another selected buff can't be used with this one */
  const conflicts = (option: BuffItem) =>
    selected.some((buff) => buff !== option && buffsConflict(buff.key, option.key));

  /** Replaces the selected buffs of some kinds (and of an armor slot or stacking group, if given) */
  const setSelected = (
    kinds: BuffKind[],
    newBuffs: BuffItem[],
    { slot, type }: { slot?: ArmorSlot; type?: BuffType } = {},
  ) => {
    const result = [
      ...selected.filter(
        (buff) =>
          !kinds.includes(buff.kind) ||
          (slot && buff.slot !== slot) ||
          (type && buff.type !== type),
      ),
      ...newBuffs,
    ];
    onChange({ buffs: result.map((buff) => buff.key) });
  };

  // A buff replaces any with an effect of the same group, like in game (e.g. only one oil coating
  // on an enemy)
  const setGrouped = (kinds: BuffKind[], newBuffs: BuffItem[], type?: BuffType) => {
    const added = newBuffs.find((buff) => !selected.includes(buff));
    const groups = new Set(added?.effects.map((effect) => effect.group).filter(Boolean));
    setSelected(
      kinds,
      newBuffs.filter(
        (buff) => buff === added || !buff.effects.some((effect) => groups.has(effect.group)),
      ),
      { type },
    );
  };

  /** Consumables, spells, skills, and spirit ashes of a stacking group */
  const ofType = (type: BuffType) => getTypedBuffs(byKind, type);
  const typedKindList = typedKinds.map(([kind]) => kind);

  const multiPicker = (
    label: string,
    kinds: BuffKind[],
    max: number | null,
    onPick: (newBuffs: BuffItem[]) => void,
    type?: BuffType,
  ) => {
    const value = selectedOf(kinds).filter((buff) => !type || buff.type === type);
    const id = `buff-picker-${label.toLowerCase().replace(/\W+/g, "-")}`;
    return (
      <Autocomplete
        multiple
        id={id}
        onOpen={() => scrollToSelected(id)}
        size="small"
        // Buffs only some weapons get are offered when one of those weapons is picked
        options={(type ? ofType(type) : kinds.flatMap((kind) => byKind.get(kind) ?? [])).filter(
          (buff) =>
            !buff.weaponOnly ||
            value.includes(buff) ||
            Object.keys(buff.weapons!).some((name) => pickedWeapons.has(name)),
        )}
        groupBy={kinds.length > 1 ? groupByKind : undefined}
        value={value}
        getOptionLabel={(option) => option.name}
        isOptionEqualToValue={(option, other) => option.key === other.key}
        getOptionDisabled={(option) =>
          (max != null && value.length >= max && !value.includes(option)) ||
          conflicts(option) ||
          (wearingArmor && !!option.exclusive?.includes("armor"))
        }
        renderOption={BuffOption}
        onChange={(_, newBuffs) => onPick(newBuffs)}
        renderInput={(params) => (
          <TextField {...params} label={max != null ? `${label} (up to ${max})` : label} />
        )}
      />
    );
  };

  const godrick = byKind.get("rune")?.[0];
  const counter = byKind.get("counter")?.[0];
  // Whether the enemy is in water or rain (they stack)
  const wet = buffs.filter((buff) => buff.kind === "wet");
  const stacking = selected.filter((buff) => buff.hasStackTiers);
  // Buffs that depend on HP, and the HP percentages that change which of their effects apply
  const byHp = selected.filter((buff) => buff.effects.some((effect) => effect.hp));
  // (none picked before the engine has loaded the game data, which it needs)
  const hpStops = byHp.length ? getHpStops(byHp.map((buff) => buff.key)) : [];

  // Buffs that shrink with equip weight (the Blue Dancer Charm)
  const byEquipWeight = selected.filter((buff) =>
    buff.effects.some((effect) => effect.byEquipWeight),
  );
  // A weapon buff spell whose attack scales with the catalyst's Int (sorceries) or Faith
  // (incantations) spell scaling
  const weaponBuffKeys = selected.filter((buff) => buff.type === "weapon").map((buff) => buff.key);
  const spellScaling = weaponBuffKeys.length ? getSpellScalingAttribute(weaponBuffKeys) : undefined;
  const catalystOptions = catalysts.filter((weapon) =>
    spellScaling === "int" ? weapon.sorceryTool : weapon.incantationTool,
  );
  const selectedCatalyst = catalystOptions.find((weapon) => weapon.weaponName === catalyst) ?? null;

  return (
    <Section id="buffs" title="Buffs">
      <Box display="grid" gap={1.5}>
        <BuffSetupPicker
          current={{
            buffs: selectedBuffs,
            stackTier,
            catalyst,
            catalystUpgradeLevel,
            equipWeight,
            health,
          }}
          buffSetups={buffSetups}
          onChange={onChange}
        />
        {multiPicker("Physick tears", ["tear"], maxTears, (newBuffs) =>
          setSelected(["tear"], newBuffs),
        )}
        {multiPicker("Talismans", ["talisman"], maxTalismans, (newBuffs) =>
          setSelected(["talisman"], newBuffs),
        )}
        <Box display="grid" gridTemplateColumns="1fr 1fr" gap={1}>
          {armorSlots.map(([slot, label]) => (
            <Autocomplete
              key={slot}
              size="small"
              options={(byKind.get("armor") ?? []).filter((buff) => buff.slot === slot)}
              value={selected.find((buff) => buff.kind === "armor" && buff.slot === slot) ?? null}
              disabled={noArmor}
              getOptionLabel={(option) => option.name}
              isOptionEqualToValue={(option, other) => option.key === other.key}
              renderOption={BuffOption}
              onChange={(_, armor) => setSelected(["armor"], armor ? [armor] : [], { slot })}
              renderInput={(params) => <TextField {...params} label={label} />}
            />
          ))}
        </Box>
        <Autocomplete
          size="small"
          options={byKind.get("offhand") ?? []}
          value={selected.find((buff) => buff.kind === "offhand") ?? null}
          getOptionLabel={(option) => option.name}
          isOptionEqualToValue={(option, other) => option.key === other.key}
          getOptionDisabled={conflicts}
          renderOption={BuffOption}
          onChange={(_, weapon) => setSelected(["offhand"], weapon ? [weapon] : [])}
          renderInput={(params) => (
            <TextField
              {...params}
              label="Passive weapon effects"
              helperText="A weapon's passive effect. Will automatically be applied on selected weapons."
            />
          )}
        />
        {/* Weapons' passive effects that only apply under a condition (e.g. the Madding Hand's) */}
        {multiPicker("Active weapon effects", ["weaponEffect"], null, (newBuffs) =>
          setGrouped(["weaponEffect"], newBuffs),
        )}
        {byEquipWeight.length > 0 && (
          <NumberTextField
            label="Equip weight"
            size="small"
            value={equipWeight}
            min={minEquipWeight}
            step={0.1}
            onChange={(value) => onChange({ equipWeight: value })}
            helperText={`For ${byEquipWeight
              .map((buff) => buff.name)
              .join(", ")}: your total equip weight, without the main-hand weapon${
              leftHandWeapon ? ` or the ${leftHandWeapon} in the left hand` : ""
            } (added for each result).`}
          />
        )}
        {hpStops.length > 0 && (
          <NumberTextField
            label="HP %"
            size="small"
            spinButtons
            value={health}
            min={1}
            max={100}
            stops={hpStops}
            onChange={(value) => onChange({ health: value })}
            helperText={`For ${byHp.map((buff) => buff.name).join(", ")}`}
          />
        )}
        {/* One weapon buff, plus weapons' own skills', which are on weapons that can't be buffed */}
        {multiPicker(
          "Weapon buffs",
          typedKindList,
          null,
          (newBuffs) => {
            const added = newBuffs.find((buff) => !selected.includes(buff));
            setSelected(
              typedKindList,
              newBuffs.filter(
                (buff) => buff.weaponOnly || !added || added.weaponOnly || buff === added,
              ),
              { type: "weapon" },
            );
          },
          "weapon",
        )}
        {spellScaling && (
          <Box>
            <Box display="grid" gridTemplateColumns="1fr 80px" gap={1}>
              <Autocomplete
                size="small"
                options={catalystOptions}
                value={selectedCatalyst}
                getOptionLabel={(option) => option.weaponName}
                isOptionEqualToValue={(option, other) => option.weaponName === other.weaponName}
                // A new catalyst starts fully upgraded
                onChange={(_, weapon) =>
                  onChange({
                    catalyst: weapon?.weaponName ?? "",
                    ...(weapon && { catalystUpgradeLevel: weapon.maxUpgradeLevel }),
                  })
                }
                renderInput={(params) => (
                  <TextField
                    {...params}
                    label={spellScaling === "int" ? "Staff" : "Seal"}
                    error={!selectedCatalyst}
                  />
                )}
              />
              <TextField
                select
                size="small"
                label="Level"
                disabled={!selectedCatalyst}
                value={
                  selectedCatalyst
                    ? Math.min(catalystUpgradeLevel, selectedCatalyst.maxUpgradeLevel)
                    : ""
                }
                onChange={(evt) => onChange({ catalystUpgradeLevel: +evt.target.value })}
              >
                {Array.from(
                  { length: selectedCatalyst ? selectedCatalyst.maxUpgradeLevel + 1 : 0 },
                  (_, level) => (
                    <MenuItem key={level} value={level}>
                      +{level}
                    </MenuItem>
                  ),
                )}
              </TextField>
            </Box>
            <Typography
              variant="caption"
              color={selectedCatalyst ? "text.secondary" : "error"}
              display="block"
              mt={0.5}
              mx={1.75}
            >
              {selectedCatalyst
                ? `The buff scales with its ${
                    spellScaling === "int" ? "Intelligence" : "Faith"
                  } spell scaling. `
                : "Pick the catalyst the spell is cast with (the buff doesn't scale until then). "}
              No levels are spent meeting its and the spell&apos;s requirements: results that
              don&apos;t meet them are marked with an asterisk.
            </Typography>
          </Box>
        )}
        {buffTypes.map(([type, label]) => (
          <Autocomplete
            key={type}
            size="small"
            options={ofType(type)}
            groupBy={groupByKind}
            value={selected.find((buff) => buff.type === type) ?? null}
            getOptionLabel={(option) => option.name}
            isOptionEqualToValue={(option, other) => option.key === other.key}
            renderOption={BuffOption}
            onChange={(_, buff) => setSelected(typedKindList, buff ? [buff] : [], { type })}
            renderInput={(params) => <TextField {...params} label={label} />}
          />
        ))}
        {multiPicker(
          "Unique buffs",
          typedKindList,
          null,
          (newBuffs) => setGrouped(typedKindList, newBuffs, "unique"),
          "unique",
        )}
        {multiPicker("Enemy debuffs", ["debuff"], null, (newBuffs) =>
          setGrouped(["debuff"], newBuffs),
        )}
        {stacking.length > 0 && (
          <TextField
            select
            size="small"
            label="Successive attack tier"
            value={stackTier}
            onChange={(evt) =>
              onChange({ stackTier: Number(evt.target.value) as typeof stackTier })
            }
            helperText={`For ${stacking.map((buff) => buff.name).join(", ")}`}
          >
            {stackTiers.map((tier) => (
              <MenuItem key={tier} value={tier}>
                {tier === 0
                  ? "Inactive"
                  : // The buffs multiply each other's
                    `Tier ${tier}: ×${stacking
                      .reduce(
                        (product, buff) =>
                          product *
                          buff.effects.find((effect) => effect.tierRates)!.tierRates![tier - 1],
                        1,
                      )
                      .toFixed(3)
                      .replace(/\.?0+$/, "")}`}
              </MenuItem>
            ))}
          </TextField>
        )}
        <Box display="flex" flexWrap="wrap" columnGap={2}>
          {wet.map((buff) => (
            <FormControlLabel
              key={buff.name}
              label={buff.name}
              sx={{ mt: -0.5 }}
              control={
                <Checkbox
                  size="small"
                  checked={selected.includes(buff)}
                  onChange={(evt) =>
                    setSelected(
                      ["wet"],
                      evt.currentTarget.checked
                        ? [...selectedOf(["wet"]), buff]
                        : selectedOf(["wet"]).filter((other) => other !== buff),
                    )
                  }
                />
              }
            />
          ))}
        </Box>
        {counter && (
          <FormControlLabel
            label="Counterattack"
            sx={{ mt: -0.5 }}
            control={
              <Checkbox
                size="small"
                checked={selected.includes(counter)}
                onChange={(evt) =>
                  setSelected(["counter"], evt.currentTarget.checked ? [counter] : [])
                }
              />
            }
          />
        )}
        {godrick && (
          <FormControlLabel
            label="Godrick's Great Rune"
            sx={{ mt: -0.5 }}
            control={
              <Checkbox
                size="small"
                checked={selected.includes(godrick)}
                onChange={(evt) =>
                  setSelected(["rune"], evt.currentTarget.checked ? [godrick] : [])
                }
              />
            }
          />
        )}
      </Box>
      <DismissableNote
        id="buffsNote"
        closedAlerts={closedAlerts}
        onChange={onChange}
        sx={{ mt: 1 }}
      >
        Buffs that only apply to some attacks (e.g. the Axe Talisman&apos;s charged attacks) only
        apply to the chosen attack&apos;s hits of that kind. Weapon buffs only apply to buffable
        weapons, Ashes of War&apos;s to weapons that can take them, and unique skills&apos; only to
        their own weapons. Status buildup from buffs adds to the weapon&apos;s and scales the same
        way, e.g. poison, blood loss, and sleep with the weapon&apos;s Arcane scaling.
      </DismissableNote>
    </Section>
  );
}

export default memo(BuffSettings);

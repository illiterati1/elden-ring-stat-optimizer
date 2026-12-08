import { memo, useMemo } from "react";
import {
  Alert,
  Autocomplete,
  Box,
  Checkbox,
  FormControl,
  FormControlLabel,
  InputLabel,
  MenuItem,
  Select,
  TextField,
  Typography,
} from "@mui/material";
import type { AppState, UpdateAppState } from "./useAppState.ts";
import usePageData from "./usePageData.ts";
import type { EnemyAreaItem, EnemyItem } from "../engine/pageData.ts";
import { debug } from "./uiUtils.ts";
import { maxNgPlus } from "../engine/constants.ts";
import { getEnemySettings, getNgPlusLabel, getNgPlusStanceRate } from "../engine/engine.ts";

interface Props {
  enemyArea: AppState["enemyArea"];
  enemyKey: AppState["enemyKey"];
  ngPlus: AppState["ngPlus"];
  radahnBeaten: AppState["radahnBeaten"];
  onChange: UpdateAppState;
}

/** No areas, before the engine's game data has loaded */
const noAreas: EnemyAreaItem[] = [];

/**
 * Pickers for an area, an enemy in it, and the NG+ level, which fill in the enemy defense fields
 */
function EnemyPicker({ enemyArea, enemyKey, ngPlus, radahnBeaten, onChange }: Props) {
  const { data, error } = usePageData();
  const areas = data?.enemyAreas ?? noAreas;

  const area = areas.find(({ name }) => name === enemyArea) ?? null;
  const enemy = area?.enemies.find((enemy) => enemy.key === enemyKey) ?? null;

  // Entries' names tell them apart (scripts/enemy_curation.py identifies those sharing a name).
  // Enemies are grouped by category, so bosses' "[Boss]" tag is left out.
  // A name still shared (none in the areas reviewed so far) gets the HP as a last resort.
  const enemyLabels = useMemo(() => {
    const labels = new Map<EnemyItem, string>();
    for (const enemy of area?.enemies ?? []) {
      // (within its section: e.g. Witch-Hunter Jerren is both an enemy and a friendly character)
      const sameName = area!.enemies.filter(
        (other) => other.name === enemy.name && other.category === enemy.category,
      );
      const label = enemy.name.replace(" [Boss]", "");
      labels.set(enemy, sameName.length > 1 ? `${label} (${enemy.hp.toLocaleString()} HP)` : label);
    }
    return labels;
  }, [area]);

  // An area without an enemy gets the defenses most of its enemies have, without negation
  function selectArea(newArea: EnemyAreaItem | null, newNgPlus = ngPlus) {
    onChange(
      newArea
        ? getEnemySettings(newArea.name, undefined, newNgPlus, false)
        : { enemyArea: null, enemyKey: null, enemyInRealmOfShadow: null },
    );
  }

  function selectEnemy(
    newEnemy: EnemyItem | null,
    newNgPlus = ngPlus,
    newRadahnBeaten = radahnBeaten,
  ) {
    // Clearing the enemy goes back to the area's defaults
    if (!newEnemy || !area) {
      selectArea(area, newNgPlus);
      return;
    }
    onChange(getEnemySettings(area.name, newEnemy.key, newNgPlus, newRadahnBeaten));
  }

  if (error) {
    return <Alert severity="error">Couldn't load enemy data: {error.message}</Alert>;
  }

  return (
    <Box display="grid" gap={1} mb={2}>
      <Autocomplete
        size="small"
        options={areas}
        value={area}
        loading={areas.length === 0}
        groupBy={(option) => option.region}
        getOptionLabel={(option) => option.name}
        isOptionEqualToValue={(option, value) => option.name === value.name}
        onChange={(_, newArea) => selectArea(newArea)}
        renderInput={(params) => <TextField {...params} label="Area" />}
      />
      <Autocomplete
        size="small"
        options={area?.enemies ?? []}
        // Grouped by category (in that order in the data)
        groupBy={(enemy) => enemy.category}
        value={enemy}
        disabled={!area}
        getOptionLabel={(option) => enemyLabels.get(option) ?? option.name}
        isOptionEqualToValue={(option, value) => option.key === value.key}
        onChange={(_, newEnemy) => selectEnemy(newEnemy)}
        renderInput={(params) => <TextField {...params} label="Enemy" />}
      />
      <FormControl
        fullWidth
        size="small"
        disabled={!area}
        title={area ? undefined : "Pick an area or enemy for their HP and defenses in NG+"}
      >
        <InputLabel id="ngPlusLabel">NG+</InputLabel>
        <Select
          labelId="ngPlusLabel"
          label="NG+"
          value={ngPlus}
          onChange={(evt) => {
            const newNgPlus = +evt.target.value;
            onChange({ ngPlus: newNgPlus });
            // Refill the picked enemy's or area's stats
            if (enemy) selectEnemy(enemy, newNgPlus);
            else if (area) selectArea(area, newNgPlus);
          }}
        >
          {Array.from({ length: maxNgPlus + 1 }, (_, level) => (
            <MenuItem key={level} value={level}>
              {getNgPlusLabel(level)}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {enemy && ngPlus === 1 && !enemy.ngPlus && (
        <Typography variant="body2" color="text.secondary">
          Doesn&apos;t get stronger in NG+, only from NG+2
        </Typography>
      )}
      {ngPlus > 0 && (
        <FormControlLabel
          label="Beaten Promised Consort Radahn in an earlier journey"
          title="Raises many of the DLC's enemies' HP (not their defenses)"
          sx={{ mr: 0 }}
          control={
            <Checkbox
              size="small"
              checked={radahnBeaten}
              onChange={(evt) => {
                const newRadahnBeaten = evt.currentTarget.checked;
                onChange({ radahnBeaten: newRadahnBeaten });
                if (enemy) selectEnemy(enemy, ngPlus, newRadahnBeaten);
              }}
            />
          }
        />
      )}
      {enemy?.criticalEffectsText && (
        <Typography variant="body2" color="text.secondary">
          {enemy.criticalEffectsText}
        </Typography>
      )}
      {getNgPlusStanceRate(ngPlus) !== 1 && (
        <Typography variant="body2" color="text.secondary">
          Every enemy takes {getNgPlusStanceRate(ngPlus)}× stance damage in{" "}
          {getNgPlusLabel(ngPlus)}
        </Typography>
      )}
      {enemy && enemy.stance < 0 && (
        <Typography variant="body2" color="text.secondary">
          Has no stance to break (-1 in its params)
        </Typography>
      )}
      {enemy?.stanceDamageRate != null && (
        <Typography variant="body2" color="text.secondary">
          Takes {enemy.stanceDamageRate}× stance damage
        </Typography>
      )}
      {enemy?.stanceNote && (
        <Typography variant="body2" color="text.secondary">
          {enemy.stanceNote}
        </Typography>
      )}
      {enemy?.weakPartDamageRate != null && (
        <Typography variant="body2" color="text.secondary">
          Takes {enemy.weakPartDamageRate}× damage on its weak spot
        </Typography>
      )}
      {enemy?.hpBurnDamageRate != null && (
        <Typography variant="body2" color="text.secondary">
          Takes {Math.round((1 - enemy.hpBurnDamageRate) * 100)}% less damage from black flame and
          Destined Death
        </Typography>
      )}
      {enemy?.riposteNotes &&
        Object.entries(enemy.riposteNotes).map(([riposte, note]) => (
          <Typography key={riposte} variant="body2" color="text.secondary">
            {riposte}: {note}
          </Typography>
        ))}
      {debug && enemy && (
        <Typography variant="body2" color="text.secondary">
          NpcParam {enemy.npcParamIds.join(", ")}
        </Typography>
      )}
    </Box>
  );
}

export default memo(EnemyPicker);

import { Box, Typography } from "@mui/material";
import type { BuffKind, BuffType } from "../engine/types.ts";
import type { BuffItem } from "../engine/pageData.ts";

// Kinds of buff in the stacking group pickers, in order, with their sections' labels
export const typedKinds: [BuffKind, string][] = [
  ["skill", "Skills"],
  ["spell", "Spells"],
  ["consumable", "Items"],
  ["spirit", "Spirit ashes"],
];
export const kindLabels = new Map(typedKinds);

/**
 * Orders buffs by name, with drawstring greases after their normal ones and buffs only some weapons
 * get (their own skills') first
 */
export function compareBuffs(a: BuffItem, b: BuffItem) {
  const key = (buff: BuffItem) => [
    buff.weaponOnly ? 0 : 1,
    buff.name.replace(/^Drawstring /, ""),
    buff.name.startsWith("Drawstring ") ? 1 : 0,
  ];
  const [keyA, keyB] = [key(a), key(b)];
  for (let i = 0; i < keyA.length; i++) {
    if (keyA[i] !== keyB[i]) return keyA[i] < keyB[i] ? -1 : 1;
  }
  return 0;
}

/** @returns buffs by kind, each kind's in order (compareBuffs) */
export function groupBuffsByKind(buffs: readonly BuffItem[]) {
  const groups = new Map<BuffKind, BuffItem[]>();
  for (const buff of [...buffs].sort(compareBuffs)) {
    groups.set(buff.kind, [...(groups.get(buff.kind) ?? []), buff]);
  }
  return groups;
}

/**
 * @returns the consumables, spells, skills, and spirit ashes of a stacking group, as its picker
 * lists them: by kind (typedKinds), each kind's in order (compareBuffs), so weapons' own
 * skills' buffs come first
 */
export function getTypedBuffs(byKind: ReadonlyMap<BuffKind, BuffItem[]>, type: BuffType) {
  return typedKinds.flatMap(([kind]) =>
    (byKind.get(kind) ?? []).filter((buff) => buff.type === type),
  );
}

/** @returns the label of the section a buff is listed in, by its kind */
export function groupByKind(buff: BuffItem) {
  return kindLabels.get(buff.kind) ?? "";
}

/** A buff option's name, with what it does underneath */
export function BuffOption(props: React.HTMLAttributes<HTMLLIElement>, buff: BuffItem) {
  return (
    <li {...props} key={buff.key} {...(buff.weaponOnly && { "data-unique-skills": true })}>
      <Box>
        <Typography variant="body2">{buff.name}</Typography>
        <Typography variant="caption" color="text.secondary">
          {buff.description}
          {buff.note
            ? ` · ${buff.note}`
            : buff.weaponOnly
            ? ` · ${Object.keys(buff.weapons!).join(", ")}'s skill`
            : ""}
        </Typography>
      </Box>
    </li>
  );
}

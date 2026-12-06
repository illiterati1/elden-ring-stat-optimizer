import { useEffect, useState } from "react";
import type { Weapon } from "../calculator/weapon.ts";
import { decodeRegulationData } from "../regulationData.ts";

let weaponsTextPromise: Promise<string> | undefined;
let weaponsPromise: Promise<Weapon[]> | undefined;

/** The weapon data file's text (fetched once: the Rust engine reads it too) */
export function loadWeaponsText() {
  weaponsTextPromise ??= fetch("/regulation-vanilla-v1.17.js").then((res) => res.text());
  return weaponsTextPromise;
}

export function loadWeapons() {
  weaponsPromise ??= loadWeaponsText()
    .then((text) => JSON.parse(text))
    .then(decodeRegulationData);
  return weaponsPromise;
}

export default function useWeapons() {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<Error>();
  const [weapons, setWeapons] = useState<Weapon[]>([]);

  useEffect(() => {
    loadWeapons()
      .then((weapons) => {
        setWeapons(weapons);
        setLoading(false);
      })
      .catch(setError);
  }, []);

  return { weapons, loading, error };
}

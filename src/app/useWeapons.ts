import { useEffect, useState } from "react";
import type { Weapon } from "../calculator/weapon.ts";
import { decodeRegulationData } from "../regulationData.ts";

let weaponsPromise: Promise<Weapon[]> | undefined;

export function loadWeapons() {
  weaponsPromise ??= fetch("/regulation-vanilla-v1.17.js")
    .then((res) => res.json())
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

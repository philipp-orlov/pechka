import { useState } from 'react';

// Each theme is a glaze that Slavic stove tiles had. With no choice, the setting of the system picks white or cobalt.
export const glazes = [
  { id: 'white', name: 'White enamel' },
  { id: 'cobalt', name: 'Cobalt' },
  { id: 'green', name: 'Green glaze' },
  { id: 'ochre', name: 'Polychrome' },
] as const;

export type Glaze = (typeof glazes)[number]['id'];

const KEY = 'pechka.glaze';

const byDefault = (): Glaze => (matchMedia('(prefers-color-scheme: dark)').matches ? 'cobalt' : 'white');

function stored(): Glaze | undefined {
  try {
    return glazes.find(g => g.id === localStorage.getItem(KEY))?.id;
  } catch {
    return undefined; // storage is blocked: the choice lasts until the page closes
  }
}

const apply = (glaze: Glaze) => document.documentElement.setAttribute('data-glaze', glaze);

export function useGlaze(): [Glaze, (glaze: Glaze) => void] {
  const [glaze, setGlaze] = useState<Glaze>(() => {
    const first = stored() ?? byDefault();
    apply(first);
    return first;
  });
  return [
    glaze,
    next => {
      apply(next);
      setGlaze(next);
      try {
        localStorage.setItem(KEY, next);
      } catch {
        // see stored()
      }
    },
  ];
}

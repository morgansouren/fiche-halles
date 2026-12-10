import type { CSSProperties } from "react";

// Couleurs proposées pour un rectangle (délimiter une zone de scène,
// repérer un sous-patch...). Une palette fixe plutôt qu'un sélecteur
// libre : chaque teinte a été choisie pour rester lisible sur le canevas
// sombre ET sur la page blanche de l'export (tokens --rect-<couleur> de
// theme.css, redéfinis dans [data-theme="print"]) — et le même code
// couleur se retrouve d'un schéma à l'autre.
export const RECT_COLORS = [
  { id: "red", label: "Rouge" },
  { id: "orange", label: "Orange" },
  { id: "yellow", label: "Jaune" },
  { id: "green", label: "Vert" },
  { id: "cyan", label: "Cyan" },
  { id: "blue", label: "Bleu" },
  { id: "violet", label: "Violet" },
  { id: "pink", label: "Rose" },
] as const;

export type RectColor = (typeof RECT_COLORS)[number]["id"];

type RectStyle = CSSProperties & { "--rect-color"?: string };

// Seule la couleur varie d'un rectangle à l'autre : elle passe en variable
// inline, lue par RectNode.css (bordure, fond translucide, halo de survol)
// — tout le reste reste en CSS, où :hover peut encore agir.
export function rectColorStyle(color: RectColor | undefined): RectStyle | undefined {
  return color ? { "--rect-color": `var(--rect-${color})` } : undefined;
}

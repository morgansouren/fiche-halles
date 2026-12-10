import type { DeviceModel, Port } from "./equipment";

// Sous-patch (boîtier de scène passif) : un seul modèle au catalogue, mais
// un nombre d'entrées/sorties choisi à chaque pose — 6 entrées, 4/4, 8/2...
// sans avoir à créer chaque combinaison comme un appareil à part. Le
// catalogue ne garde qu'un gabarit sans port (id SUBPATCH_MODEL_ID) ; les
// ports réels sont fabriqués ici, à la pose puis à chaque rechargement
// (seule la taille est enregistrée, voir canvas/canvasPersistence.ts).

export const SUBPATCH_MODEL_ID = "subpatch";

// Plafond par côté : au-delà, ce n'est plus un sous-patch mais un vrai
// multipaire de scène — et une carte de 100 lignes ne servirait à rien.
export const SUBPATCH_MAX_CHANNELS = 48;

export interface SubpatchSize {
  inputs: number;
  outputs: number;
}

export function isSubpatchTemplate(model: DeviceModel): boolean {
  return model.id === SUBPATCH_MODEL_ID;
}

export function isValidSubpatchSize({ inputs, outputs }: SubpatchSize): boolean {
  const inRange = (n: number) => Number.isInteger(n) && n >= 0 && n <= SUBPATCH_MAX_CHANNELS;
  return inRange(inputs) && inRange(outputs) && inputs + outputs > 0;
}

function range(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i + 1);
}

// Chaque voie existe des deux côtés du boîtier, câblée voie par voie : la
// prise XLR sur scène, et la paire correspondante du multipaire qui
// arrive au stagebox (DL). D'où deux ports par voie, de sens opposés, aux
// noms choisis par l'utilisateur pour distinguer les deux côtés :
// - entrée n : "XLR In n" reçoit le micro (in), "Aout n" repart vers le
//   DL (out) ;
// - sortie n : "Ain n" reçoit le retour du DL (in), "XLR Out n" part vers
//   l'enceinte/le wedge (out).
// Les id ("in-n"/"in-n-dl", "out-n-dl"/"out-n") n'ont pas suivi le
// renommage : les câbles des schémas déjà enregistrés restent branchés.
//
// Colonnes : par côté physique du boîtier, pas par sens du signal (choix
// de l'utilisateur) — à gauche le côté scène (XLR In puis XLR Out : les
// micros et les retours qu'on y branche), à droite le côté DL (Aout puis
// Ain : ce qui part vers le DL et ce qui en revient). Même ordre des deux
// côtés : chaque ligne de la carte montre les deux bouts d'une même voie.
//
// alwaysVisible partout : la taille a été choisie à la pose, cacher des
// ports derrière un bouton "Ain 1-8" n'apporterait rien (et mêlerait en
// plus entrées de scène et retours, tous deux "in").
export function buildSubpatchModel(template: DeviceModel, { inputs, outputs }: SubpatchSize): DeviceModel {
  const port = (id: string, label: string, direction: Port["direction"], column: Port["column"]): Port => ({
    id,
    label,
    protocol: "Analog",
    direction,
    column,
    alwaysVisible: true,
  });
  const ports: Port[] = [
    ...range(inputs).map((n) => port(`in-${n}`, `XLR In ${n}`, "in", "left")),
    ...range(outputs).map((n) => port(`out-${n}`, `XLR Out ${n}`, "out", "left")),
    ...range(inputs).map((n) => port(`in-${n}-dl`, `Aout ${n}`, "out", "right")),
    ...range(outputs).map((n) => port(`out-${n}-dl`, `Ain ${n}`, "in", "right")),
  ];
  return { ...template, name: `${template.name} ${inputs}/${outputs}`, ports };
}

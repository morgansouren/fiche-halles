// Enregistrer un schéma dans un fichier sur le disque, et le rouvrir —
// pour le garder hors du navigateur, ou l'envoyer à quelqu'un qui
// l'ouvrira depuis la version en ligne (GitHub Pages). Rien ne passe par
// un serveur : le fichier est écrit et relu entièrement dans le
// navigateur. Pas de React ici, comme canvasPersistence.ts.
//
// Le contenu reprend l'instantané de la sauvegarde automatique (même
// format, mêmes règles de relecture), plus les appareils personnalisés
// qu'il utilise : ceux-là n'existent que dans le navigateur qui les a
// créés (domain/customDevices.ts). Sans eux, chez le destinataire, leurs
// cartes disparaîtraient au chargement, et leurs câbles avec.

import type { DeviceModel } from "../domain/equipment";
import { parseSavedCanvas, type SavedCanvas } from "./canvasPersistence";

const FILE_FORMAT = "fiche-halles-schema";
const FILE_VERSION = 1;

export interface SchemaFile {
  format: typeof FILE_FORMAT;
  version: typeof FILE_VERSION;
  savedAt: string;
  canvas: SavedCanvas;
  customDevices: DeviceModel[];
}

// Seuls les appareils personnalisés réellement posés sur le schéma
// partent dans le fichier, pas tout le catalogue personnel.
export function buildSchemaFile(
  canvas: SavedCanvas,
  catalog: readonly DeviceModel[],
  customDeviceIds: ReadonlySet<string>,
): SchemaFile {
  const usedIds = new Set(canvas.nodes.flatMap((node) => (node.type === "device" ? [node.modelId] : [])));
  return {
    format: FILE_FORMAT,
    version: FILE_VERSION,
    savedAt: new Date().toISOString(),
    canvas,
    customDevices: catalog.filter((model) => customDeviceIds.has(model.id) && usedIds.has(model.id)),
  };
}

// null si le fichier n'est pas un schéma lisible (autre JSON, fichier
// abîmé, format d'une version future) : l'appelant prévient
// l'utilisateur au lieu de charger n'importe quoi.
export function parseSchemaFile(text: string): SchemaFile | null {
  try {
    const parsed = JSON.parse(text);
    if (parsed?.format !== FILE_FORMAT || parsed.version !== FILE_VERSION) return null;
    const canvas = parseSavedCanvas(parsed.canvas);
    if (!canvas) return null;
    const customDevices = Array.isArray(parsed.customDevices) ? (parsed.customDevices as DeviceModel[]) : [];
    return { ...parsed, canvas, customDevices } as SchemaFile;
  } catch {
    return null;
  }
}

function defaultFileName(): string {
  const date = new Date().toISOString().slice(0, 10);
  return `schema-${date}.json`;
}

// Sélecteur de fichier natif de Chrome/Edge (File System Access API) :
// choisir le dossier et le nom au moment d'enregistrer. Absent des types
// DOM de TypeScript (pas encore standard), d'où cette déclaration minimale.
type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<{ createWritable: () => Promise<{ write: (data: Blob) => Promise<void>; close: () => Promise<void> }> }>;

// Renvoie false si l'utilisateur a annulé le choix du fichier.
export async function saveSchemaToDisk(file: SchemaFile): Promise<boolean> {
  const blob = new Blob([JSON.stringify(file, null, 2)], { type: "application/json" });
  const picker = (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker;
  if (picker) {
    try {
      const handle = await picker({
        suggestedName: defaultFileName(),
        types: [{ description: "Schéma fiche-halles", accept: { "application/json": [".json"] } }],
      });
      const writable = await handle.createWritable();
      await writable.write(blob);
      await writable.close();
      return true;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return false;
      throw error;
    }
  }
  // Firefox/Safari : simple téléchargement (dossier Téléchargements, ou la
  // question "où enregistrer ?" si le navigateur est réglé pour la poser).
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = defaultFileName();
  link.click();
  URL.revokeObjectURL(url);
  return true;
}

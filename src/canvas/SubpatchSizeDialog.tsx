import { useState, type FormEvent, type KeyboardEvent } from "react";
import { SUBPATCH_MAX_CHANNELS, isValidSubpatchSize, type SubpatchSize } from "../domain/subpatch";
import "./SubpatchSizeDialog.css";

interface Props {
  initialSize: SubpatchSize;
  onConfirm: (size: SubpatchSize) => void;
  onCancel: () => void;
}

// Demandée au moment où l'on lâche un sous-patch sur le canevas (voir
// onDrop, FlowCanvas.tsx) : la carte n'est créée qu'une fois la taille
// validée, avec exactement ce nombre de voies. Annuler = rien n'est posé.
export function SubpatchSizeDialog({ initialSize, onConfirm, onCancel }: Props) {
  // En texte (pas en nombre) pendant la saisie : un champ qu'on vide pour
  // retaper doit pouvoir rester vide un instant sans repasser à 0.
  const [inputs, setInputs] = useState(String(initialSize.inputs));
  const [outputs, setOutputs] = useState(String(initialSize.outputs));
  const size = { inputs: Number(inputs || 0), outputs: Number(outputs || 0) };
  const valid = isValidSubpatchSize(size);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    if (valid) onConfirm(size);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") onCancel();
  }

  return (
    <div className="subpatch-dialog-backdrop" onMouseDown={onCancel}>
      <form
        className="subpatch-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="subpatch-dialog-title"
        onSubmit={onSubmit}
        onKeyDown={onKeyDown}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <h2 id="subpatch-dialog-title" className="subpatch-dialog-title">
          Sous-patch
        </h2>
        <label className="subpatch-dialog-field">
          <span>Entrées</span>
          <input
            type="number"
            min={0}
            max={SUBPATCH_MAX_CHANNELS}
            value={inputs}
            onChange={(event) => setInputs(event.target.value)}
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
          />
          <small>micros, DI → DL</small>
        </label>
        <label className="subpatch-dialog-field">
          <span>Sorties</span>
          <input
            type="number"
            min={0}
            max={SUBPATCH_MAX_CHANNELS}
            value={outputs}
            onChange={(event) => setOutputs(event.target.value)}
            onFocus={(event) => event.currentTarget.select()}
          />
          <small>retours DL → scène</small>
        </label>
        {!valid && (
          <p className="subpatch-dialog-error">Entre 0 et {SUBPATCH_MAX_CHANNELS} de chaque côté, et au moins une voie.</p>
        )}
        <div className="subpatch-dialog-actions">
          <button type="button" onClick={onCancel}>
            Annuler
          </button>
          <button type="submit" disabled={!valid}>
            Poser
          </button>
        </div>
      </form>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  ConnectionMode,
  Panel,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  useStore,
  useStoreApi,
  type Connection,
  type Edge,
  type XYPosition,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useCatalog } from "../domain/CatalogContext";
import { DeviceNode, type DeviceNodeType } from "./DeviceNode";
import { TextNode, TEXT_NODE_MIN_WIDTH, TEXT_NODE_MIN_HEIGHT, type TextNodeType } from "./TextNode";
import { RectNode, RECT_MIN_SIZE, type RectNodeType } from "./RectNode";
import { createIsValidConnection } from "./connectionValidation";
import { DEVICE_MODEL_MIME_TYPE } from "../palette/Palette";
import { PatchCableEdge } from "./PatchCableEdge";
import { protocolStrokeColors } from "./protocolColors";
import { defaultHiddenGroups } from "./portVisibility";
import { computeRoutes, type HandleInfo, type RoutingNode } from "./routing";
import { Toolbar, type Tool } from "./Toolbar";
import {
  highestNodeNumber,
  loadCanvas,
  restoreCanvas,
  saveCanvas,
  snapshotCanvas,
  toSavedEdge,
  type SavedCanvas,
  type SavedNode,
} from "./canvasPersistence";
import { buildSchemaFile, parseSchemaFile, saveSchemaToDisk } from "./schemaFile";
import type { DeviceModel } from "../domain/equipment";
import { buildSubpatchModel, isSubpatchTemplate, type SubpatchSize } from "../domain/subpatch";
import { SubpatchSizeDialog } from "./SubpatchSizeDialog";
import type { RectColor } from "./rectColors";

const nodeTypes = { device: DeviceNode, text: TextNode, rect: RectNode };
const edgeTypes = { patchCable: PatchCableEdge };
const defaultEdgeOptions = { type: "patchCable" };

type CanvasNode = DeviceNodeType | TextNodeType | RectNodeType;

let nodeIdCounter = 0;
function nextNodeId(prefix: string): string {
  nodeIdCounter += 1;
  return `${prefix}-${nodeIdCounter}`;
}

// Instantané enregistrable d'un nœud (voir canvasPersistence.ts) : sans
// les fonctions de `data`, et un appareil réduit à l'id de son modèle.
function toSavedNode(node: CanvasNode): SavedNode {
  if (node.type === "device") {
    return {
      id: node.id,
      type: "device",
      position: node.position,
      modelId: node.data.model.id,
      hiddenGroups: node.data.hiddenGroups,
      flipped: node.data.flipped,
      label: node.data.label,
      subpatch: node.data.subpatchSize,
    };
  }
  if (node.type === "text") {
    return {
      id: node.id,
      type: "text",
      position: node.position,
      width: node.width,
      height: node.height,
      text: node.data.text,
      baseWidth: node.data.baseWidth,
      baseHeight: node.data.baseHeight,
    };
  }
  return {
    id: node.id,
    type: "rect",
    position: node.position,
    width: node.width,
    height: node.height,
    zIndex: node.zIndex,
    color: node.data.color,
  };
}

function FlowCanvasInner() {
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>([]);
  const { screenToFlowPosition, getViewport, setViewport } = useReactFlow();
  // Schéma enregistré lors de la dernière visite, lu une seule fois (au
  // premier rendu) — sert à la fois à la vue de départ (defaultViewport,
  // qui doit être connue dès ce premier rendu) et aux nœuds/câbles,
  // restaurés juste après par un effet (voir plus bas).
  const [savedCanvas] = useState(loadCanvas);
  // Faux tant que la restauration n'a pas eu lieu : bloque l'enregistrement
  // automatique, qui sinon écraserait la sauvegarde avec le canevas encore
  // vide du tout premier rendu.
  const [restored, setRestored] = useState(false);
  const storeApi = useStoreApi();
  const { catalog, customDeviceIds, addCustomDevice } = useCatalog();
  // Par défaut, glisser sur le canevas déplace la vue (comportement React
  // Flow standard). En mode sélection, un glisser-clic-gauche trace une
  // boîte de sélection à la place ; le déplacement reste possible au
  // clic-droit/molette (voir panOnDrag ci-dessous) — convention reprise
  // des outils de dessin (Figma...), pas propre à React Flow. En mode
  // texte, cliquer sur le canevas pose une note (onPaneClick ci-dessous) ;
  // le drag garde son comportement de déplacement normal de la vue.
  const [activeTool, setActiveTool] = useState<Tool>("pan");
  // Vue "épurée" indépendante des outils ci-dessus (pas un mode de
  // glisser sur le canevas) : masque les ports sans câble et, avec eux,
  // les boutons de groupe qui n'auraient alors plus lieu d'être. Ne
  // modifie jamais `hiddenGroups` — juste un filtre d'affichage en plus,
  // réversible sans perdre les choix de groupes de chacun.
  const [hideUnusedPorts, setHideUnusedPorts] = useState(false);

  // Le routage (évitement des boîtes, anti-chevauchement) est recalculé
  // pour tous les câbles dès qu'un nœud bouge ou qu'un câble change ;
  // onEdgesChange/onConnect continuent d'agir sur `edges`, pas sur ce
  // tableau dérivé qui ne sert qu'à l'affichage.
  //
  // On se cale sur `nodes` (notre état contrôlé, qui change bien à
  // chaque frame de déplacement) plutôt que sur le store interne de
  // React Flow, dont la référence ne change pas forcément pendant un
  // drag. La position/taille vient donc de `nodes`, et on va chercher
  // un instantané frais des handles (leur position à l'intérieur du
  // nœud) directement dans le store à chaque recalcul.
  //
  // Exception : inverser une carte (bouton ⇄) déplace ses ports sans changer
  // sa taille ni rien dans `nodes` au moment de la remesure — React Flow
  // remesure alors ses handles (updateNodeInternals, voir DeviceNode.tsx)
  // mais seul son store le sait. Cette signature (côté + position de chaque
  // handle, relative au nœud donc stable pendant un simple déplacement) ne
  // change qu'à ce moment-là et relance le calcul. Une chaîne plutôt qu'un
  // objet : useStore compare par ===, deux chaînes identiques ne
  // redéclenchent pas de rendu.
  const handleBoundsKey = useStore((state) => {
    let key = "";
    for (const [nodeId, node] of state.nodeLookup) {
      const bounds = node.internals.handleBounds;
      for (const h of [...(bounds?.source ?? []), ...(bounds?.target ?? [])]) {
        key += `${nodeId}/${h.id}:${h.position}@${h.x},${h.y};`;
      }
    }
    return key;
  });

  const routedEdges = useMemo(() => {
    const nodeLookup = storeApi.getState().nodeLookup;
    // Seuls les appareils sont des obstacles pour le routage : une note de
    // texte est un calque purement décoratif, jamais un objet physique
    // que les câbles devraient contourner.
    const routingNodes: RoutingNode[] = nodes
      .filter((node): node is DeviceNodeType => node.type === "device")
      .map((node) => {
        const bounds = nodeLookup.get(node.id)?.internals.handleBounds;
        const handles: HandleInfo[] = [];
        for (const h of [...(bounds?.source ?? []), ...(bounds?.target ?? [])]) {
          if (h.id != null) {
            handles.push({ id: h.id, x: h.x, y: h.y, width: h.width, height: h.height, position: h.position });
          }
        }
        return {
          id: node.id,
          x: node.position.x,
          y: node.position.y,
          width: node.measured?.width ?? 0,
          height: node.measured?.height ?? 0,
          handles,
        };
      });

    const routes = computeRoutes(routingNodes, edges);
    return edges.map((edge) => {
      // La couleur du câble suit le protocole du port de départ (les deux
      // bouts partagent forcément le même protocole ou une paire compatible
      // comme Aux/Analog, qui rendent d'ailleurs dans la même couleur).
      const sourceNode = nodes.find((n) => n.id === edge.source);
      const sourcePort =
        sourceNode?.type === "device" ? sourceNode.data.model.ports.find((p) => p.id === edge.sourceHandle) : undefined;
      const strokeColors = sourcePort ? protocolStrokeColors(sourcePort.protocol) : undefined;
      return { ...edge, data: { ...edge.data, path: routes.get(edge.id), strokeColors } };
    });
    // handleBoundsKey n'est pas lu dans le calcul : c'est seulement un
    // déclencheur (voir plus haut), d'où la désactivation de la règle.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nodes, edges, storeApi, handleBoundsKey]);

  // Injecte hideUnusedPorts + l'ensemble des ports connectés dans les
  // données de chaque appareil, juste pour l'affichage — jamais stocké
  // dans `nodes` (même logique que routedEdges ci-dessus) : ça reste à
  // jour tout seul à chaque changement de câblage, sans avoir à
  // réécrire `nodes` à chaque fois qu'un câble apparaît ou disparaît.
  const displayNodes = useMemo(() => {
    if (!hideUnusedPorts) return nodes;
    return nodes.map((node): CanvasNode => {
      if (node.type !== "device") return node;
      const usedPortIds = new Set<string>();
      for (const edge of edges) {
        if (edge.source === node.id && edge.sourceHandle) usedPortIds.add(edge.sourceHandle);
        if (edge.target === node.id && edge.targetHandle) usedPortIds.add(edge.targetHandle);
      }
      return { ...node, data: { ...node.data, hideUnusedPorts, usedPortIds } };
    });
  }, [nodes, edges, hideUnusedPorts]);

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  // Bascule un groupe de ports masqué/visible pour un nœud donné. Défini
  // une seule fois (dépend seulement de setNodes, stable) ; chaque nœud
  // reçoit une fermeture qui lui est propre au moment de sa création.
  const onToggleGroup = useCallback(
    (nodeId: string, group: string) => {
      setNodes((current) =>
        current.map((node) =>
          node.id === nodeId && node.type === "device"
            ? { ...node, data: { ...node.data, hiddenGroups: { ...node.data.hiddenGroups, [group]: !node.data.hiddenGroups[group] } } }
            : node,
        ),
      );
    },
    [setNodes],
  );

  // Même principe pour l'inversion gauche/droite des ports d'un appareil.
  const onToggleFlip = useCallback(
    (nodeId: string) => {
      setNodes((current) =>
        current.map((node) =>
          node.id === nodeId && node.type === "device" ? { ...node, data: { ...node.data, flipped: !node.data.flipped } } : node,
        ),
      );
    },
    [setNodes],
  );

  // Même principe pour le nom donné à une carte (double-clic, DeviceNode.tsx)
  // — undefined la ramène au nom de son modèle.
  const onRename = useCallback(
    (nodeId: string, label: string | undefined) => {
      setNodes((current) =>
        current.map((node) => (node.id === nodeId && node.type === "device" ? { ...node, data: { ...node.data, label } } : node)),
      );
    },
    [setNodes],
  );

  // ...et pour la couleur d'un rectangle (pastilles de sa barre, RectNode.tsx).
  //
  // Pourquoi pas updateNodeData de React Flow, qui ferait ça sans passer
  // de fonction dans `data` ? Il réécrit dans `nodes` le nœud tel que
  // React Flow l'AFFICHE — c'est-à-dire, pour un appareil, la version de
  // displayNodes qui porte hideUnusedPorts/usedPortIds. Ces champs dérivés
  // se retrouveraient figés dans l'état, et la carte continuerait de cacher
  // ses ports après qu'on a désactivé le mode. setNodes sur notre propre
  // état ne voit jamais ces champs.
  const onChangeRectColor = useCallback(
    (nodeId: string, color: RectColor | undefined) => {
      setNodes((current) =>
        current.map((node) => (node.id === nodeId && node.type === "rect" ? { ...node, data: { ...node.data, color } } : node)),
      );
    },
    [setNodes],
  );

  // Fabrique une carte d'appareil avec ses fonctions rebranchées — commun à
  // la pose (onDrop, sous-patch) et à la restauration du schéma enregistré,
  // qui ne diffèrent que par l'état de départ (groupes, inversion, nom...).
  const buildDeviceNode = useCallback(
    (
      id: string,
      position: XYPosition,
      model: DeviceModel,
      state: { hiddenGroups?: DeviceNodeType["data"]["hiddenGroups"]; flipped?: boolean; label?: string; subpatchSize?: SubpatchSize } = {},
    ): DeviceNodeType => ({
      id,
      type: "device",
      position,
      data: {
        model,
        hiddenGroups: state.hiddenGroups ?? defaultHiddenGroups(model),
        flipped: state.flipped,
        label: state.label,
        subpatchSize: state.subpatchSize,
        onToggleGroup: (group) => onToggleGroup(id, group),
        onToggleFlip: () => onToggleFlip(id),
        onRename: (label) => onRename(id, label),
      },
    }),
    [onToggleGroup, onToggleFlip, onRename],
  );

  // Même principe pour le texte d'une note : chaque TextNode reçoit sa
  // propre fermeture au moment de sa création (voir onPaneClick).
  const onChangeText = useCallback(
    (nodeId: string, text: string) => {
      setNodes((current) =>
        current.map((node) => (node.id === nodeId && node.type === "text" ? { ...node, data: { ...node.data, text } } : node)),
      );
    },
    [setNodes],
  );

  // Appelé par TextNode à chaque mesure du texte pendant l'édition, avec
  // la taille naturelle (non étirée) du texte tapé. On y applique le
  // ratio d'étirement déjà en place (largeur/hauteur actuelles du nœud
  // divisées par l'ancienne référence) plutôt que de l'écraser : rouvrir
  // une note déjà agrandie pour la corriger continue à l'écrire à la
  // même taille visuelle, elle ne retombe jamais à sa taille naturelle
  // toute seule — seul un redimensionnement manuel (NodeResizer) change
  // ce ratio.
  const onAutoFitText = useCallback(
    (nodeId: string, fitWidth: number, fitHeight: number) => {
      setNodes((current) =>
        current.map((node) => {
          if (node.id !== nodeId || node.type !== "text") return node;
          const prevBaseWidth = node.data.baseWidth ?? fitWidth;
          const prevBaseHeight = node.data.baseHeight ?? fitHeight;
          const scaleX = (node.width ?? prevBaseWidth) / prevBaseWidth;
          const scaleY = (node.height ?? prevBaseHeight) / prevBaseHeight;
          return {
            ...node,
            width: fitWidth * scaleX,
            height: fitHeight * scaleY,
            data: { ...node.data, baseWidth: fitWidth, baseHeight: fitHeight },
          };
        }),
      );
    },
    [setNodes],
  );

  // Restauration du schéma enregistré. Dans un effet plutôt que comme état
  // initial de useNodesState : un nœud restauré a besoin de ses fonctions
  // (onToggleGroup, onChangeText...), qui n'existent qu'une fois les
  // useCallback ci-dessus déclarés — après useNodesState.
  //
  // setRestored est appelé dans le MÊME effet que setNodes/setEdges :
  // React regroupe les trois mises à jour en un seul rendu, donc
  // l'enregistrement (effet suivant) ne voit jamais `restored` à vrai
  // avec des nœuds encore vides.
  //
  // Le chargement lui-même (applySavedCanvas) sert aussi à l'ouverture d'un
  // fichier (onOpenFile plus bas) : même instantané, mêmes règles. Il
  // renvoie le nombre d'appareils écartés faute de modèle au catalogue.
  const applySavedCanvas = useCallback(
    (saved: SavedCanvas, models: readonly DeviceModel[]): number => {
      const { nodes: restoredNodes, edges: restoredEdges } = restoreCanvas(saved, models);
      nodeIdCounter = Math.max(nodeIdCounter, highestNodeNumber(saved.nodes));
      const hydrate = ({ saved, model }: { saved: SavedNode; model?: DeviceModel }): CanvasNode[] => {
        const { id } = saved;
        if (saved.type === "device") {
          if (!model) return [];
          return [
            buildDeviceNode(id, saved.position, model, {
              hiddenGroups: saved.hiddenGroups,
              flipped: saved.flipped,
              label: saved.label,
              subpatchSize: saved.subpatch,
            }),
          ];
        }
        if (saved.type === "text") {
          return [
            {
              id,
              type: "text",
              position: saved.position,
              width: saved.width,
              height: saved.height,
              data: {
                text: saved.text,
                baseWidth: saved.baseWidth,
                baseHeight: saved.baseHeight,
                onChangeText: (text) => onChangeText(id, text),
                onAutoFit: (w, h) => onAutoFitText(id, w, h),
              },
            },
          ];
        }
        return [
          {
            id,
            type: "rect",
            position: saved.position,
            width: saved.width,
            height: saved.height,
            zIndex: saved.zIndex,
            data: { color: saved.color, onChangeColor: (color) => onChangeRectColor(id, color) },
          },
        ];
      };
      setNodes(restoredNodes.flatMap(hydrate));
      setEdges(restoredEdges);
      const savedDevices = saved.nodes.filter((node) => node.type === "device").length;
      const loadedDevices = restoredNodes.filter(({ saved: node, model }) => node.type === "device" && model).length;
      return savedDevices - loadedDevices;
    },
    [setNodes, setEdges, buildDeviceNode, onChangeRectColor, onChangeText, onAutoFitText],
  );

  useEffect(() => {
    if (restored) return;
    if (savedCanvas) applySavedCanvas(savedCanvas, catalog);
    setRestored(true);
  }, [restored, savedCanvas, catalog, applySavedCanvas]);

  // Enregistrement automatique à chaque changement (y compris à chaque
  // frame d'un déplacement — un instantané de quelques dizaines de nœuds
  // s'écrit en une fraction de milliseconde, pas besoin de temporiser).
  // Rien n'est donc perdu en fermant l'onglet, même juste après un geste.
  // La vue (déplacement/zoom) est enregistrée séparément, en fin de
  // mouvement (onMoveEnd plus bas) : elle ne change pas `nodes`.
  useEffect(() => {
    if (!restored) return;
    saveCanvas({ nodes: nodes.map(toSavedNode), edges: edges.map(toSavedEdge), viewport: getViewport() });
  }, [nodes, edges, restored, getViewport]);

  // Repartir d'une page blanche : sans ce bouton, la sauvegarde
  // automatique rendrait le canevas impossible à vider d'un coup.
  const onNewCanvas = useCallback(() => {
    if (!window.confirm("Effacer tout le schéma en cours ? Cette action est définitive.")) return;
    setNodes([]);
    setEdges([]);
  }, [setNodes, setEdges]);

  // Sous-patch lâché sur le canevas, en attente de sa taille : la carte
  // n'existe pas encore, seule la boîte de dialogue s'affiche. null = pas
  // de dialogue ouvert.
  const [pendingSubpatch, setPendingSubpatch] = useState<{ template: DeviceModel; position: XYPosition } | null>(null);
  // La dernière taille choisie est reproposée au sous-patch suivant (on en
  // pose souvent plusieurs identiques d'affilée). Pas enregistrée : propre
  // à la session.
  const [lastSubpatchSize, setLastSubpatchSize] = useState<SubpatchSize>({ inputs: 8, outputs: 4 });

  // Enregistrer le schéma dans un fichier sur le disque (voir schemaFile.ts),
  // pour le garder ou l'envoyer à quelqu'un.
  const onSaveFile = useCallback(async () => {
    const snapshot = snapshotCanvas({ nodes: nodes.map(toSavedNode), edges: edges.map(toSavedEdge), viewport: getViewport() });
    try {
      await saveSchemaToDisk(buildSchemaFile(snapshot, catalog, customDeviceIds));
    } catch (error) {
      console.error(error);
      window.alert("L'enregistrement du fichier a échoué — voir la console du navigateur pour le détail.");
    }
  }, [nodes, edges, getViewport, catalog, customDeviceIds]);

  // Rouvrir un fichier : remplace le schéma en cours (après confirmation
  // s'il n'est pas vide). Les appareils personnalisés du fichier qui
  // manquent ici sont ajoutés au catalogue de CE navigateur — c'est ce qui
  // permet d'ouvrir le schéma de quelqu'un d'autre. Un id déjà présent
  // garde la version locale. La sauvegarde automatique prend ensuite le
  // relais : le schéma ouvert sera là à la prochaine visite.
  const onOpenFile = useCallback(
    async (file: File) => {
      const schema = parseSchemaFile(await file.text());
      if (!schema) {
        window.alert(`« ${file.name} » n'est pas un schéma fiche-halles lisible.`);
        return;
      }
      if (nodes.length > 0 && !window.confirm("Remplacer le schéma en cours par celui du fichier ?")) return;
      const knownIds = new Set(catalog.map((model) => model.id));
      const missing = schema.customDevices.filter((model) => !knownIds.has(model.id));
      missing.forEach(addCustomDevice);
      // Catalogue complété passé tel quel : l'état du contexte ne sera à jour
      // qu'au rendu suivant, trop tard pour ce chargement-ci.
      const dropped = applySavedCanvas(schema.canvas, [...catalog, ...missing]);
      if (schema.canvas.viewport) setViewport(schema.canvas.viewport);
      if (dropped > 0) {
        window.alert(`${dropped} appareil(s) du fichier sont inconnus de ce catalogue et n'ont pas pu être chargés.`);
      }
    },
    [nodes.length, catalog, addCustomDevice, applySavedCanvas, setViewport],
  );

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      event.preventDefault();
      const modelId = event.dataTransfer.getData(DEVICE_MODEL_MIME_TYPE);
      const model = catalog.find((candidate) => candidate.id === modelId);
      if (!model) return;

      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      if (isSubpatchTemplate(model)) {
        setPendingSubpatch({ template: model, position });
        return;
      }
      const newNode = buildDeviceNode(nextNodeId("device"), position, model);
      setNodes((current) => current.concat(newNode));
    },
    [screenToFlowPosition, setNodes, buildDeviceNode, catalog],
  );

  const onConfirmSubpatch = useCallback(
    (size: SubpatchSize) => {
      if (!pendingSubpatch) return;
      const model = buildSubpatchModel(pendingSubpatch.template, size);
      const newNode = buildDeviceNode(nextNodeId("device"), pendingSubpatch.position, model, { subpatchSize: size });
      setNodes((current) => current.concat(newNode));
      setLastSubpatchSize(size);
      setPendingSubpatch(null);
    },
    [pendingSubpatch, buildDeviceNode, setNodes],
  );

  // Outil "Texte" : un clic sur le canevas (pane) pose une note vide, déjà
  // sélectionnée et en édition (voir TextNode.tsx, qui entre en édition
  // dès que son texte est vide) ; l'outil se désactive juste après, pour
  // qu'un simple clic ne pose pas une note à chaque fois qu'on clique
  // ensuite sur le canevas.
  const onPaneClick = useCallback(
    (event: React.MouseEvent) => {
      if (activeTool !== "text") return;
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const id = nextNodeId("text");
      const newNode: TextNodeType = {
        id,
        type: "text",
        position,
        width: TEXT_NODE_MIN_WIDTH,
        height: TEXT_NODE_MIN_HEIGHT,
        selected: true,
        data: {
          text: "",
          onChangeText: (text) => onChangeText(id, text),
          onAutoFit: (w, h) => onAutoFitText(id, w, h),
          baseWidth: TEXT_NODE_MIN_WIDTH,
          baseHeight: TEXT_NODE_MIN_HEIGHT,
        },
      };
      setNodes((current) => current.map((node): CanvasNode => ({ ...node, selected: false })).concat(newNode));
      setActiveTool("pan");
    },
    [activeTool, screenToFlowPosition, setNodes, onChangeText, onAutoFitText],
  );

  // Outil "Rectangle" : cliquer-glisser sur le canevas (pane, jamais sur
  // un nœud existant — voir la vérification du target) trace un
  // rectangle en direct. Contrairement à l'outil Texte (un clic suffit),
  // ceci demande de suivre un vrai glisser ; React Flow n'expose pas de
  // onPaneMouseDown/Up dédiés, donc ces gestionnaires sont posés en DOM
  // brut sur le conteneur englobant (même élément que onDrop/onDragOver).
  // Un ref (pas un state) pour le point de départ : aucun rendu n'est
  // nécessaire tant que le rectangle lui-même ne change pas — c'est
  // setNodes qui déclenche déjà les rendus utiles pendant le glisser.
  const drawingRectRef = useRef<{ id: string; startX: number; startY: number } | null>(null);

  const onCanvasMouseDown = useCallback(
    (event: React.MouseEvent) => {
      if (activeTool !== "rect") return;
      if (!(event.target instanceof HTMLElement) || !event.target.classList.contains("react-flow__pane")) return;
      const start = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const id = nextNodeId("rect");
      drawingRectRef.current = { id, startX: start.x, startY: start.y };
      const newNode: RectNodeType = {
        id,
        type: "rect",
        position: start,
        width: RECT_MIN_SIZE,
        height: RECT_MIN_SIZE,
        zIndex: -1,
        data: { onChangeColor: (color) => onChangeRectColor(id, color) },
      };
      setNodes((current) => current.map((node): CanvasNode => ({ ...node, selected: false })).concat(newNode));
    },
    [activeTool, screenToFlowPosition, setNodes, onChangeRectColor],
  );

  const onCanvasMouseMove = useCallback(
    (event: React.MouseEvent) => {
      const drawing = drawingRectRef.current;
      if (!drawing) return;
      const current = screenToFlowPosition({ x: event.clientX, y: event.clientY });
      const x = Math.min(drawing.startX, current.x);
      const y = Math.min(drawing.startY, current.y);
      const width = Math.max(RECT_MIN_SIZE, Math.abs(current.x - drawing.startX));
      const height = Math.max(RECT_MIN_SIZE, Math.abs(current.y - drawing.startY));
      setNodes((nodes) =>
        nodes.map((node) => (node.id === drawing.id ? { ...node, position: { x, y }, width, height } : node)),
      );
    },
    [screenToFlowPosition, setNodes],
  );

  // Un simple mousedown+mouseup (sans déplacement notable) déclenche
  // toujours un "click" natif juste après — React Flow s'en sert pour
  // désélectionner tout ce qui est sélectionné sur le pane. Sélectionner
  // le rectangle ici, dans onMouseUp, se ferait donc aussitôt défaire par
  // ce clic qui suit. On mémorise juste qu'un clic est à ignorer, et
  // onCanvasClickCapture (capture = avant que quoi que ce soit d'autre,
  // React Flow y compris, ne le voie) l'arrête net avec stopPropagation.
  const suppressNextClickRef = useRef(false);

  // Pas de onMouseUp={...} en prop React ici : React Flow arrête lui-même
  // la propagation du mouseup qui termine un geste sur le pane (pour
  // qu'il ne soit pas aussi lu comme un simple clic ailleurs) — ce
  // mouseup n'atteint donc jamais un écouteur posé plus haut dans l'arbre
  // via la délégation React habituelle, capture ou bulle. Un écouteur natif
  // sur window, en phase de CAPTURE, s'exécute avant que quoi que ce soit
  // (React Flow y compris) ne puisse l'arrêter — capture va toujours de la
  // racine vers la cible, rien de plus profond ne peut intercepter avant.
  useEffect(() => {
    function handleWindowMouseUp(event: MouseEvent) {
      const drawing = drawingRectRef.current;
      if (!drawing) return;
      // stopPropagation ici, pas seulement sur le clic qui suit : si le
      // tracé se termine pile sur un appareil existant, React Flow
      // sélectionne CET appareil dès ce même mouseup (le même réflexe
      // "gérer sa propre sélection dès le relâchement, pas au clic
      // suivant" que celui qu'on vient d'adopter nous-mêmes) — écraserait
      // sinon la sélection du rectangle qu'on pose juste en dessous.
      event.stopPropagation();
      drawingRectRef.current = null;
      suppressNextClickRef.current = true;
      setNodes((current) => current.map((node) => (node.id === drawing.id ? { ...node, selected: true } : node)));
      setActiveTool("pan");
    }
    window.addEventListener("mouseup", handleWindowMouseUp, true);
    return () => window.removeEventListener("mouseup", handleWindowMouseUp, true);
  }, [setNodes]);

  const onCanvasClickCapture = useCallback((event: React.MouseEvent) => {
    if (!suppressNextClickRef.current) return;
    suppressNextClickRef.current = false;
    event.stopPropagation();
  }, []);

  const onConnect = useCallback(
    (connection: Connection) => {
      if (!createIsValidConnection(nodes, edges)(connection)) return;
      setEdges((current) => addEdge(connection, current));
    },
    [nodes, edges, setEdges],
  );

  return (
    <div
      style={{ width: "100%", height: "100%" }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onMouseDown={onCanvasMouseDown}
      onMouseMove={onCanvasMouseMove}
      onClickCapture={onCanvasClickCapture}
    >
      <ReactFlow
        nodes={displayNodes}
        edges={routedEdges}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onConnect={onConnect}
        isValidConnection={createIsValidConnection(nodes, edges)}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        connectionMode={ConnectionMode.Loose}
        defaultEdgeOptions={defaultEdgeOptions}
        selectionOnDrag={activeTool === "select"}
        panOnDrag={activeTool === "select" || activeTool === "rect" ? [1, 2] : true}
        onPaneClick={onPaneClick}
        defaultViewport={savedCanvas?.viewport}
        onMoveEnd={(_, viewport) => {
          if (restored) saveCanvas({ nodes: nodes.map(toSavedNode), edges: edges.map(toSavedEdge), viewport });
        }}
        // Ctrl (Windows/Linux) fonctionne déjà par défaut (Meta sur Mac) ;
        // Shift s'ajoute explicitement comme second déclencheur équivalent
        // pour le clic-ajout à la sélection — un tableau accepte plusieurs
        // touches indifféremment, pas seulement une combinaison unique.
        multiSelectionKeyCode={["Control", "Meta", "Shift"]}
      >
        <Background />
        <Panel position="top-center">
          <Toolbar
            activeTool={activeTool}
            onSelectTool={(tool) => setActiveTool((current) => (current === tool ? "pan" : tool))}
            hideUnusedPorts={hideUnusedPorts}
            onToggleHideUnusedPorts={() => setHideUnusedPorts((v) => !v)}
            onNewCanvas={onNewCanvas}
            onSaveFile={onSaveFile}
            onOpenFile={onOpenFile}
          />
        </Panel>
      </ReactFlow>
      {pendingSubpatch && (
        <SubpatchSizeDialog
          initialSize={lastSubpatchSize}
          onConfirm={onConfirmSubpatch}
          onCancel={() => setPendingSubpatch(null)}
        />
      )}
    </div>
  );
}

export function FlowCanvas() {
  return (
    <ReactFlowProvider>
      <FlowCanvasInner />
    </ReactFlowProvider>
  );
}

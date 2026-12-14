import type { Port, PortDirection, Protocol } from "./equipment";

// Paires de protocoles différents mais physiquement raccordables entre
// eux (ex. Aux et Analog sont tous deux de l'audio analogique standard,
// juste routés différemment sur la console).
//
// Thunderbolt/MiniDisplayPort/HDMI : le port Thunderbolt 2 (seule
// génération présente au catalogue, ex. Macbook pro 2015, ports "TB/MD")
// est physiquement un Mini DisplayPort qui sort du DisplayPort
// "dual-mode" (DP++) — il accepte directement un câble Mini DP, et un
// adaptateur passif Mini DP -> HDMI suffit pour de l'HDMI. Même
// adaptateur passif pour un port Mini DisplayPort seul (sans
// Thunderbolt), d'où la paire MiniDisplayPort/HDMI — les paires ne sont
// pas transitives, elle doit être déclarée explicitement.
// Volontairement PAS de paire Thunderbolt/USB : aucun adaptateur passif
// n'existe entre Thunderbolt 2 et USB (il faut un dock actif) ; seul
// Thunderbolt 3/4 (connecteur USB-C) est compatible USB.
//
// DVI/HDMI : le DVI-D porte le même signal vidéo numérique (TMDS) que
// l'HDMI — un adaptateur passif suffit, mais l'image seulement (pas de
// son : le DVI ne transporte pas d'audio).
//
// Dante/Ethernet : le Dante circule sur IP, par un câble Ethernet ordinaire
// (RJ45/etherCON) — un port Dante se branche sur n'importe quel port
// Ethernet (switch non administré, port réseau d'un appareil...). Seule
// exception, sur un switch à VLAN : voir refusesDante plus bas.
const compatibleProtocolPairs: [Protocol, Protocol][] = [
  ["Aux", "Analog"],
  ["Thunderbolt", "MiniDisplayPort"],
  ["Thunderbolt", "HDMI"],
  ["MiniDisplayPort", "HDMI"],
  ["DVI", "HDMI"],
  ["Dante", "Ethernet"],
];

function protocolsMatch(a: Protocol, b: Protocol): boolean {
  if (a === b) return true;
  return compatibleProtocolPairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

function directionsCompatible(a: PortDirection, b: PortDirection): boolean {
  if (a === "inout" || b === "inout") return true;
  return a !== b; // une sortie ne peut se brancher que sur une entrée
}

// Les groupes de ports (VLAN d'un switch réseau) resserrent la règle
// générale "même protocole" :
// - "Link" (liaison inter-switch) : malgré son protocole Ethernet comme
//   n'importe quel autre port du switch, ne se connecte JAMAIS à un port
//   Ethernet ordinaire — seulement à un autre port "Link".
// - une VLAN autre que "Son" (Lumière, Vidéo, Mgmt) refuse le Dante, bien
//   qu'il soit compatible Ethernet : brancher l'audio dans la VLAN lumière
//   est justement l'erreur de patch que ces VLAN servent à éviter. Un port
//   Ethernet sans VLAN (Netgear, port réseau d'un appareil) l'accepte.
function isLinkPort(port: Port): boolean {
  return port.group === "Link";
}

function isSoundPort(port: Port): boolean {
  return port.group === "Son";
}

function refusesDante(port: Port, other: Port): boolean {
  return other.protocol === "Dante" && port.protocol === "Ethernet" && port.group !== undefined && !isSoundPort(port);
}

// Règle métier : deux ports ne peuvent être reliés que si leurs directions
// sont compatibles (pas de sortie vers sortie, ni d'entrée vers entrée) et
// si leur protocole correspond — sous réserve des restrictions par groupe
// ci-dessus, qui priment sur la simple correspondance de protocole.
export function canConnectPorts(a: Port, b: Port): boolean {
  if (!directionsCompatible(a.direction, b.direction)) return false;

  if (isLinkPort(a) || isLinkPort(b)) return isLinkPort(a) && isLinkPort(b);
  if (refusesDante(a, b) || refusesDante(b, a)) return false;

  return protocolsMatch(a.protocol, b.protocol);
}

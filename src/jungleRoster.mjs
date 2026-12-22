// Curated from live Patch 16.24 Ranked Solo/Duo match data + current meta lists.
// Strictly Jungle champions: 52 core/meta junglers + 32 viable/played off-meta picks.

export const META_JUNGLE_KEYS = [
  2,   // Olaf
  5,   // Xin Zhao
  9,   // Fiddlesticks
  11,  // Master Yi
  19,  // Warwick
  20,  // Nunu & Willump
  24,  // Jax
  28,  // Evelynn
  30,  // Karthus
  32,  // Amumu
  33,  // Rammus
  35,  // Shaco
  36,  // Dr. Mundo
  48,  // Trundle
  56,  // Nocturne
  57,  // Maokai
  59,  // Jarvan IV
  60,  // Elise
  62,  // Wukong
  64,  // Lee Sin
  72,  // Skarner
  76,  // Nidalee
  77,  // Udyr
  78,  // Poppy
  79,  // Gragas
  80,  // Pantheon
  91,  // Talon
  102, // Shyvana
  104, // Graves
  106, // Volibear
  107, // Rengar
  113, // Sejuani
  120, // Hecarim
  121, // Kha'Zix
  131, // Diana
  141, // Kayn
  143, // Zyra
  154, // Zac
  163, // Taliyah
  200, // Bel'Veth
  203, // Kindred
  233, // Briar
  234, // Viego
  238, // Zed
  245, // Ekko
  246, // Qiyana
  254, // Vi
  421, // Rek'Sai
  427, // Ivern
  517, // Sylas
  876, // Lillia
  950, // Naafiri
];

export const OFF_META_JUNGLE_KEYS = [
  10,  // Kayle
  14,  // Sion
  17,  // Teemo
  23,  // Tryndamere
  25,  // Morgana
  29,  // Twitch
  31,  // Cho'Gath
  44,  // Taric
  54,  // Malphite
  63,  // Brand
  68,  // Rumble
  75,  // Nasus
  82,  // Mordekaiser
  83,  // Yorick
  86,  // Garen
  92,  // Riven
  98,  // Shen
  105, // Fizz
  111, // Nautilus
  122, // Darius
  126, // Jayce
  133, // Quinn
  164, // Camille
  266, // Aatrox
  516, // Ornn
  518, // Neeko
  777, // Yone
  799, // Ambessa
  805, // Locke
  875, // Sett
  887, // Gwen
  904, // Zaahen
];

export const JUNGLE_ROSTER_KEYS = new Set([
  ...META_JUNGLE_KEYS,
  ...OFF_META_JUNGLE_KEYS,
]);

export const JUNGLE_PET_IDS = new Set([1101, 1102, 1103]);
export const SMITE_SPELL_ID = 11;

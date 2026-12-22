/** The colours of DESIGN.md (sunset). */
export const PAL = {
  sun: 0xffb36b,
  fill: 0x8e7bb8,
  skyTop: 0x6f5c9e,
  skyMid: 0xb9a6d6,
  skyHorizon: 0xf4c9a0,
  skySun: 0xffe7b0,
  cloudLight: 0xf6d8b0,
  cloudShade: 0x7a6aa8,
  streak: 0xe9c7b0,
  haze: 0xb9a6d6,
  farCity: 0x8f84b5,
  midCity: 0x5e5584,

  waterDeep: 0x1b3a66,
  waterMid: 0x2f5c94,
  waterDash: 0xcfe3f2,
  foam: 0xe8f1f7,
  waterShallow: 0x4c86a8,

  road: 0x4d4a5c,
  paint: 0xe9ecf2,
  curb: 0x6b6680,
  sidewalk: 0xb7aec8,
  plaza: 0xd9c7b0,
  grass: 0x7fa65a,
  autumn: [0xd9822b, 0xb5452e, 0xe8b84a],

  window: 0xffd27a,
  lamp: 0xffe7b0,
  red: 0xc8402e,
  green: 0x5fa56a,
  neonOrange: 0xff8a3d,
  neonBlue: 0x7fb8e0,
  ink: 0x2a2440, // the darkest thing in the scene: never black
} as const;

/** District ids, as passed to the facade shader. */
export const OLD_TOWN = 0;
export const BUSINESS = 1;
export const RESIDENTIAL = 2;
export const INDUSTRIAL = 3;
export const WATERFRONT = 4;

/** Wall colours per district: masonry (brick / plaster) and tower (steel and glass) walls. */
export const WALLS: { masonry: number[]; tower: number[] }[] = [
  { masonry: [0xb5654a, 0xb5654a, 0xf2e2c4, 0xc67a58, 0xe2c79c], tower: [0xb5654a, 0xe2c79c] },
  { masonry: [0x5e6b8a, 0xa9b0c6, 0x7a86a6, 0xc9cfde], tower: [0x5e6b8a, 0x4d5a7c, 0x7482a4, 0x8a93b0] },
  { masonry: [0xe8c9b5, 0xc9d8c1, 0xd7c6e6, 0xe8d6b5], tower: [0xd7c6e6, 0xc9d8c1, 0xb9b4d4] },
  { masonry: [0xc9a24a, 0x8b4a2e, 0x6e7480, 0xa9705a], tower: [0x6e7480, 0x8a8f9c] },
  { masonry: [0xa8c8d8, 0xf2f5f8, 0xd8e2e8, 0x8b6a4a], tower: [0xa8c8d8, 0xd8e2e8, 0x7fa3ba] },
];

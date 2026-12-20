// Every gameplay number lives here so we can tune the feel in one place.
// Units: meters, seconds, meters/second.

export const CONFIG = {
  physicsHz: 120,
  gravity: 30,

  player: {
    radius: 0.4,
    height: 1.8,
    walkSpeed: 7,
    sprintSpeed: 16,
    groundAccel: 70,
    jumpSpeed: 12,
    airAccel: 16,
    airControlSpeed: 14, // air control can't push you faster than this
    airDrag: 0.0099, // quadratic drag -> ~55 m/s terminal velocity
  },

  swing: {
    maxRange: 75, // how far away a web can attach
    minAnchorAbove: 5, // anchor must be at least this far above your hand
    idealDistance: 35, // anchor search prefers points around this far away
    idealElevationDeg: 45,
    sameSidePenalty: 0.6, // anchor search prefers the opposite side from your last web
    lateralFactor: 0.35, // 1 = real pendulum (big sideways pull), lower = swing follows your path
    pivotOffset: 7, // swing pivot is pushed this far out from the wall the web sticks to
    pumpAccel: 14, // WASD steering while swinging
    assistAccel: 6, // keeps the swing going along your travel direction
    attachBoost: 4, // small push forward when the web connects
    reelSpeed: 18, // how fast the rope shortens toward its target length
    airReelFactor: 0.94, // rope target length = attach distance * this
    groundReelFactor: 0.7, // when you swing from the ground the rope pulls you up harder
    groundClearance: 2.5, // rope shortens so the bottom of the arc stays above the street
    releaseBoostUp: 3, // bonus when you let go on the up-swing
    releaseBoostForward: 4,
    jumpReleaseUp: 10, // Space while swinging = big launch
    drag: 0.003,
    maxSpeed: 75,
    retryInterval: 0.08, // while holding swing with no anchor, how often to search again
    skyHook: false, // true = web can attach to the sky when no building is in range
  },

  zip: {
    range: 110,
    startSpeed: 25,
    accel: 90,
    maxSpeed: 70,
    perchSnap: 6, // if you zip within this many meters below a roof edge, you land on the roof
    launchSpeed: 18, // hold Space when you arrive to launch off the point
    launchUp: 14,
    maxTime: 3,
  },

  dive: {
    gravityMult: 2.0,
    drag: 0.0067, // -> ~95 m/s terminal velocity
    steerAccel: 20, // steer toward where the camera looks
  },

  wall: {
    climbSpeed: 9,
    climbSprintSpeed: 16,
    runSpeed: 14, // sideways along the wall
    stickForce: 2,
    jumpOut: 12,
    jumpUp: 11,
    topPopUp: 6, // push over the roof edge when you climb past the top
    topPopIn: 5,
    cooldown: 0.35,
    accel: 40,
    runFriction: 10, // how fast sideways momentum fades when you're not steering along the wall
  },

  camera: {
    distance: 6,
    distancePerSpeed: 0.06,
    maxExtraDistance: 6,
    targetHeight: 1.9,
    shoulderOffset: 0.9,
    fov: 72,
    fovPerSpeed: 0.4,
    maxFov: 100,
    sensitivity: 0.0022,
  },

  city: {
    seed: 1337,
    blocksPerSide: 16,
    blockSize: 46,
    streetWidth: 18,
    sidewalk: 3,
    alley: 3,
    downtownMaxHeight: 170,
    edgeMaxHeight: 28,
    parkChance: 0.06,
  },
};

export type Config = typeof CONFIG;

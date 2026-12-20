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
    coyoteTime: 0.12, // you can still jump this long after running off a ledge
    jumpBuffer: 0.12, // pressing jump this long before landing still jumps
    momentumFriction: 14, // how fast speed above sprint speed fades on the ground
    vaultHeight: 1.4, // small ledges up to this height are hopped over instead of climbed
  },

  fall: {
    freefallSpeed: 22, // falling faster than this, high up = freefall (skydive)
    freefallMinHeight: 20, // ...but only with at least this much air below you
    freefallSteer: 14, // WASD steering in freefall
    freefallMaxHorizontal: 26,
    rollSpeed: 16, // landing harder than this = roll (keeps your momentum)
    rollDuration: 0.55,
    rollFriction: 6,
    ragdollOnImpact: true,
    ragdollSpeed: 36, // landing harder than this = ragdoll
    wallSplatSpeed: 42, // hitting a wall harder than this = ragdoll
    perfectLandingWindow: 0.3, // press Space this long before a hard landing to stick it
  },

  ragdoll: {
    iterations: 8,
    friction: 0.25,
    bounce: 0.25,
    spin: 4, // random tumble when the ragdoll starts
    settleSpeed: 1.2,
    getUpDelay: 0.6, // seconds before Space can get you up
    settleHint: 1.0, // show "press Space" after lying still this long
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
    releaseBoostUp: 3, // small upward pop when you let go on the up-swing
    jumpReleaseUp: 10, // Space while swinging = big launch
    drag: 0.003,
    maxSpeed: 75,
    ropeStiffness: 0.45, // 1 = rigid rope, lower = stretchier, softer catch
    lineOfSightInterval: 0.1, // how often to check if a building cut the web
    releaseBonus: 7, // extra speed for letting go at the best angle on the up-swing
    releaseBestAngleDeg: 35,
    releaseAngleWidthDeg: 22,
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
    impactToClimb: 0.4, // part of the speed you hit a wall with that turns into running up it
    maxEntryClimb: 24,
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

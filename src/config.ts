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
    airAccel: 16,
    airControlSpeed: 14, // air control can't push you faster than this
    airDrag: 0.0099, // quadratic drag -> ~55 m/s terminal velocity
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
  },

  flight: {
    takeoffSpeed: 9, // upward kick when you take off from the ground
    // hover: thrusters hold you up; you steer a target velocity
    hoverSpeed: 14,
    hoverClimb: 12,
    hoverDescend: 14,
    hoverGain: 4, // how quickly hover reaches the speed you ask for
    hoverMaxAccel: 30, // strongest push the thrusters give in hover (incl. braking a fall)
    hoverDrag: 0.002,
    hoverToFlightTime: 0.7, // hold W this long in hover to start flying
    burstSpeed: 18, // Shift in hover: burst forward into flight
    // flight: thrust along the body, lift turns your velocity toward where the body points
    cruiseThrust: 22, // with no keys held (~50 m/s top speed)
    highThrust: 36, // holding W (~64 m/s)
    boostThrust: 140, // holding Shift (~126 m/s)
    strafeAccel: 14, // A/D in flight
    verticalAccel: 15, // Space / C in flight
    gravityComp: 0.8, // part of gravity (across your path) that lift + thrusters cancel;
    gravityAlong: 0.6, // part of gravity felt ALONG your path: diving gains speed, climbing costs speed
    spoolTime: 0.3, // thrusters take this long to reach a new thrust level (feels weighty)
    boostSpoolTime: 0.6,
    stallAngleDeg: 25, // body pointing this far off your velocity...
    stallMinSpeed: 60, // ...above this speed = stall (slow turns never stall)
    stallLiftMult: 0.35, // lift left while stalled
    stallDragMult: 2.5,
    turbulence: 1.2, // gusts at high speed (m/s^2 at ~100 m/s)
    drag: 0.0088,
    brakeDragMult: 2.2, // S in flight = flare: body swings upright and catches the air...
    brakeLeanMax: 1.15, // ...leaning back up to ~66 degrees at high speed, feet first...
    brakeLeanMin: 0.75, // ...easing to ~43 degrees as you slow (matches hover's lean, so the handoff is seamless)
    brakeBlendTime: 0.5, // seconds to swing from head-first flight into the flare
    alignCoef: 0.12, // lift: how fast (rad/s per m/s) your velocity swings toward where the body points
    alignMax: 6,
    inducedDrag: 1.5, // speed lost when flying at an angle to your motion (turning costs energy)
    turnRateLow: 3.0, // rad/s the body can turn at low speed
    turnRateHigh: 1.3, // ...and at top boost speed
    yankFactor: 1.5, // above ~60 m/s, whipping the aim far off course (past yankAngle) turns the body
    yankAngle: 1.05, // faster than lift can follow: that's how you stall (~60 degrees)
    // banked turns: above bankSpeed, the turning force comes from lift tilted by your bank,
    // so you have to roll into a turn before it bites. Steeper bank = sharper turn.
    bankSpeed: 30, // below this you can turn flat (thruster vectoring)
    bankMax: 1.4, // ~80 degrees
    rollRate: 4.0, // rad/s the heavy suit can roll
    flatTurnG: 0.8, // sideways pull (in g) without banking
    maxTurnG: 6, // most the suit (and pilot) can pull, in g; also caps pull-ups
    turnBleed: 0.02, // extra speed lost per g of turning, per second
    // air brakes: armor flaps that open into the airflow
    airbrakeDrag: 1.4, // extra drag when fully open (x drag)
    airbrakeOpenTime: 0.25,
    airbrakeCloseTime: 0.35,
    airbrakeTurnAssist: 0.6, // open this much automatically in sharp high-speed turns (slower = tighter turn)
    stallSpeed: 9, // slower than this in flight -> drop back to hover
    brakeExitSpeed: 14, // braking below this -> hover
    soundBarrier: 110, // m/s: crossing it = sonic boom
    boomShatterRadius: 40, // a boom next to buildings blows out windows this far around
    shockSpeed: 140, // m/s: how fast the shock front spreads (windows break as it arrives)
    boomShatterNear: 18, // ...but only if a building is at most this close when it happens
    crashSpeed: 40, // hitting something harder than this while powered = ragdoll
    bounce: 0.35,
    heroLandingSpeed: 7, // powered landings harder than this get the hero landing
    heroLandingTime: 0.55,
  },

  repulsor: {
    chargeTime: 1.0, // hold the button this long for a full-power blast
    cooldown: 0.15,
    range: 400,
    recoil: 14, // m/s pushed backwards at full power (a tap is ~35% of that)
    blastRadius: 7, // blasts this close to you push you away (repulsor jumps!)
    blastImpulse: 26,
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





  camera: {
    distance: 6,
    distancePerSpeed: 0.06,
    maxExtraDistance: 6,
    targetHeight: 1.9,
    shoulderOffset: 0.9,
    fov: 72,
    fovPerSpeed: 0.4,
    maxFov: 108,
    sensitivity: 0.0022,
  },

  graphics: {
    /** default look: 'painterly' (DESIGN.md) or 'realistic' (the original); F2 switches in game */
    style: 'painterly' as 'painterly' | 'realistic',
    /** painterly look: 'smooth' (full resolution), 'fine' (~540 rows) or 'chunky' (~270 rows, as in DESIGN.md); F3 cycles */
    pixels: 'smooth' as 'smooth' | 'fine' | 'chunky',
    cascadedShadows: true, // sun shadows across the whole visible city (turn off if it runs slow)
    shadowCascades: 3,
    shadowMapSize: 2048,
    shadowDistance: 650, // how far out buildings still cast shadows
    lensFlare: true,
    heatHaze: false, // shimmering air behind the thrusters (costs a whole extra render of the city: off)
    bloom: true, // very bright things (thruster cores, suit lights, the sun) glow
    bloomStrength: 0.7,
    bloomRadius: 0.45,
    bloomThreshold: 2.6, // only light brighter than this blooms: the reactor, eyes and thruster cores
    ao: true, // ambient occlusion: soft contact shadows in corners and under things
    aoIntensity: 0.85,
    filmLook: true, // vignette, lens fringing, colour grading, film grain
    reflections: true, // glass, sea and armor reflect the city (a camera-following probe)
    reflectionSize: 256,
    showHydraulics: false, // visible pistons at the knees, ankles, elbows, neck and air brakes
  },
  city: {
    seed: 1337,
    blocksPerSide: 30,
    blockSize: 46,
    streetWidth: 18,
    sidewalk: 3,
    alley: 3,
    downtownMaxHeight: 190,
    edgeMaxHeight: 26,
    parkChance: 0.04,
    pedestriansPerBlock: 6,
    curbHeight: 0.15, // sidewalks stand this far above the road
    waterfront: 60, // park and promenade between the last street and the sea
  },
};

export type Config = typeof CONFIG;

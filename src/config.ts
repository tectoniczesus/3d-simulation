import { PHONE } from './core/Phone';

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
    skidSpeed: 8, // stopping or turning back from faster than this on foot, he skids...
    skidDecel: 34, // ...slowing down this fast (m/s^2)
    airAccel: 16,
    airControlSpeed: 14, // air control can't push you faster than this
    airDrag: 0.0099, // quadratic drag -> ~55 m/s terminal velocity
    momentumFriction: 14, // how fast speed above sprint speed fades on the ground
    vaultHeight: 1.4, // small ledges up to this height are hopped over instead of climbed
    hopClearance: 0.2, // a hop peaks this far above the ledge
    hopMinSpeed: 3, // and always carries you at least this fast onto it
    stepDown: 0.35, // walking off a drop this small keeps your feet on the ground (curbs)
    maxMoveStep: 0.3, // the body never moves further than this between collision checks (no tunnelling)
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
    strafeAccel: 20, // A/D in flight
    verticalAccel: 20, // Space / C in flight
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
    alignCoef: 0.145, // lift: how fast (rad/s per m/s) your velocity swings toward where the body points
    alignMax: 7,
    inducedDrag: 1.5, // speed lost when flying at an angle to your motion (turning costs energy)
    turnRateLow: 3.5, // rad/s the body can turn at low speed
    turnRateHigh: 1.6, // ...and at top boost speed
    yankFactor: 1.5, // above ~60 m/s, whipping the aim far off course (past yankAngle) turns the body
    yankAngle: 1.05, // faster than lift can follow: that's how you stall (~60 degrees)
    // banked turns: above bankSpeed, the turning force comes from lift tilted by your bank,
    // so you have to roll into a turn before it bites. Steeper bank = sharper turn.
    bankSpeed: 30, // below this you can turn flat (thruster vectoring)
    bankMax: 1.4, // ~80 degrees
    rollRate: 5.2, // rad/s the heavy suit can roll
    flatTurnG: 1.3, // sideways pull (in g) without banking
    maxTurnG: 7.5, // most the suit (and pilot) can pull, in g; also caps pull-ups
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
    crashSpeed: 48, // hitting something harder than this while powered = ragdoll...
    crashGraze: 0.6, // ...if more than this share of your speed goes into it (0.6 = steeper than 37 degrees)...
    crashHardSpeed: 85, // ...or if it goes in this hard at any angle
    bounce: 0.35,
    scrapeFriction: 0.35, // speed along a surface lost per m/s pressed into it (grazes scrape)
    scrapeSpeed: 25, // only scrape above this speed; slower contact slides freely
    heroLandingCancel: 0.3, // after this long in a hero landing, WASD runs out of it
    heroLandingSpeed: 7, // powered landings harder than this get the hero landing
    heroLandingTime: 0.55,
    fistSpeed: 13, // ...from this fall speed on with a fist to the ground, softer ones in a crouch
    slideSpeed: 8, // coming in with more speed than this along the ground, he slides out of it
    shakeTime: 1.0, // thrown by a blast, it takes this long to get steady again (s)...
    shakePush: 22, // ...in full from a push this strong (m/s)
  },

  repulsor: {
    chargeTime: 1.0, // hold the button this long for a full-power blast
    cooldown: 0.15,
    range: 400,
    recoil: 14, // m/s pushed backwards at full power (a tap is ~35% of that)
    blastRadius: 7, // blasts this close to you push you away (repulsor jumps!)
    blastImpulse: 26,
    // aim assist: a shot this near a drone (rad off the crosshair) goes for it...
    assistCone: 0.055,
    assistRange: 200,
    assistPull: 1.3, // ...and while you hold the button the view swings after it this fast (1/s)
  },

  // things that break when you hit them (see physics/Wreckage.ts)
  impact: {
    heroMass: 200, // the suit and whoever is in it (kg)
    carSpeed: 11, // running into a car faster than this wrecks it (m/s)
    roofSpeed: 13, // ...or coming down on its roof
    poleSpeed: 9, // running into a traffic light or a street lamp
    poleMass: 125, // a pole gives way before all of it moves: it stops you like this much (kg)
    tearForce: 13, // hits up to this only dent a car; harder ones tear pieces off, further and further round
    blastForce: 62, // a full repulsor shot wrecks a car like a hit at this speed...
    blastPush: 13000, // ...and shoves it this much (kg m/s)
    maxPieces: 170, // more than this lying about: the oldest shrink away
    liveWire: 7, // a broken light spits sparks this long (s)
    mendAfter: 40, // broken things are mended after this long...
    forgetDistance: 330, // ...once you are this far away
  },

  // fighting with your own hands (see combat/Moves.ts)
  moves: {
    grab: {
      reach: 11, // how far away you can pull a car (or a broken drone) to you (m)
      time: 0.32, // seconds until it is in your hands
      heavy: 0.78, // you fly at this share of your speed with a car in your hands
      speed: 85, // how fast a car leaves your hands (m/s); a bus is slower
      damage: 110, // a car in the face: more than a drone has
      blast: 7.5, // what it hits blows up: hurts this far round (m)...
      blastDamage: 60, // ...this much next to it
    },
    slam: {
      speed: 105, // the dive (m/s)
      accel: 330,
      minHeight: 5, // no dive from lower than this (m)
      radius: 27, // the shock wave reaches this far...
      damage: 85, // ...hurts drones this much right beside you...
      push: 34, // ...and throws them this fast (m/s)
      cooldown: 2.2,
    },
    windUp: 0.14, // a throw swings back this long first (s)
  },

  // plates torn off the armor (see player/SuitDamage.ts)
  armor: {
    plateHealth: 0.4, // about this much damage (1 = a crash at ~80 m/s) tears a plate off
    maxLoose: 200, // more shards than this about: the oldest vanish
    repairStill: 0.09, // damage mended per second standing still...
    repairMoving: 0.008, // ...on the move...
    repairCalm: 0.03, // ...and on the move once nothing has hit you for calmAfter seconds
    calmAfter: 8,
  },

  // rockets, the same for you and the drones (see combat/)
  rockets: {
    rack: 6, // tubes: three on each shoulder
    reloadTime: 3, // seconds to make one new rocket
    salvoGap: 0.12,
    deployTime: 0.22, // the launchers swing up this fast
    lockRange: 260,
    lockCone: 0.32, // rad off the crosshair within which a target is picked up...
    keepCone: 0.75, // ...and kept
    lockTime: 0.9, // seconds to lock
    loseTime: 1.0, // out of sight this long: lock lost
    eject: 16, // m/s out of the tube, before the motor lights
    ignite: 0.14,
    settle: 14, // m/s^2: faster than that when fired, it slows down to it
    wander: 0.065, // guidance error: metres off per m/s the target flies at...
    maxWander: 4.5, // ...up to this
    // how many of all rockets fired at someone, yours and theirs, really go for him (0..1);
    // the others chase him too, but fly past
    // (theirs wobble more, so more of them have to set out for you: about 4 in 100 hit, either way)
    accuracy: { yours: 0.042, theirs: 0.09 },
    pastBy: [5, 14], // that far outside their blast (m)
    // between buildings the seeker takes a wall for its target:
    cityMiss: [0.4, 0.8], // chance of that, hovering and at 30 m/s or more
    cityLook: 110, // decided this close to the target (m)
    // your own rockets are better than theirs: times the turn rate, the guidance error, the
    // chance to take a wall for the target, and the chance to fall for flares
    yours: { turn: 2.5, wander: 0.1, city: 0.5, flares: 0.25 },
    losesSight: 0.15, // hidden behind something this long (s): it has lost you
    life: 7.5,
    fuse: 2.0, // goes off this close to its target (m)
    knockOut: 0.8, // blasts this strong knock you out cold...
    knockRest: 9, // ...but not again for this long (s)
    /**
     * The kinds (Z changes): tubes used per press, rockets out of each, m/s, how hard it turns
     * (rad/s), damage of a direct hit, blast radius (m) and push (m/s), how strong the blast
     * looks and breaks things, how big it is, seconds until the next press.
     */
    kinds: {
      // just faster than you flat out (~126), so you see them fly beside you; turn harder and it misses
      homing: { tubes: 2, each: 1, speed: 131, accel: 150, turn: 1.3, wander: 1, damage: 45, radius: 8.5, push: 26, power: 1, size: 1, rest: 0.8 },
      // small ones, shared out among whoever is in front of you
      swarm: { tubes: 2, each: 4, speed: 122, accel: 170, turn: 2.1, wander: 1.4, damage: 12, radius: 4.5, push: 8, power: 0.4, size: 0.6, rest: 0.9 },
      // one, out of three tubes: slow and clumsy, but stay away from where it lands
      heavy: { tubes: 3, each: 1, speed: 92, accel: 70, turn: 0.8, wander: 0.5, damage: 130, radius: 20, push: 44, power: 2, size: 2.2, rest: 1.6 },
      // straight ahead of where they are going, too quick for flares
      dart: { tubes: 1, each: 1, speed: 420, accel: 3000, turn: 0, wander: 0, damage: 50, radius: 3.5, push: 16, power: 0.55, size: 0.85, rest: 0.45 },
      // opens up on the way and scatters bomblets
      cluster: { tubes: 2, each: 1, speed: 115, accel: 130, turn: 1.1, wander: 0.6, damage: 30, radius: 7, push: 18, power: 0.8, size: 1.4, rest: 1.2 },
      bomblet: { tubes: 0, each: 1, speed: 0, accel: 0, turn: 0, wander: 0, damage: 26, radius: 8, push: 14, power: 0.5, size: 0.55, rest: 0 },
    },
    opensAt: 34, // a cluster rocket opens this far from its target (m)...
    bomblets: 10,
    scatter: 20, // ...and throws them apart this fast (m/s)
  },
  // hand weapons besides the repulsor, picked with 1-4 or the mouse wheel (see combat/Arms.ts)
  arms: {
    cannon: {
      rate: 12, // rounds per second
      heatTime: 3.2, // firing this long overheats it...
      coolTime: 1.6, // ...and it takes this long to cool right down
      range: 300,
      spread: 0.009, // rad
      recoil: 0.25,
      damage: 4, // drone health per round
      fade: [70, 260], // full damage up to here, a third out here (m)
    },
    beam: {
      lasts: 2.4, // seconds from full to empty...
      fillTime: 3.8, // ...and back
      range: 170,
      tick: 0.06, // burns this often (s)
      damage: 62, // drone health per second
    },
    shock: {
      charges: 3,
      reloadTime: 4.5,
      speed: 80,
      gravity: 16,
      time: 2.4, // goes off by itself after this long...
      fuse: 5, // ...or this close to an enemy (m)
      radius: 17,
      damage: 25,
      stun: 2.6, // drones hit by it stay down this long (s)
    },
  },
  // "lighting rockets": burning decoys that lead rockets astray
  flares: {
    charges: 3,
    reloadTime: 5, // seconds to make one new charge
    perCharge: 8,
    cooldown: 0.4,
    burn: 3.2,
    range: 240, // rockets this close to them are drawn off...
    chance: 0.9, // ...this often
  },

  // enemy drones: empty suits that fly and fight like you do. Unlike you, they can be destroyed.
  bots: {
    count: 4,
    /** 1 easy, 2 normal, 3 hard, 4 very hard, 5 ace (see LEVELS in combat/Bot.ts) */
    level: 4,
    health: 100,
    fury: 0.8, // how hard their hits are on your armor (1 = as hard as yours are on theirs)
    rivals: false as boolean, // true: they fight each other as well; false: they are all after you
    stray: 0.4, // how hard they hit each other by accident (1 = as hard as you hit them)...
    feud: 0.6, // ...and when they are rivals
    grudge: 0.45, // how often one turns on whoever just hit it
    foeTime: [6, 13], // they stay after the same one this long before they look round again (s)
    // drawn bigger than you, and bigger still far away, so you can see them (hits count at that size)
    size: 1.6,
    farSize: 6.5,
    speed: 1.45, // this much faster than you, except at full boost (the same for both)
    respawn: 12, // a new one flies in this long after one is destroyed (s)
    spawnDistance: 330,
    // what takes how much of that health
    shotDamage: 32, // a fully charged repulsor hit (a tap is about a third of it)...
    shotRange: [60, 240], // ...at full strength up to here, fading to a quarter out here (m)
    rocketDamage: 45, // a direct rocket hit
    ramDamage: 0.7, // per m/s when you fly into one
    crashDamage: 0.35, // per m/s when one flies into a wall
  },

  ragdoll: {
    brace: 0.05, // knocked out but alive, he still tucks in to protect himself, this firmly
    iterations: 8,
    friction: 0.25,
    bounce: 0.25,
    spin: 4, // random tumble when the ragdoll starts
    settleSpeed: 1.2,
    getUpDelay: 0.6, // seconds before Space can get you up
    settleHint: 1.0, // show "press Space" after lying still this long
    hinge: 0.5, // how firmly knees and elbows are pushed back the right way each solver pass
    maxMoveStep: 0.3, // joints never move further than this between collision checks
    restDamping: 0.08, // extra speed lost per step when nearly still, so it doesn't shiver
    sleepAfter: 2, // seconds of lying still before it stops simulating
  },

  // the hero's body animation (nothing here changes where you go)
  motion: {
    cadenceWalk: 1.8, // footsteps per second when creeping...
    cadenceRun: 3.0, // ...at walking speed (7 m/s)...
    cadenceSprint: 4.2, // ...and flat out
    stanceLength: 0.64, // furthest the ground moves under a planted boot (m)
    stanceShare: 0.62, // most of a stride a boot stays down (slow walking)
    footApart: 0.13, // boots this far either side of the centre line
    idleStagger: 0.06, // standing: left boot this far ahead, right as far back
    sideApart: 0.05, // extra room between the boots when side-stepping...
    sideShorten: 0.05, // ...which also takes this much shorter steps
    hipTwist: 1.45, // shooting on the move, the hips turn this far (rad) toward where you're going
    liftWalk: 0.13, // how high the swinging boot comes up walking (sprinting: see SPRINT_STEP)
    stepTime: 0.17, // a settling or turning step while standing takes this long
    stepTrigger: 0.11, // standing: step when a boot is this far from where it belongs
    leanPerAccel: 0.0034, // body lean (rad) per m/s^2 of speeding up, stopping or turning
    leanMax: 0.32,
    leanRate: 9, // how quickly the lean follows
    sprintLean: 0.2, // steady forward lean at full sprint
    landDipPerSpeed: 0.022, // hips sink this much (m) per m/s of touchdown speed
    landDipMax: 0.32,
    kneeSpring: 14, // how quickly the knees give and recover (1/s)
    stepSmooth: 14, // how quickly the body catches up after a curb (1/s)
    legBlendTime: 0.12, // after a touchdown, the legs take this long to find the ground
    runCrouch: 0, // hips this much lower at a full sprint (m)
    stepBounce: 0.03, // hips rise and fall this much with each step (m)...
    sprintBounce: 0.06, // ...and in the long bounds of a sprint
    heroDipMin: 0.2, // hero landing crouch depth: at least this...
    heroDipMax: 0.45, // ...at most this
    takeoffDip: 0.24, // crouch before the push off the ground (m)
    takeoffTime: 0.3, // crouch + push takes this long; you lift off at once
    getUpTime: 0.75, // rising from a ragdoll takes this long
  },





  camera: {
    distance: 6,
    // (the view widens with speed, which makes him smaller: it moves in to make up for that)
    closerPerSpeed: 0.012,
    minDistance: 4.8,
    maxTrail: 1.5, // at speed the view falls behind by at most this much on top (m)
    targetHeight: 1.9,
    shoulderOffset: 0.9,
    // (a wide view makes everything far away tiny)
    fov: 74,
    fovPerSpeed: 0.3,
    maxFov: 100,
    fightFov: 84, // never wider than this with a drone about, so you can see it
    sensitivity: 0.0022,
    follow: 30, // how tightly the camera follows you (1/s)
    stepEase: 12, // how quickly a sudden step up or down is smoothed out (1/s)
    pullOutRate: 6, // after something passes in front, ease back out this fast (1/s)
  },

  graphics: {
    /** 'smooth' (full resolution), 'fine' (~540 rows) or 'chunky' (~270 rows, as in DESIGN.md); F3 cycles */
    pixels: 'smooth' as 'smooth' | 'fine' | 'chunky',
    cascadedShadows: true, // sun shadows across the whole visible city (turn off if it runs slow)
    shadowSplits: [18, 70, 230], // each shadow map reaches this far (m), the last one all the way out
    shadowMapSize: 2048,
    shadowDistance: 650, // how far out buildings still cast shadows
    heatHaze: false, // shimmering air behind the thrusters (costs a whole extra render of the city: off)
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

// phones: the same game, with less to draw
if (PHONE) {
  const G = CONFIG.graphics;
  G.pixels = 'smooth';
  G.shadowSplits = [22, 130];
  G.shadowMapSize = 1024;
  G.shadowDistance = 420;
  CONFIG.city.pedestriansPerBlock = 3;
  CONFIG.bots.count = 3;
}

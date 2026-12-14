import * as THREE from 'three';
import { Sky } from 'three/addons/objects/Sky.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { buildCondensation } from './ascent';
import { hermite, monotoneKeys } from './curves';
import { CYBERTRUCK_LENGTH, type Cybertruck } from './cybertruck';
import { BELLY_S, BURN, CATCH_BASE_Y, newShipPose, PATH_FROM, shipPose, shipTrack } from './landing';
import { buildFrost, createLaunchFx, DOWNRANGE, flightPath, type FxState } from './launchfx';
import { CloudBlur } from './cloudblur';
import { Puffs, puffTexture } from './puffs';
import { buildBuildSite } from './factory';
import {
  BEACH_TRACK,
  buildClouds,
  buildCoast,
  buildFlats,
  buildPadInfrastructure,
  buildRoadside,
  buildHorizon,
  buildVariety,
  coastHeight,
  fbm,
  HIGHWAY,
} from './scenery';
import {
  applyPadState,
  BOOSTER_H,
  buildMount,
  buildPlume,
  FLAME_LAYER,
  buildShipFlames,
  buildStack,
  buildTower,
  catchPose,
  MOUNT_H,
  padSequence,
  R,
  SHIP_H,
  SHIP_LIFT_PIN_Y,
  SHIP_QD_PHI,
  SHIP_QD_Y,
  shipRig,
  STACK_H,
  STACK_YAW,
  STACKING_PHASES,
  TILE_EDGE,
  TOWER_OFFSET,
} from './starship';

/**
 * `intro` is the opening's progress in [0, 1]; `introDone` turns true once it has finished playing. `t` is the
 * launch clock; `mt` the mission time to show, which jumps ahead in the fast-forward to the ship's return.
 * `ret` is the return: `lapse` the fast-forward's progress, `b` seconds from the landing burn, `engines` lit
 * sea-level engines, `caught` once the ship hangs in the arms. `heardPower` (0–1) and `heardDist` (m) are the
 * engines as the beach hears them now: the burn when the arriving sound left the ship, and how far it had to travel.
 */
export type Hud = {
  phase: 'idle' | 'countdown' | 'flight';
  t: number;
  mt: number;
  alt: number;
  vel: number;
  tracking: boolean;
  intro: number;
  introDone: boolean;
  ret: { lapse: number; b: number; engines: number; caught: boolean; heardPower: number; heardDist: number } | null;
};

/**
 * The opening, in seconds. Shots at road speed, with the truck relocated only while it is out of frame:
 * - 0 → `skyward`: wide shot of the build site from across Highway 4 as the truck drives past and out of frame;
 *   from `tiltUp` the camera tilts up into the sky.
 * - `skyward`: camera and truck relocate to the pads while the view is all sky.
 * - `skyward` → `padPass`: tilt down the stack to a low close-up of the truck on the road below it.
 * - `padPass` → `glide`: tracking the truck past the pads.
 * - `glide` → `settle`: the camera lets the truck go and glides around the stack to the beach vantage.
 * - `beach`: the truck, relocated out of frame, rolls up the beach and stops on its spot at `total`.
 */
export const INTRO = { tiltUp: 12.5, swap: 15, padPass: 18, stack: 22, glide: 30.5, beach: 30.6, settle: 35.2, total: 38 };
/** Chapter starts for the intro controls, in seconds. */
export const CHAPTERS = { site: 0, pad: INTRO.swap - 0.6, beach: INTRO.glide - 0.5 } as const;
export type Chapter = keyof typeof CHAPTERS;
// Lift while the truck passes and finish releasing at the end of the stacking hold; the arms then
// ride slowly back down the tower during the glide.
const LIFT_S = 19;
const RELEASE_S = 30;
const WINDOW_S = (RELEASE_S - LIFT_S) / (STACKING_PHASES.park - STACKING_PHASES.lift);
const WINDOW_START = LIFT_S - STACKING_PHASES.lift * WINDOW_S;
export const STACKING_WINDOW: [number, number] = [WINDOW_START / INTRO.total, (WINDOW_START + WINDOW_S) / INTRO.total];

// World units are meters. Launch mount at the origin, +x east toward the Gulf, +z south toward Highway 4.
// The camera stands on Boca Chica Beach looking west-southwest, so the build site lines up behind the pads.
const CAMERA_POS = new THREE.Vector3(480, 2.4, -60);
const LOOK_AT = new THREE.Vector3(0, 36, 0);
const SPEED_OF_SOUND = 343;
const IGNITION = -2.5;
// A second, fixed tracking mount up the beach, looking south across the flight path.
const NORTH_BEACH = new THREE.Vector3(360, 4, -1800);
const TRACK_IN = [11, 12] as const;
const TRACK_OUT = [32, 33] as const;
const TRACK_FILL = 0.49;
const FOCUS_SOFTNESS = 0.7; // CSS pixels at a 900px frame height
/**
 * The ascent hands over to the ship's return in four beats, on the launch clock: from RETURN_FROM the camera
 * lets the rocket go and comes back down to rest on the pad at PAD_REST; after a held beat, over LAPSE time
 * eases up to a few hundred times normal (the clouds drift in and change, the chopsticks rise) and back down;
 * a beat later, over PICKUP, the camera rises to find the ship
 * already falling belly-first, BELLY_S before its landing burn. The burn starts at mission time BURN_MT, as on
 * Flight 12 (T+01:05:06); Flight 15's timeline isn't published yet.
 */
const RETURN_FROM = 31;
const PAD_REST = 35.5;
const LAPSE: [number, number] = [36.6, 46.6];
const PICKUP: [number, number] = [47.6, 50.3];
const BURN_MT = 3906;
const LAPSE_SKIP = BURN_MT - BELLY_S - PICKUP[1];
const warp = (lt: number) => THREE.MathUtils.smootherstep(lt, LAPSE[0], LAPSE[1]);
const missionTime = (lt: number) => lt + LAPSE_SKIP * warp(lt);
/** Mission seconds the ascent's vapor keeps being laid, and after which the stack is gone from view. */
const FX_ASCENT_END = 36;
const STACK_GONE = 60;
/** Held lens zoom (fraction of the settled field of view) while tracking the high ship. */
const ZOOM_TRACK = 0.25;
/** Push-in on the catch pins meeting the rails. */
const ZOOM_PINS = 0.13;
/** Seconds the push-in takes; until it starts the whole ship and its flames stay in frame. */
const PIN_PUSH = 2.2;
/** Seconds from the landing burn when the view is back to the settled frame and Replay is offered. */
const RETURN_SETTLED = BURN.contact + 8.4;
/**
 * The descent's vapor trail: laid from WAKE_FROM (fading in, so its oldest end dissolves to nothing) and on, live
 * behind the ship, until it fades out by WAKE_END at the flip (s from the burn), in WAKE_STEP slices.
 */
const WAKE_FROM = -70;
const WAKE_END = BURN.flip;
const WAKE_STEP = 0.25;
const wakeA = new THREE.Vector3();
const wakeC = new THREE.Vector3();

function roadTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  const img = ctx.createImageData(512, 64);
  for (let i = 0; i < 512 * 64; i++) {
    const v = 52 + Math.random() * 18;
    img.data.set([v, v, v + 2, 255], i * 4);
  }
  ctx.putImageData(img, 0, 0);
  ctx.fillStyle = '#d8d8d2';
  ctx.fillRect(0, 3, 512, 2);
  ctx.fillRect(0, 59, 512, 2);
  ctx.fillStyle = '#d9a72c';
  ctx.fillRect(0, 31, 256, 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  return tex;
}

/** Flat strip along a curve; u runs along it in 24 m texture repeats. */
function roadRibbon(curve: THREE.Curve<THREE.Vector3>, width: number) {
  const pts = curve.getSpacedPoints(Math.ceil(curve.getLength() / 6));
  const pos: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  let along = 0;
  pts.forEach((p, i) => {
    const a = pts[Math.max(0, i - 1)];
    const b = pts[Math.min(pts.length - 1, i + 1)];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const l = Math.hypot(dx, dz);
    if (i > 0) along += p.distanceTo(pts[i - 1]);
    const ox = (-dz / l) * width * 0.5;
    const oz = (dx / l) * width * 0.5;
    pos.push(p.x - ox, 0, p.z - oz, p.x + ox, 0, p.z + oz);
    uv.push(along / 24, 1, along / 24, 0);
    if (i > 0) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

export function createHeroScene(canvas: HTMLCanvasElement, truck: Cybertruck, onHud: (h: Hud) => void) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  const lowPower = Math.min(window.innerWidth, window.innerHeight) < 700 || matchMedia('(pointer: coarse)').matches;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, lowPower ? 1.5 : 1.75));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.62;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.5, 30000);

  // Golden hour: the sun 5° up in the east-southeast, behind the beach and over the camera's left
  // shoulder, so everything the camera faces is lit warm and side-on with long shadows.
  const sunDir = new THREE.Vector3().setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - 5.5), THREE.MathUtils.degToRad(67));
  const SKY = { turbidity: 9, rayleigh: 3.1, mieCoefficient: 0.008, mieDirectionalG: 0.88 };
  /** Sky dome and cirrus: drawn first, on their own, with the clouds over them. */
  const SKY_LAYER = 6;
  const sky = new Sky();
  sky.scale.setScalar(20000);
  const u = sky.material.uniforms;
  for (const [k, v] of Object.entries(SKY)) u[k].value = v;
  u.sunPosition.value.copy(sunDir);
  // The built-in sky clouds smear into a grey wall when the camera tilts up; puffs and cirrus replace them.
  u.cloudCoverage.value = 0;
  // The sky and the clouds draw in a pass of their own behind everything else (see `present`).
  sky.layers.set(SKY_LAYER);
  scene.add(sky);

  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  const envSky = new Sky();
  envSky.scale.setScalar(1000);
  for (const [k, v] of Object.entries(SKY)) envSky.material.uniforms[k].value = v;
  envSky.material.uniforms.sunPosition.value.copy(sunDir);
  envSky.material.uniforms.cloudCoverage.value = 0;
  envScene.add(envSky);
  const envGround = new THREE.Mesh(new THREE.CircleGeometry(900, 32), new THREE.MeshBasicMaterial({ color: 0x8f7356 }));
  envGround.rotation.x = -Math.PI / 2;
  envGround.position.y = -2;
  envScene.add(envGround);
  const env = pmrem.fromScene(envScene, 0.02).texture;
  scene.environment = env;
  const hazeColor = new THREE.Color(0xc9a788);
  scene.fog = new THREE.FogExp2(hazeColor, 0.000115);

  const sun = new THREE.DirectionalLight(0xffb878, 3.3);
  sun.position.copy(sunDir).multiplyScalar(400).add(CAMERA_POS);
  scene.add(sun);
  scene.add(new THREE.HemisphereLight(0x9fb2d4, 0x7a5a3c, 0.66));
  const horizon = buildHorizon(sunDir, hazeColor);
  scene.add(horizon.group);

  scene.add(buildFlats());
  scene.add(buildCoast(CAMERA_POS.z));
  scene.add(buildVariety(CAMERA_POS.z, lowPower));
  scene.add(buildPadInfrastructure());
  scene.add(buildBuildSite({ glow: 0.35 }));
  scene.add(buildRoadside(lowPower));
  const clouds = buildClouds(lowPower, sunDir);
  clouds.mesh.layers.set(SKY_LAYER);
  scene.add(clouds.mesh);

  // Highway 4 runs from the build site east past the pads and ends at the beach.
  const road = new THREE.Mesh(roadRibbon(HIGHWAY, 7.4), new THREE.MeshStandardMaterial({ map: roadTexture(), roughness: 0.9 }));
  road.position.y = 0.04;
  road.receiveShadow = true;
  scene.add(road);

  // The truck is parked on the hard sand of Boca Chica Beach, broadside to the camera.
  const fwd = LOOK_AT.clone().sub(CAMERA_POS).setY(0).normalize();
  const right = new THREE.Vector3(-fwd.z, 0, fwd.x);
  const truckHome = CAMERA_POS.clone().addScaledVector(fwd, 46).addScaledVector(right, 3.5).setY(0.01);

  // Pad 2: the tower stands south of the mount, arms reaching north toward the stack.
  scene.add(buildMount(null));
  const tower = buildTower(null);
  tower.group.position.set(0, 0, TOWER_OFFSET);
  tower.group.rotation.y = Math.PI / 2;
  scene.add(tower.group);

  // Pad 1, a few hundred meters north.
  const pad1 = new THREE.Group();
  pad1.add(buildMount(null));
  const tower1 = buildTower(null);
  tower1.group.position.set(0, 0, TOWER_OFFSET);
  tower1.group.rotation.y = Math.PI / 2;
  pad1.add(tower1.group);
  pad1.position.set(90, 0, -330);
  pad1.rotation.y = 0.3;
  scene.add(pad1);
  applyPadState(padSequence({ introS: 1, introTotal: 1, launchT: null }), tower1, new THREE.Object3D());

  const stack = buildStack(null);
  stack.position.y = MOUNT_H;
  stack.rotation.y = STACK_YAW;
  scene.add(stack);
  const stackYaw = stack.quaternion.clone();
  const pitchAxis = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), DOWNRANGE).normalize();
  const pitchQ = new THREE.Quaternion();
  const pathOffset = new THREE.Vector3();
  /** Puts the stack on its flight path at `alt`, nose along the direction of travel. */
  function placeStack(alt: number) {
    const slope = flightPath(alt, pathOffset);
    stack.position.set(pathOffset.x, MOUNT_H + alt, pathOffset.z);
    stack.quaternion.multiplyQuaternions(pitchQ.setFromAxisAngle(pitchAxis, Math.atan(slope)), stackYaw);
  }

  // The stack is fueled: frost on the tank sections and boil-off venting while it waits. The ship's frost
  // and vents ride on the ship, which the chopsticks carry during the intro.
  const ship = stack.getObjectByName('ship')!;
  stack.add(buildFrost(R, [[3, BOOSTER_H * 0.47], [BOOSTER_H * 0.53, BOOSTER_H * 0.9]]));
  const shipFrost = buildFrost(R, [[4, SHIP_H * 0.36], [SHIP_H * 0.4, SHIP_H * 0.58]], TILE_EDGE);
  ship.add(shipFrost);
  const rig = shipRig(ship);
  const shipFlames = buildShipFlames(rig);
  const shipLight = new THREE.PointLight(0xff9a4a, 0, 0, 2);
  shipLight.position.set(0, -8, 0);
  ship.add(shipLight);
  const pose = newShipPose();
  const heardPose = newShipPose();
  /** Lens zoom while tracking the high ship: narrower the farther it is, so it grows on screen as it comes in. */
  const bellyDist = shipPose(-BELLY_S, newShipPose()).cg.distanceTo(CAMERA_POS);
  const distZoom = (at: THREE.Vector3) => ZOOM_TRACK * (bellyDist / at.distanceTo(CAMERA_POS)) ** 0.6;
  const pinAim = new THREE.Vector3(R + 0.6, CATCH_BASE_Y + SHIP_LIFT_PIN_Y, 0);
  const lapseFrom = new THREE.Vector3();
  const lapseVel = new THREE.Vector3();
  let lapseCaptured = false;
  /** Launch-clock seconds up to which the descent's vapor trail has been laid. */
  let wakeB = -Infinity;
  const burnAt = new THREE.Vector3();
  const burnDir = new THREE.Vector3();
  const ventSpots = [
    [BOOSTER_H * 0.93, -1.82, 1.2], [BOOSTER_H * 0.93, 1.28, 1.2], [BOOSTER_H + SHIP_H * 0.37, -0.22, 1],
    [BOOSTER_H + SHIP_H * 0.62, 2.96, 0.7], [2, -1.12, 1.6], [BOOSTER_H + SHIP_QD_Y, SHIP_QD_PHI, 1.2],
  ].map(([y, a, weight]) => ({
    onShip: y > BOOSTER_H,
    local: new THREE.Vector3(Math.cos(a) * R, y > BOOSTER_H ? y - BOOSTER_H : y, Math.sin(a) * R),
    localDir: new THREE.Vector3(Math.cos(a), -0.15, Math.sin(a)),
    pos: new THREE.Vector3(),
    dir: new THREE.Vector3(),
    weight,
  }));
  const ventWeight = ventSpots.reduce((n, v) => n + v.weight, 0);
  /** Seconds from the landing burn while the return plays, else null. */
  let retB: number | null = null;
  let caught = false;
  function ventRate() {
    // Coming home the burn smoke carries the look; once caught the ship vents its tanks down so crews can approach.
    if (retB !== null) return 30 * THREE.MathUtils.smoothstep(retB, BURN.contact + 0.8, BURN.contact + 2.5);
    if (phase === 'idle') return 22;
    if (t >= IGNITION) return 0;
    return 22 + 60 * THREE.MathUtils.smoothstep(t, -10, IGNITION);
  }

  const plume = buildPlume();
  stack.add(plume.group);
  plume.group.visible = false;
  const condensation = buildCondensation(R, sunDir);
  condensation.mesh.position.y = STACK_H - 23;
  stack.add(condensation.mesh);
  const flameLight = new THREE.PointLight(0xff9a4a, 0, 0, 2);
  flameLight.position.set(0, -6, 0);
  stack.add(flameLight);

  const fx = createLaunchFx(lowPower);
  const puffTex = puffTexture();
  const puffs = new Puffs(fx.max, puffTex, sunDir);
  scene.add(puffs.mesh);
  // Clouds sit behind everything but the sky, so they render on their own, through a blur that melts the
  // inside of each cloud into one body (skipped on low-power devices).
  const cloudPuffs = new Puffs(clouds.count, puffTex, sunDir);
  // The hero's late-afternoon light is warmer than the lab's clear sky: oranger sun, warmer bounce and haze.
  const cu = cloudPuffs.material.uniforms;
  cu.uSunCol.value.setRGB(1.42, 0.78, 0.36);
  cu.uGroundCol.value.setRGB(0.72, 0.52, 0.36);
  cu.uSkyCol.value.setRGB(0.44, 0.5, 0.72);
  cu.uHazeCol.value.setRGB(0.95, 0.72, 0.54);
  const cloudScene = new THREE.Scene();
  cloudScene.add(cloudPuffs.mesh);
  const cloudBlur = lowPower ? null : new CloudBlur(renderer);
  if (cloudBlur) cloudBlur.radius = 10;
  // A single out-of-focus cloud can cover the entire long-lens frame dozens of times.
  // Keep a small target for this shot so neither cut reallocates the full-resolution one.
  const trackingClouds = renderer.extensions.has('EXT_color_buffer_float') ? new CloudBlur(renderer) : null;
  if (trackingClouds) trackingClouds.radius = 4;

  // Bloom on the engine flames only, as a camera overexposes them into soft halos (sunlit steel is nearly as
  // bright, so a brightness threshold can't pick them out). The flames render alone into their own target, are
  // blurred, and the halo is laid over the finished frame. Phones and small screens skip it.
  const BLOOM = { strength: 1.2, radius: 0.6, gain: 0.7 };
  let bloom: EffectComposer | null = null;
  let halo: FullScreenQuad | null = null;
  if (!lowPower) {
    bloom = new EffectComposer(renderer, new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType }));
    bloom.renderToScreen = false;
    const flames = new RenderPass(scene, camera);
    flames.clear = false;
    bloom.addPass(flames);
    bloom.addPass(new UnrealBloomPass(new THREE.Vector2(1, 1), BLOOM.strength, BLOOM.radius, 0));
    halo = new FullScreenQuad(
      new THREE.ShaderMaterial({
        uniforms: { tBloom: { value: bloom.readBuffer.texture }, uGain: { value: BLOOM.gain } },
        vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: /* glsl */ `
          uniform sampler2D tBloom;
          uniform float uGain;
          varying vec2 vUv;
          void main() { gl_FragColor = vec4(1.0 - exp(-texture2D(tBloom, vUv).rgb * uGain), 1.0); }`,
        blending: THREE.AdditiveBlending,
        depthTest: false,
        depthWrite: false,
      }),
    );
  }
  // Opaque things in front of the flames (tower, ground, truck) go into the bloom target as depth only,
  // so a flame hidden behind them doesn't glow through.
  const occluder = new THREE.MeshBasicMaterial({ colorWrite: false });
  const seeThrough: THREE.Object3D[] = [];
  // Only the two handoffs need both views. Save the finished beach exposure, including its
  // bloom, then dissolve it over the live long lens without blending the HTML telemetry.
  const beachFrame = new THREE.FramebufferTexture(1, 1);
  const dissolve = new FullScreenQuad(new THREE.ShaderMaterial({
    uniforms: { frame: { value: beachFrame }, weight: { value: 0 } },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: /* glsl */ `
      uniform sampler2D frame;
      uniform float weight;
      varying vec2 vUv;
      void main() { gl_FragColor = vec4(texture2D(frame, vUv).rgb, weight); }`,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  }));
  function present(tracking: boolean) {
    // The shadow map covers only the truck on the beach, well outside the long lens.
    renderer.shadowMap.autoUpdate = !tracking;
    const view = camera.layers.mask;
    camera.layers.set(SKY_LAYER);
    renderer.render(scene, camera);
    camera.layers.mask = view;
    const autoClearColor = renderer.autoClearColor;
    renderer.autoClearColor = false;
    const blur = tracking ? trackingClouds : cloudBlur;
    if (blur) blur.render(cloudScene, camera);
    else renderer.render(cloudScene, camera);
    renderer.render(scene, camera);
    renderer.autoClearColor = autoClearColor;
    if (!bloom || !halo) return;
    const mask = camera.layers.mask;
    const bg = scene.background;
    scene.background = null;
    renderer.setRenderTarget(bloom.readBuffer);
    renderer.clear();
    // From north beach the engines are already clear of the tower and face the camera.
    if (!tracking) {
      seeThrough.length = 0;
      scene.traverseVisible((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | undefined;
        if (o !== scene && (o.layers.isEnabled(FLAME_LAYER) || (m && !Array.isArray(m) && m.transparent) || o === sky)) seeThrough.push(o);
      });
      for (const o of seeThrough) o.visible = false;
      scene.overrideMaterial = occluder;
      renderer.render(scene, camera);
      scene.overrideMaterial = null;
      for (const o of seeThrough) o.visible = true;
    }
    camera.layers.set(FLAME_LAYER);
    bloom.render();
    camera.layers.mask = mask;
    scene.background = bg;
    renderer.setRenderTarget(null);
    (halo.material as THREE.ShaderMaterial).uniforms.tBloom.value = bloom.readBuffer.texture;
    const auto = renderer.autoClear;
    renderer.autoClear = false;
    halo.render(renderer);
    renderer.autoClear = auto;
  }

  // Soft contact shadow: the low sun throws the real one behind the truck, out of view.
  const contact = document.createElement('canvas');
  contact.width = contact.height = 128;
  const cctx = contact.getContext('2d')!;
  const grad = cctx.createRadialGradient(64, 64, 8, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.75)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  cctx.fillStyle = grad;
  cctx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.Mesh(
    new THREE.PlaneGeometry(CYBERTRUCK_LENGTH * 1.15, 3.1).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(contact), transparent: true, depthWrite: false }),
  );
  contactShadow.position.y = 0.03;
  truck.group.add(contactShadow);
  truck.group.position.copy(truckHome);
  truck.group.rotation.y = 1.15;
  scene.add(truck.group);
  // The low sun only grazes the side the camera sees, so let the steel pick up more of the warm sky.
  truck.group.traverse((o) => {
    const mat = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
    if (mat?.isMeshStandardMaterial && !mat.transparent) mat.envMapIntensity = 1.8;
  });

  // Suspension: the body rides spring-dampers over axles that follow the ground, so the truck rocks
  // over the beach sand. Each axle is one rigid pair that heaves and rolls with its two contacts.
  const BODY_Y = 0.9;
  const TRACK = 1.7;
  const inner = truck.group.children[0];
  const sprung = new THREE.Group();
  sprung.position.y = BODY_Y;
  const unsprung = new THREE.Group();
  unsprung.position.copy(inner.position);
  unsprung.quaternion.copy(inner.quaternion);
  unsprung.scale.copy(inner.scale);
  truck.group.add(sprung, unsprung);
  truck.group.updateMatrixWorld(true);
  for (const w of truck.wheels) unsprung.attach(w);
  sprung.attach(inner);
  truck.group.updateMatrixWorld(true);
  const axles = truck.wheels
    .map((pivot) => ({ pivot, x: truck.group.worldToLocal(pivot.getWorldPosition(new THREE.Vector3())).x, y: pivot.position.y, h: 0, roll: 0 }))
    .sort((a, b) => b.x - a.x);
  const wheelBase = axles.length > 1 ? axles[0].x - axles[axles.length - 1].x : 3.8;
  const ride = { heave: [0, 0], pitch: [0, 0], roll: [0, 0] } as Record<'heave' | 'pitch' | 'roll', [number, number]>;
  const RIDE_K = 70;
  const RIDE_C = 2 * 0.3 * Math.sqrt(RIDE_K);
  let rideTime = -1;
  let rideDist = 0;
  let rideSpeed = 0;
  let rideSettled = true;
  /** Ground under a wheel: firm asphalt on the road, wind-rippled ruts once on the beach sand. */
  const groundBump = (x: number, z: number) =>
    (0.004 + 0.07 * THREE.MathUtils.smoothstep(x, 330, 380)) * ((fbm(x * 0.45, z * 0.45, 3) - 0.5) * 2.2 + 0.35 * Math.sin(x * 1.7 + z * 0.9));
  /**
   * The odd patched seam or heave in the asphalt, keyed to distance along the route: roughly one every 80 m, a
   * gentle hump long enough for the springs to answer. Some span the lane (the nose bobs, then the tail), some
   * catch one side (a little roll).
   */
  const BUMP_CELL = 50;
  const BUMP_LEN = 5;
  const bumpHash = (n: number) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const roadBump = (d: number, side: -1 | 1) => {
    const cell = Math.floor(d / BUMP_CELL);
    const h = bumpHash(cell);
    if (h < 0.4) return 0;
    const at = (cell + 0.15 + 0.7 * bumpHash(cell + 0.37)) * BUMP_CELL;
    const off = d - at;
    if (Math.abs(off) > BUMP_LEN / 2) return 0;
    const which = bumpHash(cell + 0.71);
    if (which > 0.55 && (which > 0.775 ? 1 : -1) !== side) return 0;
    const amp = 0.045 + 0.03 * bumpHash(cell + 0.93);
    return amp * 0.5 * (1 + Math.cos((2 * Math.PI * off) / BUMP_LEN));
  };

  sun.target.position.copy(truckHome);
  scene.add(sun.target);
  sun.position.copy(truckHome).addScaledVector(sunDir, 60);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  // Wide enough for the long golden-hour shadow the truck throws across the sand.
  Object.assign(sun.shadow.camera, { left: -24, right: 24, top: 24, bottom: -24, near: 1, far: 160 });
  sun.shadow.bias = -0.0004;

  const padDistance = Math.hypot(CAMERA_POS.x, CAMERA_POS.z);
  const soundDelay = padDistance / SPEED_OF_SOUND;

  let width = 0;
  let height = 0;
  /** Height the shot is framed for. On desktop the hero can run past the first screen (tall copy, short window);
   * the frame then stays on the first screen and the extra canvas below just continues the view downward. */
  let frameH = 0;
  const screenProbe = document.createElement('div');
  screenProbe.style.cssText = 'position:absolute;top:0;width:0;height:100svh;visibility:hidden;pointer-events:none';
  document.body.append(screenProbe);
  const desktop = matchMedia('(min-width: 901px)');
  function resize() {
    const r = canvas.getBoundingClientRect();
    width = Math.max(1, Math.round(r.width));
    height = Math.max(1, Math.round(r.height));
    frameH = desktop.matches ? Math.min(height, Math.max(1, screenProbe.offsetHeight)) : height;
    renderer.setSize(width, height, false);
    bloom?.setSize(width, height);
    const px = renderer.getDrawingBufferSize(new THREE.Vector2());
    beachFrame.dispose();
    beachFrame.image.width = px.x;
    beachFrame.image.height = px.y;
    cloudBlur?.setSize(px.x, px.y);
    const scale = Math.min(1, (lowPower ? 360 : 600) / Math.max(px.x, px.y));
    trackingClouds?.setSize(Math.ceil(px.x * scale), Math.ceil(px.y * scale));
    const aspect = width / frameH;
    camera.aspect = aspect;
    // Keep roughly 30° of horizontal view on narrow screens so the truck and tower both fit.
    lens.fov = aspect < 1.25 ? THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(16)) / aspect)) : 32;
    lens.offset = aspect > 1.25 ? -0.16 : 0;
    // Keep the truck about half the frame wide in the road shot, whatever the aspect.
    // Portrait screens see a narrow slice; aim between the truck and the stack so both stay in.
    portrait = aspect < 1.25;
    const right = tmpA.subVectors(HOLD_SUBJECT, HOLD_TO).cross(THREE.Object3D.DEFAULT_UP).setY(0).normalize();
    HOLD_AIM.copy(HOLD_SUBJECT).addScaledVector(right, portrait ? 0 : -42);
    trackAim = portrait ? 0.13 : 0;
    trackDist = THREE.MathUtils.clamp(CYBERTRUCK_LENGTH / (Math.tan(THREE.MathUtils.degToRad(19)) * aspect), 9, 28);
    applyLens();
  }

  const PARK_HEADING = 1.15;
  const parkDir = new THREE.Vector3(Math.cos(PARK_HEADING), 0, -Math.sin(PARK_HEADING));
  const lane = HIGHWAY.getSpacedPoints(110).map((p, i, all) => {
    const d = all[Math.min(i + 1, all.length - 1)].clone().sub(all[Math.max(i - 1, 0)]).normalize();
    return p.clone().add(new THREE.Vector3(-d.z, 0, d.x).multiplyScalar(1.8));
  });
  const route = new THREE.CatmullRomCurve3(
    [
      ...lane,
      ...BEACH_TRACK.slice(0, -2).map(([x, z]) => new THREE.Vector3(x, 0, z)),
      truckHome.clone().addScaledVector(parkDir, -46),
      truckHome.clone().addScaledVector(parkDir, -20),
      truckHome.clone(),
    ],
    false,
    'centripetal',
  );
  route.arcLengthDivisions = 6000;
  const routeLength = route.getLength();
  const distanceAtX = (x: number) => {
    let u = 0;
    while (u < 1 && route.getPointAt(u).x < x) u += 1 / 6000;
    return u * routeLength;
  };

  // Truck segments along the route, all at road speed; the jumps between them happen out of frame.
  const SPEED = 27;
  // Up the beach at a sand-driving pace, then an easy stop: cruise, then brake evenly to rest.
  const BEACH_SPEED = 8.5;
  const BEACH_CRUISE = 0.55;
  const BEACH_ROLL = BEACH_SPEED * (INTRO.total - INTRO.beach) * (BEACH_CRUISE + (1 - BEACH_CRUISE) / 2);
  const PAD_STOP = INTRO.stack + 2.5;
  const factoryStart = distanceAtX(-2585);
  const padStart = distanceAtX(110) - SPEED * (INTRO.padPass - INTRO.swap);
  function distanceAt(time: number) {
    if (time < INTRO.swap) return factoryStart + SPEED * time;
    // Parked out of frame once it has driven off past the pad, until the jump to the beach.
    if (time < INTRO.beach) return padStart + SPEED * (Math.min(time, PAD_STOP) - INTRO.swap);
    const T = INTRO.total - INTRO.beach;
    const u = THREE.MathUtils.clamp((time - INTRO.beach) / T, 0, 1);
    const b = Math.max(0, u - BEACH_CRUISE);
    return routeLength - BEACH_ROLL + BEACH_SPEED * T * (u - (b * b) / (2 * (1 - BEACH_CRUISE)));
  }
  const truckAt = (time: number, out: THREE.Vector3) => route.getPointAt(distanceAt(time) / routeLength, out);

  const tangent = new THREE.Vector3();
  const truckPos = new THREE.Vector3();
  const camFrom = new THREE.Vector3();
  const introDir = new THREE.Vector3();
  let trackDist = 10;
  let trackAim = 0;
  let portrait = false;
  let travelled = 0;
  // The rim has six spokes, 60° apart. Past ~30° a frame the eye pairs each spoke with the one behind it and the
  // wheel strobes, stalls or runs backwards, so cap the turn per frame well under that: always visibly rolling forward.
  const WHEEL_STEP_MAX = 0.36;
  let wheelAngle = 0;
  let wheelDist = 0;

  function poseTruck(time: number) {
    travelled = distanceAt(time);
    const u = travelled / routeLength;
    route.getPointAt(u, truckPos);
    route.getTangentAt(u, tangent);
    const half = CYBERTRUCK_LENGTH * 0.4;
    const front = coastHeight(truckPos.x + tangent.x * half, truckPos.z + tangent.z * half);
    const back = coastHeight(truckPos.x - tangent.x * half, truckPos.z - tangent.z * half);
    truckPos.y = 0.01 + (front + back) / 2;
    truck.group.position.copy(truckPos);
    const heading = Math.atan2(-tangent.z, tangent.x);
    truck.group.rotation.set(0, heading, Math.atan2(front - back, half * 2));
    const turn = (travelled - wheelDist) / truck.wheelRadius;
    wheelAngle += Math.sign(turn) * Math.min(Math.abs(turn), WHEEL_STEP_MAX);
    wheelDist = travelled;
    for (const w of truck.wheels) w.rotation.z = wheelAngle;
    suspend(time, heading);
    sun.target.position.copy(truckPos);
    sun.position.copy(truckPos).addScaledVector(sunDir, 60);
  }

  function suspend(time: number, heading: number) {
    const fx = Math.cos(heading);
    const fz = -Math.sin(heading);
    const unit = 1 / unsprung.scale.x;
    const asphalt = 1 - THREE.MathUtils.smoothstep(truckPos.x, 330, 380);
    for (const a of axles) {
      const cx = truckPos.x + fx * a.x;
      const cz = truckPos.z + fz * a.x;
      const d = travelled + a.x;
      // Right of the nose is local +z: (sin, cos) of the heading in world x/z.
      const hl = groundBump(cx + fz * TRACK * 0.5, cz - fx * TRACK * 0.5) + asphalt * roadBump(d, -1);
      const hr = groundBump(cx - fz * TRACK * 0.5, cz + fx * TRACK * 0.5) + asphalt * roadBump(d, 1);
      a.h = (hl + hr) / 2;
      a.roll = Math.atan((hl - hr) / TRACK);
      a.pivot.position.y = a.y + a.h * unit;
      // The unsprung frame is turned half round, so its x axis runs nose to tail.
      a.pivot.rotation.x = -a.roll;
    }
    const front = axles[0];
    const rear = axles[axles.length - 1];
    const dt = time - rideTime;
    const moved = travelled - rideDist;
    const speed = dt > 0 ? moved / dt : 0;
    const target = {
      heave: (front.h + rear.h) / 2,
      // Nose dips under braking.
      pitch: Math.atan((front.h - rear.h) / wheelBase) + THREE.MathUtils.clamp((speed - rideSpeed) / Math.max(dt, 1e-3), -6, 6) * 0.004,
      roll: (front.roll + rear.roll) / 2,
    };
    if (rideTime < 0 || dt <= 0 || dt > 0.25 || Math.abs(moved) > 8) {
      for (const k of ['heave', 'pitch', 'roll'] as const) ride[k] = [target[k], 0];
    } else {
      const n = Math.ceil(dt * 240);
      const h = dt / n;
      for (let i = 0; i < n; i++)
        for (const k of ['heave', 'pitch', 'roll'] as const) {
          const st = ride[k];
          st[1] += (RIDE_K * (target[k] - st[0]) - RIDE_C * st[1]) * h;
          st[0] += st[1] * h;
        }
    }
    rideSettled = Math.abs(ride.heave[1]) + Math.abs(ride.pitch[1]) + Math.abs(ride.roll[1]) < 1e-4 && Math.abs(moved) < 1e-4;
    rideTime = time;
    rideDist = travelled;
    rideSpeed = dt > 0 && dt <= 0.25 ? speed : 0;
    sprung.position.y = BODY_Y + ride.heave[0];
    sprung.rotation.set(ride.roll[0], 0, ride.pitch[0]);
  }

  // Both sides of the sky relocation look exactly this way, with the clouds shifted by the jump.
  const SKY_DIR = new THREE.Vector3(0, Math.tan(THREE.MathUtils.degToRad(80)), -1).normalize();
  const STACK_MID = new THREE.Vector3(0, 95, 0);
  // Stacking hold: east-southeast of the pad, the tower to the left of the stack and the ship stand
  // to its right, so the swing reads across the frame. A slow push in over the whole hold.
  const HOLD_START = INTRO.stack + 3;
  const HOLD_FROM = new THREE.Vector3(198, 22, 154);
  const HOLD_TO = new THREE.Vector3(170, 25, 130);
  const HOLD_SUBJECT = new THREE.Vector3(8, 96, -4);
  const HOLD_AIM = new THREE.Vector3();
  const holdVel = HOLD_TO.clone().sub(HOLD_FROM).divideScalar(INTRO.glide - HOLD_START);
  const tmpA = new THREE.Vector3();
  const tmpB = new THREE.Vector3();
  const tmpC = new THREE.Vector3();
  const cloudShift = new THREE.Vector3();
  const rigPos = new THREE.Vector3();
  const rigVel = new THREE.Vector3();

  /** Side-on dolly beside the truck past the build site, looking square at the buildings. */
  function dollyRig(time: number, at: THREE.Vector3, outPos: THREE.Vector3) {
    const lift = THREE.MathUtils.smoothstep(time, INTRO.tiltUp, INTRO.swap) * 3;
    return outPos.set(at.x + (portrait ? -1.6 : -2.5) + time * 0.12, 2.6 + lift, at.z + (portrait ? 10 : 12));
  }
  const dollyDir = () => tmpC.set(Math.tan(THREE.MathUtils.degToRad(8)), Math.tan(THREE.MathUtils.degToRad(portrait ? 4 : 10)), -1).normalize();

  /** Low tracking rig on the south shoulder, slightly ahead of the truck, so the stack stands behind it. */
  function padRig(time: number, at: THREE.Vector3, outPos: THREE.Vector3, outAim: THREE.Vector3) {
    const D = trackDist;
    const k = THREE.MathUtils.clamp((time - INTRO.swap) / (INTRO.stack - INTRO.swap), 0, 1);
    const crane = THREE.MathUtils.lerp(10, 1.7, descent(time));
    outPos.set(at.x + D * THREE.MathUtils.lerp(0.5, 0.1, k), crane, at.z + D * 1.05);
    outAim.set(at.x - D * trackAim, 1 + D * 0.11, at.z);
  }

  // Through the sky cut the view keeps turning, from the dolly's heading east of north toward the
  // stack just west of north, so it never stands still at the zenith. Both rigs share this
  // direction at the swap itself.
  const UP = new THREE.Vector3(0, 1, 0);
  const SKY_YAW = 0.18;
  const skyDir = (time: number, out: THREE.Vector3) => out.copy(SKY_DIR).applyAxisAngle(UP, SKY_YAW * (time - INTRO.swap));
  /** Starts from rest, peaks a third of the way in, then a long settle: gets up to the sky quickly without a kick. */
  const easeInEarly = (u: number) => 1 - (1 - u) ** 3 * (1 + 3 * u);
  /** Progress of the descent from the sky cut to the truck at padPass: starts from rest, lands softly. */
  function descent(time: number) {
    const u = THREE.MathUtils.clamp((time - INTRO.swap) / (INTRO.padPass - INTRO.swap), 0, 1);
    return 0.5 - 0.5 * Math.cos(Math.PI * u);
  }

  /** Sets camFrom, introDir and cloudShift for the intro moment; returns how far the view has handed over to the vantage. */

  function introCamera(time: number) {
    cloudShift.set(0, 0, 0);
    if (time < INTRO.swap) {
      dollyRig(time, truckPos, camFrom);
      const up = THREE.MathUtils.clamp((time - INTRO.tiltUp) / (INTRO.swap - INTRO.tiltUp), 0, 1);
      introDir.copy(dollyDir()).lerp(skyDir(time, tmpC), easeInEarly(up)).normalize();
      // Carry the sky along so it already sits where the pad camera will see it after the cut.
      dollyRig(INTRO.swap, route.getPointAt((factoryStart + SPEED * INTRO.swap) / routeLength, tmpA), cloudShift);
      padRig(INTRO.swap, truckAt(INTRO.swap, tmpA), tmpB, tmpA);
      cloudShift.sub(tmpB);
      return { camK: 0, lookK: 0 };
    }
    if (time < INTRO.stack) {
      // One eased move down from the sky onto the truck: the crane drop and the turn share `descent`,
      // and the view sweeps past the stack on the way (a quadratic Bezier over directions).
      padRig(time, truckPos, camFrom, tmpB);
      tmpB.sub(camFrom).normalize();
      tmpA.subVectors(STACK_MID, camFrom).normalize();
      const s = descent(time);
      skyDir(time, tmpC).lerp(tmpA, s).normalize();
      tmpA.lerp(tmpB, s).normalize();
      introDir.copy(tmpC).lerp(tmpA, s).normalize();
      return { camK: 0, lookK: 0 };
    }
    if (time < INTRO.glide) {
      if (time < HOLD_START) {
        // Crane up and back off the truck (leaving with the rig's velocity) into the stacking hold.
        // The truck drives on out of frame while the camera turns to the tower.
        padRig(INTRO.stack, truckAt(INTRO.stack, tmpA), rigPos, tmpB);
        const leaving = tmpB.sub(rigPos).normalize();
        padRig(INTRO.stack - 1 / 60, truckAt(INTRO.stack - 1 / 60, tmpA), rigVel, tmpA);
        rigVel.subVectors(rigPos, rigVel).multiplyScalar(60);
        const T = HOLD_START - INTRO.stack;
        const u = (time - INTRO.stack) / T;
        hermite(camFrom, rigPos, rigVel, HOLD_FROM, holdVel, T, u);
        introDir.subVectors(HOLD_AIM, camFrom).normalize();
        introDir.copy(leaving.lerp(introDir, easeInOut(u))).normalize();
      } else {
        camFrom.copy(HOLD_FROM).addScaledVector(holdVel, time - HOLD_START);
        introDir.subVectors(HOLD_AIM, camFrom).normalize();
      }
      return { camK: 0, lookK: 0 };
    }
    // Glide from the hold (leaving with its push) up and around to the vantage.
    const T = INTRO.settle - INTRO.glide;
    const u = THREE.MathUtils.clamp((time - INTRO.glide) / T, 0, 1);
    hermite(camFrom, HOLD_TO, holdVel, CAMERA_POS, tmpA.set(0, 0, 0), T, u);
    camFrom.y += 10 * Math.sin(Math.PI * u) ** 2;
    introDir.subVectors(HOLD_AIM, HOLD_TO).normalize();
    return {
      camK: THREE.MathUtils.smoothstep(time, INTRO.settle - 0.8, INTRO.total),
      lookK: easeInOut(THREE.MathUtils.clamp((time - INTRO.glide) / (INTRO.settle - 0.6 - INTRO.glide), 0, 1)),
    };
  }

  /** Lens for the intro moment: wide past the buildings and through the sky, long on the pad. */
  function introFov(time: number) {
    const wide = portrait ? 70 : 50;
    const hold = portrait ? 46 : 34;
    return monotoneKeys([0, INTRO.padPass - 1.5, INTRO.padPass + 0.5, INTRO.stack, HOLD_START], [wide, wide, 38, 38, hold], time);
  }
  let fovNow = 38;

  const lens = { fov: 32, offset: 0 };
  let lensK = 0;
  /** Long-lens zoom as a fraction of the field of view. */
  let lensZoom = 1;
  function applyLens() {
    camera.fov = THREE.MathUtils.lerp(fovNow, lens.fov, lensK) * lensZoom;
    const off = lens.offset;
    if (off !== 0 || frameH !== height) camera.setViewOffset(width, frameH, width * off, 0, width, height);
    else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }
  const easeInOut = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);

  let phase: Hud['phase'] = 'idle';
  let t = 0;
  let introT = 0;
  let introHold: number | null = null;
  /** Clock time the intro (re)started at; chapter jumps move it. */
  let introStart = 0;
  /** Seconds over which playback speed eases up from standstill when the intro starts from the top. */
  let introRamp = 0;
  const INTRO_RAMP = 3.5;
  /** Intro seconds reached at clock time `now`; the ramp costs INTRO_RAMP / 2 so later timings keep their spacing. */
  function introElapsed(now: number) {
    const e = now - introStart;
    if (introRamp <= 0) return e;
    if (e >= introRamp) return e - introRamp / 2;
    const u = Math.max(0, e) / introRamp;
    return introRamp * (u * u * u - (u * u * u * u) / 2);
  }
  let launchHeld = false;
  let pointerX = 0;
  let pointerY = 0;
  /** Mouse parallax at the settled view, eased toward the pointer so the camera trails it by ~0.7 s. */
  const parallax = { x: 0, y: 0 };
  const PARALLAX = { side: 3.6, rise: 1.3, yaw: 0.03, pitch: 0.02, lag: 0.7 };
  const viewRight = new THREE.Vector3();
  const look = LOOK_AT.clone();
  const lookVel = new THREE.Vector3();
  const lookNow = new THREE.Vector3();
  const lookDirA = new THREE.Vector3();
  const lookDirB = new THREE.Vector3();
  const camBase = new THREE.Vector3();
  const clock = new THREE.Clock();

  /** Aim height: low at rest so the parked truck clears the HUD, then riding with the climbing stack. */
  function lookHeight(alt: number) {
    return LOOK_AT.y + alt + THREE.MathUtils.smoothstep(alt, 0, 250) * (MOUNT_H + STACK_H * 0.35 - LOOK_AT.y);
  }

  const ease = THREE.MathUtils.smootherstep;
  const pulse = (x: number, centre: number, width: number) => Math.exp(-(((x - centre) / width) ** 2));
  const trackAxis = new THREE.Vector3();
  const padRotation = new THREE.Quaternion();
  function halfSpan(from: THREE.Vector3) {
    const base = tmpB.subVectors(stack.position, from);
    const nose = tmpC.copy(base).addScaledVector(trackAxis, STACK_H);
    return Math.tan(base.angleTo(nose) / 2);
  }

  /** Clockwise from screen vertical on an upright camera. */
  function screenTilt(from: THREE.Vector3, aim: THREE.Vector3) {
    const forward = tmpB.subVectors(aim, from).normalize();
    const right = tmpC.crossVectors(forward, UP).normalize();
    const up = forward.crossVectors(right, forward);
    return Math.atan2(trackAxis.dot(right), trackAxis.dot(up));
  }

  /** Match the rocket's apparent height and position on both lenses through the dissolve.
   * A logarithmic pull back to the beach framing starts just after the vapor cone peaks. */
  function trackAscent(time: number, north: boolean, zoom: number) {
    const acquire = ease(time, 9, TRACK_IN[0]);
    const tight = ease(time, 9, 14.5) - ease(time, 30.3, 34.1);
    const wide = ease(time, 14.5, 21) - ease(time, 22, 30);
    trackAxis.copy(UP).applyQuaternion(stack.quaternion);
    const beachSpan = halfSpan(camBase);
    const natural = beachSpan / Math.tan(THREE.MathUtils.degToRad(lens.fov * zoom) / 2);
    const fill = (TRACK_FILL - 0.18 * wide) * Math.min(1, (width / frameH) * 1.45);
    const size = natural * (fill / natural) ** tight;
    camera.position.copy(north ? NORTH_BEACH : camBase);
    const fov = 2 * Math.atan((north ? halfSpan(NORTH_BEACH) : beachSpan) / size);
    const aim = tmpA.copy(stack.position).addScaledVector(trackAxis, STACK_H * (0.26 - 0.24 * wide));
    if (!north && time >= TRACK_OUT[0]) {
      // Near zenith the two cameras see the contrail at different angles. Match its tilt
      // through the dissolve, then pan down in angular space so the pad doesn't rush up.
      camera.lookAt(LOOK_AT);
      padRotation.copy(camera.quaternion);
      camera.lookAt(aim);
      camera.rotateZ(screenTilt(NORTH_BEACH, aim) - screenTilt(camBase, aim));
      camera.quaternion.slerp(padRotation, ease(time, TRACK_OUT[1], PAD_REST));
    } else {
      camera.lookAt(lookNow.lerpVectors(look, aim, acquire));
    }

    // The operator lags a few times during acceleration, corrects, then overshoots slightly.
    // Drive errors from mission time, not frame count, so slow devices and seeks get the same take.
    const slip = (at: number) => -pulse(time, at, 0.42) + 0.45 * pulse(time, at + 0.64, 0.32);
    const pitch = 0.05 * slip(13.4) + 0.036 * slip(18.9) + 0.062 * slip(25.2) + 0.04 * slip(28.7);
    const yaw = 0.023 * Math.sin(time * 1.23) + 0.012 * Math.sin(time * 2.76) - 0.03 * slip(24.8);
    const jitter = 0.003 * Math.sin(time * 16.4) + 0.002 * Math.sin(time * 29.1);
    camera.rotateX(fov * tight * (pitch + 0.017 * Math.sin(time * 2.1) + jitter));
    camera.rotateY(fov * tight * (yaw + 0.005 * Math.sin(time * 8.7) - jitter * 0.6));
    return THREE.MathUtils.radToDeg(fov) / lens.fov;
  }

  function focus(time: number, mix: number) {
    if (!mix) {
      if (canvas.style.filter) canvas.style.removeProperty('filter');
      return;
    }
    // A little atmospheric softness at full reach. Focus briefly drifts as the lens racks
    // or the contrast changes against the clouds, then comes back onto the vehicle.
    const hunt = 1.9 * pulse(time, 12.35, 0.38) + 1.25 * pulse(time, 16.6, 0.25)
      + 1.6 * pulse(time, 24.95, 0.36) + 0.8 * pulse(time, 28.55, 0.22);
    const softness = FOCUS_SOFTNESS + 0.15 * Math.sin(time * 3.2) + hunt + 1.4 * (1 - mix);
    canvas.style.filter = `blur(${(softness * mix * Math.min(1.5, frameH / 900)).toFixed(2)}px)`;
  }

  // Dev guard: the truck must never be on screen in the frame it jumps between segments.
  const frustum = new THREE.Frustum();
  const truckSphere = new THREE.Sphere();
  let lastSegment = -1;
  function checkRelocation(time: number) {
    const segment = time < INTRO.swap ? 0 : time < INTRO.beach ? 1 : 2;
    if (segment !== lastSegment && lastSegment !== -1) {
      camera.position.copy(camFrom);
      camera.lookAt(tmpA.copy(camFrom).add(introDir));
      camera.updateMatrixWorld();
      frustum.setFromProjectionMatrix(tmpM.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
      if (frustum.intersectsSphere(truckSphere.set(truckPos, CYBERTRUCK_LENGTH * 0.6)))
        console.warn(`intro: truck visible when relocating at ${time.toFixed(2)}s`);
    }
    lastSegment = segment;
  }
  const tmpM = new THREE.Matrix4();

  function altitudeAt(time: number) {
    if (time <= 0) return 0;
    return 1.6 * time * time + 0.09 * time * time * time;
  }

  function fxState(time: number): FxState {
    const engines = time >= IGNITION;
    const alt = altitudeAt(time);
    return { engines, alt, spool: engines ? THREE.MathUtils.smoothstep(time, IGNITION, IGNITION + 1.2) : 0, enginesY: MOUNT_H + alt };
  }

  function step() {
    const dt = Math.min(clock.getDelta(), 0.25);
    const now = clock.elapsedTime;

    let camK = 1;
    let lookK = 1;
    if (introT < 1 || introHold !== null) {
      introT = introHold ?? Math.min(1, introElapsed(now) / INTRO.total);
      const it = introT * INTRO.total;
      poseTruck(it);
      ({ camK, lookK } = introCamera(it));
      fovNow = introFov(it);
      lensK = THREE.MathUtils.smoothstep(it, INTRO.glide, INTRO.settle);
      applyLens();
      if (import.meta.env.DEV) checkRelocation(it);
    } else {
      // Let the body settle on its springs after the truck stops.
      if (!rideSettled) poseTruck(INTRO.total + Math.min(introElapsed(now) - INTRO.total, 2));
      cloudShift.set(0, 0, 0);
      if (lensK !== 1) {
        lensK = 1;
        applyLens();
      }
    }
    let alt = 0;
    let vel = 0;
    let shake = 0;
    let mt = t;
    let ret: Hud['ret'] = null;
    retB = null;
    if (phase !== 'idle') {
      const before = missionTime(t);
      if (!launchHeld) t += dt;
      mt = missionTime(t);
      const st = fxState(mt);
      stack.visible = mt < STACK_GONE;
      if (st.engines && stack.visible) {
        if (phase === 'countdown' && t >= 0) phase = 'flight';
        alt = st.alt;
        vel = 3.2 * Math.max(0, mt) + 0.27 * Math.max(0, mt) ** 2;
        placeStack(alt);
        plume.group.visible = true;
        // Near the pad the steam swallows the flame; as the stack climbs out of it the flame fades over the vapor.
        const clear = THREE.MathUtils.smoothstep(alt, 120, 500);
        // On phones the jet itself supplies the light normally added by the bloom pass.
        plume.update(mt, st.spool * (lowPower ? 1 + 0.85 * clear : 1), clear);
        condensation.update(mt, reducedMotion.matches ? 0 : vel / SPEED_OF_SOUND);
        flameLight.intensity = st.spool * THREE.MathUtils.lerp(5e5, 1.4e4, clear) * (1 + 0.1 * Math.sin(45 * mt));
        const heard = t - IGNITION - soundDelay;
        if (heard > 0 && !reducedMotion.matches) shake = Math.min(1, heard * 2) * Math.max(0, 1 - alt / 3000) * 0.012;
      }
      if (!launchHeld) {
        // The fast-forward runs the vapor at mission speed, in steps short enough for its drag and fades.
        const mdt = mt - before;
        const fxSt = mt < FX_ASCENT_END ? st : fxState(-100);
        const n = Math.min(12, Math.max(1, Math.ceil(mdt / 0.5)));
        for (let i = 0; i < n; i++) fx.simulate(mdt / n, fxSt);
      }
      if (t >= RETURN_FROM) ret = updateReturn(now, mt, launchHeld ? 0 : dt);
      if (ret && ret.b >= PATH_FROM) {
        alt = pose.alt;
        vel = pose.speed;
      }
    } else {
      fx.simulate(dt, fxState(-100));
    }
    clouds.setOffset(cloudShift);
    clouds.setWeather(phase === 'idle' ? 0 : LAPSE_SKIP * warp(t));
    const pad = padSequence({
      introS: introT * INTRO.total,
      introTotal: INTRO.total,
      launchT: phase !== 'idle' ? t : null,
      window: STACKING_WINDOW,
    });
    if (!ret) applyPadState(pad, tower, stack);

    const rate = ventRate();
    if (rate > 0 && !launchHeld) {
      stack.updateMatrixWorld(true);
      ship.updateMatrixWorld(true);
      const venting = retB !== null ? ventSpots.filter((v) => v.onShip) : pad.ship ? ventSpots.filter((v) => !v.onShip) : ventSpots;
      for (const v of venting) {
        const frame = v.onShip ? ship.matrixWorld : stack.matrixWorld;
        v.pos.copy(v.local).applyMatrix4(frame);
        v.dir.copy(v.localDir).transformDirection(frame);
      }
      const share = venting.reduce((n, v) => n + v.weight, 0) / ventWeight;
      fx.vent(dt, rate * share, venting);
    }
    clouds.update(now);

    caught = !!ret?.caught;
    let zoom = 1;
    if (ret) zoom = returnAim(ret, look);
    else {
      flightPath(alt, pathOffset);
      const target = new THREE.Vector3(pathOffset.x, lookHeight(alt), pathOffset.z);
      lookVel.subVectors(target, look).multiplyScalar(2.5);
      look.lerp(target, 1 - Math.exp(-dt * 2.5));
    }
    const settled = introT >= 1 && introHold === null && (phase === 'idle' || caught);
    const follow = 1 - Math.exp(-dt / (PARALLAX.lag / 3));
    parallax.x += ((settled ? pointerX : 0) - parallax.x) * follow;
    parallax.y += ((settled ? pointerY : 0) - parallax.y) * follow;
    viewRight.subVectors(look, CAMERA_POS).setY(0).normalize().cross(UP);
    camBase
      .copy(CAMERA_POS)
      .addScaledVector(viewRight, parallax.x * PARALLAX.side)
      .add(tmpA.set(0, -parallax.y * PARALLAX.rise, 0));
    camBase.x += Math.sin(now * 0.07) * 0.6;
    camera.position.lerpVectors(camFrom, camBase, camK);
    // Blend look directions, not points: the truck is metres away and the stack hundreds.
    lookDirA.copy(introDir);
    lookDirB.subVectors(look, camera.position).normalize();
    lookNow.copy(camera.position).add(lookDirA.lerp(lookDirB, lookK).normalize());
    camera.lookAt(lookNow);
    if (parallax.x !== 0 || parallax.y !== 0) {
      camera.rotateY(-parallax.x * PARALLAX.yaw * camK);
      camera.rotateX(-parallax.y * PARALLAX.pitch * camK);
    }
    const followStack = !reducedMotion.matches && t > 9 && t < PAD_REST;
    const mix = followStack ? ease(t, ...TRACK_IN) - ease(t, ...TRACK_OUT) : 0;
    if (followStack) shake *= 1 - ease(t, 9, TRACK_IN[0]);
    cloudPuffs.begin();
    clouds.push(cloudPuffs);
    puffs.begin();
    fx.push(puffs);
    if (mix < 1) {
      const beachZoom = followStack ? trackAscent(t, false, zoom) : zoom;
      if (shake > 0) {
        camera.rotateX(shake * (0.31 * Math.sin(39 * t) + 0.19 * Math.sin(65 * t)));
        camera.rotateY(shake * (0.24 * Math.sin(33 * t) + 0.16 * Math.sin(57 * t)));
      }
      renderView(false, beachZoom);
      if (mix > 0) renderer.copyFramebufferToTexture(beachFrame);
    }
    if (mix > 0) {
      renderView(true, trackAscent(t, true, zoom));
      if (mix < 1) {
        (dissolve.material as THREE.ShaderMaterial).uniforms.weight.value = 1 - mix;
        const auto = renderer.autoClear;
        renderer.autoClear = false;
        dissolve.render(renderer);
        renderer.autoClear = auto;
      }
    }
    focus(t, mix);
    onHud({ phase, t, mt, alt, vel, tracking: mix >= 0.5, intro: introT, introDone: introT >= 1 && introHold === null, ret });
  }

  function renderView(tracking: boolean, zoom: number) {
    // At kilometre ranges the normal near plane can't resolve the skin from the frost.
    const near = tracking ? 100 : 0.5;
    if (zoom !== lensZoom || near !== camera.near) {
      camera.near = near;
      lensZoom = zoom;
      applyLens();
    }

    camera.updateMatrixWorld();
    horizon.glow.position.set(camera.position.x, 1200, camera.position.z);
    cloudPuffs.commit(camera);
    puffs.commit(camera);

    present(tracking);
  }

  /** Poses the ship, the tower and the drifting clouds for the return at mission time `mt`. */
  function updateReturn(now: number, mt: number, dt: number): NonNullable<Hud['ret']> {
    const lapse = THREE.MathUtils.clamp((t - RETURN_FROM) / (PICKUP[1] - RETURN_FROM), 0, 1);
    const b = mt - BURN_MT;
    retB = b;
    // The ship streaks in while time is still racing; it's only shown once the clock is back to normal.
    ship.visible = b < PATH_FROM || t >= LAPSE[1];
    // The ship has been flying in from far to the west the whole time: lay its vapor trail as time races, aged
    // as it would be by now, so it hangs behind the ship when it comes into view.
    if (dt > 0 && b > WAKE_FROM && wakeB < WAKE_END) {
      const end = Math.min(b, WAKE_END);
      for (let bb = Math.max(wakeB, WAKE_FROM); bb < end; bb += WAKE_STEP) {
        const nb = Math.min(end, bb + WAKE_STEP);
        fx.wake(shipTrack(bb, wakeA), shipTrack(nb, wakeC), THREE.MathUtils.smoothstep(bb, WAKE_FROM, WAKE_FROM + 20) * (1 - THREE.MathUtils.smoothstep(nb, WAKE_END - 8, WAKE_END)), b - bb, b - nb);
      }
      wakeB = end;
    }
    if (b >= PATH_FROM) {
      shipPose(b, pose);
      if (ship.parent !== scene) scene.add(ship);
      ship.position.copy(pose.base);
      ship.quaternion.copy(pose.quaternion);
      shipFrost.visible = false;
      shipFlames.update(now, pose.engines, pose.throttle);
      rig.setFlaps(pose.aftFlaps, pose.fwdFlaps);
      for (let i = 0; i < 3; i++) rig.setGimbal(i, pose.gimbal[i][0], pose.gimbal[i][1]);
      const power = (pose.engines[0] + pose.engines[1] + pose.engines[2]) / 3;
      shipLight.intensity = power * 1.8e5 * (0.9 + Math.random() * 0.2);
      if (power > 0 && dt > 0) {
        ship.updateMatrixWorld(true);
        fx.burn(dt, power, burnAt.set(0, 0.9, 0).applyMatrix4(ship.matrixWorld), burnDir.set(0, -1, 0).applyQuaternion(ship.quaternion));
      }
    } else {
      Object.assign(pose, { alt: 0, speed: 0, arms: 1, sag: 0 });
      pose.engines.fill(0);
    }
    // The carriage rides up to catch height while the sky fast-forwards.
    tower.setPose(catchPose(CATCH_BASE_Y - pose.sag, pose.arms, THREE.MathUtils.clamp((warp(t) - 0.1) / 0.8, 0, 1)));
    let heardPower = 0;
    let heardDist = 0;
    if (b >= PATH_FROM) {
      let e = b;
      for (let i = 0; i < 4; i++) e = b - shipPose(Math.max(PATH_FROM, e), heardPose).cg.distanceTo(CAMERA_POS) / SPEED_OF_SOUND;
      shipPose(Math.max(PATH_FROM, e), heardPose);
      heardPower = (heardPose.engines[0] + heardPose.engines[1] + heardPose.engines[2]) / 3;
      heardDist = heardPose.cg.distanceTo(CAMERA_POS);
    }
    return { lapse, b, engines: pose.engines.filter((e) => e > 0.5).length, caught: b >= RETURN_SETTLED, heardPower, heardDist };
  }

  /**
   * Aims the beach camera through the return and returns the lens zoom: down from the climbing stack to the pad,
   * held there through the time-lapse, up to the falling ship as the lens closes in, tracking it down, wide for the
   * flip so the tower comes into shot, in on the east catch pin as it meets its rail, then back out to the
   * settled view.
   */
  function returnAim(r: NonNullable<Hud['ret']>, out: THREE.Vector3) {
    if (t < PICKUP[0]) {
      if (!lapseCaptured) {
        lapseFrom.copy(out);
        lapseVel.copy(lookVel);
        lapseCaptured = true;
      }
      const T = PAD_REST - RETURN_FROM;
      hermite(out, lapseFrom, lapseVel, LOOK_AT, tmpA.set(0, 0, 0), T, THREE.MathUtils.clamp((t - RETURN_FROM) / T, 0, 1));
      return 1;
    }
    if (t < PICKUP[1]) {
      // Blending toward the live ship rather than where it will be keeps it in shot as the lens narrows, and
      // hands over with its own motion when the blend completes.
      const u = (t - PICKUP[0]) / (PICKUP[1] - PICKUP[0]);
      out.lerpVectors(LOOK_AT, pose.cg, THREE.MathUtils.smootherstep(u, 0, 1));
      return Math.exp(Math.log(ZOOM_TRACK) * THREE.MathUtils.smootherstep(u, 0.25, 1));
    }
    const b = r.b;
    out.copy(pose.cg);
    if (b < -4) {
      const keys = monotoneKeys([-BELLY_S, -6, 2], [ZOOM_TRACK, 0.32, 1.1], b);
      return THREE.MathUtils.lerp(distZoom(pose.cg), keys, THREE.MathUtils.smoothstep(b, -10, -4));
    }
    out.y *= monotoneKeys([-4, 2, 9], [1, 0.68, 0.62], b);
    const pins = BURN.contact - 0.2;
    out.lerp(tmpA.set(pinAim.x, pinAim.y - pose.sag, pinAim.z), THREE.MathUtils.smootherstep(b, pins - PIN_PUSH, pins));
    out.lerp(LOOK_AT, THREE.MathUtils.smootherstep(b, pins + 2.6, RETURN_SETTLED));
    return monotoneKeys(
      [-BELLY_S, -6, 2, 10, pins - PIN_PUSH, pins, pins + 2.6, RETURN_SETTLED],
      [ZOOM_TRACK, 0.32, 1.1, 1, 0.95, ZOOM_PINS, ZOOM_PINS, 1],
      b,
    );
  }

  function reset() {
    phase = 'idle';
    t = 0;
    if (ship.parent !== stack) stack.add(ship);
    ship.visible = true;
    stack.visible = true;
    shipFrost.visible = true;
    shipFlames.update(0, [0, 0, 0], 0);
    rig.setFlaps([0, 0], [0, 0]);
    for (let i = 0; i < 3; i++) rig.setGimbal(i, 0, 0);
    shipLight.intensity = 0;
    lapseCaptured = false;
    wakeB = -Infinity;
    retB = null;
    caught = false;
    if (lensZoom !== 1) {
      lensZoom = 1;
      applyLens();
    }
    placeStack(0);
    plume.group.visible = false;
    condensation.mesh.visible = false;
    flameLight.intensity = 0;
  }

  /** Restarts the entrance from `seconds` in, cancelling any launch. */
  function seekIntro(seconds: number) {
    if (phase !== 'idle') {
      reset();
      fx.clear();
    }
    introHold = null;
    lastSegment = -1;
    introRamp = seconds <= 0 ? INTRO_RAMP : 0;
    introStart = clock.elapsedTime - THREE.MathUtils.clamp(seconds, 0, INTRO.total);
    introT = 0;
  }

  let running = false;
  let raf = 0;
  const loop = () => {
    step();
    raf = requestAnimationFrame(loop);
  };

  const observer = new ResizeObserver(resize);
  observer.observe(canvas);
  observer.observe(screenProbe);
  desktop.addEventListener('change', resize);
  resize();

  return {
    start() {
      if (running) return;
      running = true;
      clock.getDelta();
      raf = requestAnimationFrame(loop);
    },
    stop() {
      running = false;
      cancelAnimationFrame(raf);
    },
    /** Compiles shaders and renders one frame of each intro shot so playback starts without hitches; leaves the intro unheld. */
    async warmup(onProgress?: (k: number) => void) {
      // Part by part, so slow (phone) shader compiles still move the loader.
      const parts = [...scene.children];
      shipFlames.show(true);
      for (const [i, part] of parts.entries()) {
        await renderer.compileAsync(part, camera, scene);
        onProgress?.((0.7 * (i + 1)) / parts.length);
      }
      shipFlames.show(false);
      const shots = [CHAPTERS.pad + 3, INTRO.stack + 4, INTRO.glide + 2, INTRO.total, 0];
      for (const [i, s] of shots.entries()) {
        introHold = s / INTRO.total;
        lastSegment = -1;
        step();
        onProgress?.(0.7 + (0.3 * (i + 1)) / shots.length);
        await new Promise(requestAnimationFrame);
      }
      introHold = null;
    },
    renderOnce() {
      introT = 1;
      poseTruck(INTRO.total);
      step();
    },
    skipIntro() {
      introT = 1;
      introHold = null;
      introRamp = 0;
      introStart = clock.elapsedTime - INTRO.total;
      poseTruck(INTRO.total);
    },
    seekIntro,
    jumpToIntro: (name: Chapter) => seekIntro(CHAPTERS[name]),
    /** Dev aid: freeze the entrance at a progress in [0, 1]. */
    holdIntro(p: number) {
      introHold = THREE.MathUtils.clamp(p, 0, 1);
    },
    /** Starts the countdown; once the ship hangs in the arms this is the replay. */
    launch(from = -10) {
      if (phase !== 'idle') {
        if (!caught) return;
        reset();
      }
      fx.clear();
      phase = 'countdown';
      t = from;
      // Starting mid-flight (dev aid): run the vapor forward so it looks as it would by then.
      const h = 1 / 30;
      if (from < RETURN_FROM) for (let s = IGNITION; s < from; s += h) fx.simulate(h, fxState(s));
      if (from > 0 && from < RETURN_FROM) {
        flightPath(altitudeAt(from), pathOffset);
        look.set(pathOffset.x, lookHeight(altitudeAt(from)), pathOffset.z);
      }
    },
    /** Dev aid: freeze the launch clock (rendering continues). */
    holdLaunch() {
      launchHeld = true;
    },
    pointer(x: number, y: number) {
      pointerX = x;
      pointerY = y;
    },
    get soundDelay() {
      return soundDelay;
    },
    get padDistance() {
      return padDistance;
    },
  };
}

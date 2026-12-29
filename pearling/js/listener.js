import * as THREE from 'three/webgpu';
import { attribute, cos, faceDirection, float, mix, normalLocal, positionLocal, positionWorld, sin, smoothstep, time, transformNormalToView, uniform, varying, vec3 } from 'three/tsl';
import { sleeves } from './coats.js';
import { KIND, look } from './engine/shapes.js';
import { createPeople } from './people.js';
import { createOyster } from './shells.js';
import { PHONE } from './stage.js';

// The daughter on the beach in the winter, with the shell that her father kept for her: how she holds it to her ear with her lids down, and then
// lowers it and looks out. The wind goes into her cloth, and the wet sand shows her once more, dark and upside down.

const V = (x, y, z) => new THREE.Vector3(x, y, z), mixed = (a, b, t) => a + (b - a) * t, ease = (t) => { const k = Math.min(1, Math.max(0, t)); return k * k * (3 - 2 * k); };
/** Where her hands are, [to the side, up, ahead] from between the feet of a grown person: left and right, while she listens and when she has lowered it */
/** Where the look of a person begins among the numbers of its pose (engine/pedestrians.js, packPerson): there 9 is how long the sleeves are, 10 how wide */
const LOOK = 120;
const LISTENS = [[0.06, 1.02, 0.17], [0.18, 1.585, -0.042]], HOLDS = [[0.045, 1.06, 0.225], [0.05, 1.05, 0.23]];

/** Phones have no shadow maps: the long shadow of her on the sand as the low sun draws it, sharp at her feet and softer the further it falls */
function longShadow(x, z, sun, heightAt) {
  const flat = Math.hypot(sun.x, sun.z), [dx, dz] = [-sun.x / flat, -sun.z / flat], rise = (heightAt(x + dx * 2, z + dz * 2) - heightAt(x, z)) / 2, long = 1 / (sun.y / flat + rise), N = 40, M = 10, position = [], at = [], index = [];
  for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
    const v = i / N * 1.12, u = (j / M - 0.5) * 0.9, px = x + dx * v * long - dz * u, pz = z + dz * v * long + dx * u;
    position.push(px, heightAt(px, pz) + 0.012, pz); at.push(u, v);
    if (i < N && j < M) { const q = i * (M + 1) + j; index.push(q, q + 1, q + M + 1, q + 1, q + M + 2, q + M + 1); }
  }
  const g = new THREE.BufferGeometry(), m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false, color: 0x14131c });
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('aCast', new THREE.Float32BufferAttribute(at, 2)); g.setIndex(index);
  m.name = 'LongShadow';
  m.polygonOffset = true; m.polygonOffsetFactor = -3; m.polygonOffsetUnits = -3;
  const q = attribute('aCast', 'vec2'), v = q.y, soft = v.mul(0.16).add(0.03), edge = (half, d) => smoothstep(half.add(soft), half.sub(soft), d);
  // (her dress widens to the hem, her elbows stand out, and the headcloth is round)
  const body = mix(float(0.1), float(0.15), smoothstep(0.0, 0.07, v)).sub(smoothstep(0.1, 0.62, v).mul(0.04)).add(sin(v.mul(31).add(q.x.sign())).mul(0.012)).add(sin(v.mul(13).sub(q.x.sign().mul(2))).mul(0.014)).add(smoothstep(0.55, 0.66, v).mul(smoothstep(0.82, 0.68, v)).mul(0.04)).sub(smoothstep(0.78, 0.88, v).mul(0.05));
  m.opacityNode = edge(body, q.x.abs()).mul(smoothstep(soft.add(0.9), float(0.9).sub(soft), v)).max(edge(float(0.098), q.x.pow(2).add(v.sub(0.93).pow(2)).sqrt())).mul(smoothstep(0.0, 0.03, v)).mul(mix(float(0.52), float(0.26), v));
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'LongShadow';
  mesh.renderOrder = 1;
  return mesh;
}

/** at: { x, z }; facing: where she looks (rad); floor: how high the sand is there; sun: the way to it. material: of the people outdoors */
function createListener({ x, z, facing, floor, sun, heightAt, material }) {
  const group = new THREE.Group(), shell = createOyster({ seed: 1 }).lower, wind = uniform(1);
  group.name = 'Listener';
  shell.scale.set(1.4, -1.4, 1.4); // (one valve, brown and scaly outside; the inside of it is what one sees)
  const listens = [{ at: [...LISTENS[0]], elbow: [1, -0.5, -0.2], grip: 0.4 }, { at: [...LISTENS[1]], elbow: [0.5, 0, -0.85], grip: 0.55 }];
  const child = createPeople([{ outfit: 'girl', seed: 1359, size: 0.66, pose: 'stand', x, z, facing }], { heightAt, material }), [girl] = child.people, gaze = girl.gaze = V(x, 0, z);
  girl.rig.hold = listens;

  // The end of her headcloth, loose in the wind: it hangs from the nape, bends away and beats. Drawn at its rest, moved by the shader
  const COLS = 9, ROWS = 22, LONG = 0.27, position = [], normal = [], cloth = [], index = [];
  let y0 = 0, z0 = 0;
  for (let i = 0; i <= ROWS; i++) {
    const v = i / ROWS, turn = 0.35 + 0.95 * ease(v * 1.3), wide = mixed(0.075, 0.125, ease(v * 1.6)) * (1 - 0.25 * v * v);
    for (let j = 0; j <= COLS; j++) { const u = j / COLS * 2 - 1; position.push(u * wide, y0 - 0.02 * u * u * v, z0 + 0.03 * (1 - v) * u * u); normal.push(0, Math.sin(turn), -Math.cos(turn)); cloth.push(u, v); if (i < ROWS && j < COLS) { const q = i * (COLS + 1) + j; index.push(q, q + 1, q + COLS + 1, q + 1, q + COLS + 2, q + COLS + 1); } }
    y0 -= Math.cos(turn) * LONG / ROWS; z0 -= Math.sin(turn) * LONG / ROWS;
  }
  const g = new THREE.BufferGeometry(), dark = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, side: THREE.DoubleSide }), at = attribute('aCloth', 'vec2');
  g.setAttribute('position', new THREE.Float32BufferAttribute(position, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(normal, 3)); g.setAttribute('aCloth', new THREE.Float32BufferAttribute(cloth, 2)); g.setIndex(index);
  dark.name = 'Headcloth';
  const beat = at.y.mul(8.5).sub(time.mul(6.4)).add(at.x.mul(0.9)), slow = at.y.mul(3.1).sub(time.mul(2.3)).add(at.x.mul(-1.4)), much = at.y.mul(at.y).mul(wind);
  dark.positionNode = positionLocal.add(normalLocal.mul(sin(beat).mul(0.017).add(sin(slow).mul(0.03)).mul(much)));
  const lean = cos(beat).mul(0.017 * 8.5).add(cos(slow).mul(0.03 * 3.1)).mul(much).div(LONG);
  dark.normalNode = varying(transformNormalToView(normalLocal.add(vec3(0, normalLocal.z, normalLocal.y.negate()).mul(lean)).normalize())).normalize().mul(faceDirection);
  dark.colorNode = mix(vec3(0.012, 0.011, 0.016), vec3(0.42, 0.24, 0.07), smoothstep(0.9, 0.93, at.x.abs()).mul(smoothstep(0.985, 0.965, at.x.abs())).max(smoothstep(0.945, 0.96, at.y).mul(smoothstep(0.985, 0.975, at.y)))); // (gold thread along the edge)
  const loose = new THREE.Mesh(g, dark);
  loose.name = 'Headcloth';
  loose.castShadow = loose.receiveShadow = true;
  loose.frustumCulled = false;

  // The tips of her fingers round the edge of the shell, and her thumb before its hinge: the hand itself stands behind it. In the metres of the
  // shell as she holds it: x to the back of her head, y out of the hollow, z up
  const skin = new THREE.MeshStandardNodeMaterial({ color: 0xa5704f, roughness: 0.62 }), fingers = new THREE.Group();
  skin.name = 'Fingers';
  const finger = (points, r) => {
    const curve = new THREE.CatmullRomCurve3(points.map((p) => V(...p))), tube = new THREE.TubeGeometry(curve, 16, r, 10, false), p = tube.attributes.position, c = V(0, 0, 0), q = V(0, 0, 0);
    // (thinner towards its end, which is round)
    for (let i = 0; i <= 16; i++) { curve.getPointAt(i / 16, c); const k = (1 - 0.16 * i / 16) * Math.sqrt(Math.max(0, 1 - Math.max(0, (i / 16 - 0.86) / 0.14) ** 2)); for (let j = 0; j <= 10; j++) p.setXYZ(i * 11 + j, ...q.fromBufferAttribute(p, i * 11 + j).sub(c).multiplyScalar(k).add(c).toArray()); }
    tube.computeVertexNormals();
    const mesh = new THREE.Mesh(tube, skin);
    mesh.name = 'Finger'; mesh.castShadow = mesh.receiveShadow = true;
    fingers.add(mesh);
  };
  for (const [a, long] of [[1.4, 0.94], [1.08, 1], [0.76, 0.97], [0.46, 0.86]]) { const c = Math.cos(a), s = Math.sin(a), at2 = (r, y) => [c * r * long + (1 - long) * 0.02, y, 0.046 + s * r]; finger([at2(0.012, -0.022), at2(0.036, -0.019), at2(0.0495, -0.006), at2(0.0465, 0.0055), at2(0.034, 0.0082)], 0.0074); }
  finger([[0.026, -0.022, -0.026], [0.012, -0.004, -0.017], [0.0, 0.01, -0.003], [-0.006, 0.0125, 0.012], [-0.009, 0.0105, 0.021]], 0.0072);

  // Wet sand mirrors her: the same body upside down, drawn only where the sand hides it, a dark shape that breaks up away from her feet
  const mirrored = new THREE.Group(), shade = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthFunc: THREE.GreaterDepth, fog: false });
  shade.name = 'Mirrored';
  const twins = [];
  mirrored.scale.y = -1;
  mirrored.position.y = 2 * floor;
  for (const mesh of child.group.children) {
    if (!mesh.isMesh || !mesh.material?.positionNode) continue;
    const twin = mesh.clone(), m = shade.clone(), deep = float(floor).sub(positionWorld.y);
    m.positionNode = mesh.material.positionNode;
    m.colorNode = mix(vec3(0.21, 0.155, 0.105), vec3(0.03, 0.026, 0.034), smoothstep(0.52, 0.6, deep));
    m.opacityNode = smoothstep(0.7, 0.05, deep).mul(0.42).mul(sin(positionWorld.y.mul(95).add(time.mul(1.1))).mul(0.12).add(0.88));
    twin.material = m;
    twin.castShadow = twin.receiveShadow = false;
    twin.frustumCulled = false;
    twin.renderOrder = 1;
    mirrored.add(twin);
    twins.push([twin, mesh]);
  }
  // Near to, the wide sleeve of the crowd tears where an arm is bent so far: she wears two of her own, with folds and the gold border of her dress
  const arms = sleeves(girl, material, look(0xa89470, KIND.plain, { extra: 0.75 }), { wide: 1.02, long: 0.49, cuff: 0.06, band: look(0x8f6a33, KIND.cloth, { extra: 0.7 }) });
  girl.rig.pose[LOOK + 9] = 0.16; girl.rig.pose[LOOK + 10] = 0.05;
  group.add(child.group, shell, fingers, loose, mirrored, ...arms.map((a) => a.mesh));
  if (PHONE) group.add(longShadow(x, z, sun, heightAt));

  const across = V(0, 0, 0), along = V(0, 0, 0), out = V(0, 0, 0), ears = [V(0, 0, 0), V(0, 0, 0)], atEar = new THREE.Quaternion(), inHands = new THREE.Quaternion(), turned = new THREE.Quaternion(), up = V(0, 1, 0), frame = new THREE.Matrix4();
  let low = 0, lids = 0;
  return {
    group, girl, gaze,
    /** lowered: 0 the shell is at her ear .. 1 in both her hands; shut: how far her lids are down */
    pose(lowered, shut) {
      low = ease(lowered); lids = shut;
      listens.forEach((h, i) => { for (let q = 0; q < 3; q++) h.at[q] = mixed(LISTENS[i][q], HOLDS[i][q], low); h.grip = mixed(i ? 0.55 : 0.4, 0.35, low); });
    },
    update(dt, elapsed, camera) {
      const { rig } = girl, gust = 0.75 + 0.45 * Math.sin(elapsed * 0.9) * Math.sin(elapsed * 0.37 + 1);
      wind.value = gust;
      rig.trailVx += Math.sin(facing) * -3.6 * gust * dt; rig.trailVz += Math.cos(facing) * -3.6 * gust * dt; // (the hem goes with the wind, which comes from the sea ahead of her)
      if (lids > 0.01) rig.blinkAt = rig.time + dt - 0.085 * lids;
      child.update(dt, elapsed, camera, null);
      for (const [twin, mesh] of twins) { twin.visible = mesh.visible; twin.count = mesh.count; }
      for (const a of arms) a.update();
      loose.position.copy(across.set(0, 0.055, -0.088).multiplyScalar(rig.s ?? 0.66).applyQuaternion(rig.headQ)).add(rig.headAt);
      loose.quaternion.setFromAxisAngle(up, facing + 0.12 * Math.sin(elapsed * 0.7));
      // The shell stands behind her ear like a cupped hand, open to the front and a little to the side, where the sun and we are
      out.set(-0.3, 0.2, 0.93).applyQuaternion(rig.headQ).normalize(); along.set(-0.05, 0.98, -0.1).applyQuaternion(rig.headQ);
      across.crossVectors(out, along).normalize(); along.crossVectors(across, out);
      atEar.setFromRotationMatrix(frame.makeBasis(across, out, along));
      rig.handAt(1, ears[0]).addScaledVector(along, 0.012).addScaledVector(out, 0.02);
      out.set(0, 1, 0.35).normalize(); along.set(0, -0.35, 1).normalize(); across.crossVectors(out, along);
      inHands.setFromRotationMatrix(frame.makeBasis(across, out, along)).premultiply(turned.setFromAxisAngle(up, facing));
      rig.handAt(0, ears[1]); rig.handAt(1, across); ears[1].add(across).multiplyScalar(0.5);
      ears[1].y += 0.02; ears[1].x += Math.sin(facing) * -0.01; ears[1].z += Math.cos(facing) * -0.01;
      const round = 0.1 * Math.sin(Math.PI * low);
      shell.position.lerpVectors(ears[0], ears[1], low); shell.position.x += Math.sin(facing) * round; shell.position.z += Math.cos(facing) * round;
      shell.quaternion.slerpQuaternions(atEar, inHands, low);
      fingers.position.copy(shell.position); fingers.quaternion.copy(shell.quaternion); fingers.visible = low < 0.12;
    }
  };
}

export { createListener };

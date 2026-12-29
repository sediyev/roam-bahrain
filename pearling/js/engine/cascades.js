import * as THREE from 'three/webgpu';
import {
  Fn, If, dot, float, int, interleavedGradientNoise, ivec2, max, min, mix, normalView, normalWorld, positionGeometry, positionView, positionViewDirection, property, renderGroup, screenCoordinate, shadowPositionWorld, smoothstep, texture, textureLoad, textureSize, uniform, vec2, vec3, vec4, vogelDiskSample
} from 'three/tsl';
import { SunLightShadow } from 'three/addons/lights/SunLightShadow.js';
import { SunLightNode } from 'three/addons/lights/SunLightNode.js';
import { SunShadowNode } from 'three/addons/lights/SunShadowNode.js';
import { uYard, under } from '../covers.js';
import { NearShadow, NearShadowNode } from './near-shadow.js';
import { skyUniforms } from './shading.js';

// The sun's shadows on computers: three maps side by side, each fitted to a piece of what the camera sees (three.js has two that share
// the distance evenly, which leaves 3 cm to a point right before one's feet; here it is 6 mm). A shadow is sharp where it begins and
// softer the further it falls, as the sun is no point: how far the thing that throws it is off is looked up in the map first.

const COUNT = 3, FADE = 0.12;
const FAR = [7, 30]; // m from the eye to which the first two maps reach; the last one goes on to the shadow's end
const SELDOM = 3, SMALL = [0, 0.07, 0.45]; // the last map is drawn for every third picture; what is smaller (m, half its size) throws no shadow into a map
const SUN_WIDE = 0.016; // how much wider the half shadow gets with every metre (a clear sky's sun: 0.009; dust in the air widens it)

const _turn = new THREE.Matrix4(), _toLight = new THREE.Matrix4(), _dir = new THREE.Vector3(), _up = new THREE.Vector3(), _middle = new THREE.Vector3();
const _near = Array.from({ length: 4 }, () => new THREE.Vector3()), _far = Array.from({ length: 4 }, () => new THREE.Vector3()), _corners = Array.from({ length: 8 }, () => new THREE.Vector3());

/** After three's SunLightShadow (examples/jsm/lights), with a number of cascades and their distances of its own */
class Cascades extends SunLightShadow {
  constructor() {
    super();
    this.reach = 140; // m from the camera
    this.tower = 20; // m: as high a thing throws its shadow into the picture from outside
    this.minSun = Math.sin(5 * Math.PI / 180);
    this._viewportCount = COUNT;
    this._frameExtents.set(COUNT, 1);
    this._cascadeSplits = new Array(COUNT + 1).fill(0);
    while (this._cameras.length < COUNT) {
      this._cameras.push(new THREE.OrthographicCamera());
      this._matrices.push(new THREE.Matrix4());
      this._frustums.push(new THREE.Frustum());
      this._cascadeData.push(new THREE.Vector4());
      this._viewports.push(new THREE.Vector4());
    }
    // m to a point of each map and m from its near to its far end: what the soft edges are worked out with
    this.sizes = Array.from({ length: COUNT }, () => new THREE.Vector4(1, 1, 1, 0));
    // (made here and not with the first material, for whoever wants to read it: engine/fine.js)
    this.depths = new THREE.DepthTexture(2, 2);
    Object.assign(this.depths, { name: 'Sun Shadow / Depth', compareFunction: THREE.LessEqualCompare, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
    this.count = 0;
    this.keep = false; // the last map stands as it was drawn before
    this.stood = { place: new THREE.Vector3(1e9, 0, 0), way: new THREE.Vector3(), light: new THREE.Vector3(), here: new THREE.Vector3() }; // where the camera and the sun were then, and where the camera is now
    this.soft = uniform(1).setGroup(renderGroup); // 0: five looks into the map and the same edge everywhere, as slower computers need it
  }

  /** Far off little moves, and slowly: that map can wait for its turn, unless the camera turns or goes far, or the light does */
  mayKeep(light, view) {
    const { stood } = this, way = view.getWorldDirection(_middle);
    stood.here.setFromMatrixPosition(view.matrixWorld);
    const keep = ++this.count % SELDOM !== 0 && this.count > 6 && stood.place.distanceToSquared(view.position) < 0.6 && way.dot(stood.way) > 0.9995 && light.position.distanceToSquared(stood.light) < 1e-6;
    if (!keep) { stood.place.copy(view.position); stood.way.copy(way); stood.light.copy(light.position); }
    return (this.keep = keep);
  }

  updateMatrices(light, view) {
    if (view === undefined) return;
    const { mapSize, camera } = this, inset = Math.min(0.25, 10 / mapSize.x), points = mapSize.x * (1 - 2 * inset);
    for (let i = 0; i < COUNT; i++) this._viewports[i].set(i + inset, inset, 1 - 2 * inset, 1 - 2 * inset);
    const near = view.near, far = Math.max(near + 1, Math.min(this.reach, view.far)), splits = this._cascadeSplits;
    splits[0] = near;
    for (let i = 1; i < COUNT; i++) splits[i] = Math.min(FAR[i - 1], far * i / COUNT);
    splits[COUNT] = far;

    _dir.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_up.dot(_dir)) > 0.99) _up.set(0, 0, 1);
    _turn.lookAt(_middle.set(0, 0, 0), _dir, _up);
    _toLight.copy(_turn).transpose().multiply(view.matrixWorld);
    let top = -Infinity;
    for (let i = 0; i < 4; i++) {
      _near[i].set(i < 2 ? 1 : -1, i % 3 ? -1 : 1, 0).applyMatrix4(view.projectionMatrixInverse);
      _far[i].copy(_near[i]).multiplyScalar(far / near).applyMatrix4(_toLight);
      _near[i].applyMatrix4(_toLight);
      top = Math.max(top, _near[i].z, _far[i].z);
    }
    // Everything tall between the sun and the picture stays in front of the maps' near plane
    top += far + Math.ceil(this.tower / Math.max(this.minSun, _turn.elements[9]));
    for (let i = 0; i < (this.keep ? COUNT - 1 : COUNT); i++) {
      const from = i ? this._cascadeData[i - 1].z : splits[0], to = splits[i + 1];
      this._cascadeData[i].set(i ? from : -1e10, to, to - FADE * (to - splits[i]), 0);
      const a = (from - near) / (far - near), b = (to - near) / (far - near);
      _middle.set(0, 0, 0);
      for (let j = 0; j < 4; j++) {
        _corners[j * 2].lerpVectors(_near[j], _far[j], a);
        _corners[j * 2 + 1].lerpVectors(_near[j], _far[j], b);
        _middle.add(_corners[j * 2]).add(_corners[j * 2 + 1]);
      }
      _middle.multiplyScalar(1 / 8);
      let radius = 0, low = Infinity;
      for (const c of _corners) { radius = Math.max(radius, c.distanceTo(_middle)); low = Math.min(low, c.z); }
      // A round number and whole steps, so that the edges do not swim when the camera moves, turns or zooms a little
      radius = Math.ceil(radius * 8) / 8 / (1 - 1 / points);
      const point = 2 * radius / points;
      _middle.x = Math.round(_middle.x / point) * point;
      _middle.y = Math.round(_middle.y / point) * point;
      _middle.z = top + camera.near;
      _middle.applyMatrix4(_turn);
      const cam = this._cameras[i];
      cam.position.copy(_middle);
      cam.quaternion.setFromRotationMatrix(_turn);
      cam.left = -radius; cam.right = radius; cam.top = radius; cam.bottom = -radius;
      cam.near = camera.near;
      cam.far = top - low + radius + 2 * camera.near;
      cam.coordinateSystem = camera.coordinateSystem;
      cam._reversedDepth = camera.reversedDepth;
      cam.updateProjectionMatrix();
      cam.updateMatrixWorld();
      this.sizes[i].set(point, cam.far - cam.near, 1 / (mapSize.x * COUNT), 1 / mapSize.x);
      this._updateMatrix(cam, this._matrices[i], this._frustums[i], this._viewports[i]);
    }
  }
}

/** Does a thing lie so near that all of its shadow falls into the first map? What one holds in one's hands is often the heaviest thing there is */
function close(object, shadow) {
  if ((object.count ?? 1) > 1 || object.userData.span > 1.2) return false;
  const far = _middle.copy(object.geometry.boundingSphere?.center ?? _middle.set(0, 0, 0)).applyMatrix4(object.matrixWorld).distanceTo(shadow.stood.here);
  return far + object.userData.span * Math.min(12, 1.2 / Math.max(0.05, shadow.stood.light.y)) < FAR[0] * 0.9;
}

/** Half the size of a thing, or of one of many alike, in m */
function span(object) {
  const { geometry, userData } = object;
  if (userData.span === undefined) {
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    userData.span = (geometry.boundingSphere?.radius || 1e9) * object.matrixWorld.getMaxScaleOnAxis();
  }
  return userData.span;
}

const _flat = new THREE.OrthographicCamera();
let _sheet = null;
/** A triangle over the whole of a map, as far off as can be (three's own QuadMesh would lie right before the sun) */
function wipe() {
  const material = new THREE.NodeMaterial();
  Object.assign(material, { name: 'Wipe', depthFunc: THREE.AlwaysDepth, colorWrite: false, vertexNode: vec4(positionGeometry.xy, 1, 1) });
  const g = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, 3, 0, -1, -1, 0, 3, -1, 0], 3));
  return Object.assign(new THREE.Mesh(g, material), { frustumCulled: false });
}

const LOOKS = 7, TAPS = 14; // into the map: for what throws the shadow, and for its edge

class CascadesNode extends SunShadowNode {
  static get type() { return 'CascadesNode'; }

  setupRenderTarget(shadow, builder) {
    const width = shadow.mapSize.width * COUNT, height = shadow.mapSize.height, shadowMap = builder.createRenderTarget(width, height, { count: 0 });
    // (a target without colours has the size of its depths)
    Object.assign(shadow.depths.image, { width, height });
    shadow.depths.needsUpdate = true;
    shadowMap.depthTexture = shadow.depths;
    return { shadowMap, depthTexture: shadow.depths };
  }

  /** The hands right before the eye (js/hands.js, half of all triangles there) and what they hold (userData.held) throw their shadow into the nearest map only */
  getShadowRenderObjectFunction(renderer, shadow) {
    const draw = super.getShadowRenderObjectFunction(renderer, shadow);
    return (this._draw ||= (object, scene, camera, ...rest) => {
      const i = shadow._cameras.indexOf(camera);
      if (i > 0 && (object.isSkinnedMesh || object.userData.held || span(object) < SMALL[i] || close(object, shadow))) return;
      draw(object, scene, camera, ...rest);
    });
  }

  /** As three's own, but the last map may stay as it is: then only the others are wiped, each with a sheet as far off as can be */
  renderShadow(frame) {
    const { shadow, shadowMap, light } = this, { renderer, scene, camera } = frame, { width, height } = shadow.mapSize, keep = shadow.mayKeep(light, camera) && shadowMap.width === width * COUNT;
    shadow.keep = keep;
    shadow.updateMatrices(light, camera);
    shadowMap.setSize(width * COUNT, height);
    this._atlasSize.set(width * COUNT, height);
    const { name } = scene;
    scene.name = 'Shadow Map';
    renderer.autoClear = false;
    if (!keep) renderer.clear();
    for (let i = 0; i < (keep ? COUNT - 1 : COUNT); i++) {
      if (keep) {
        const draw = renderer.getRenderObjectFunction();
        shadowMap.viewport.set(width * i, 0, width, height);
        renderer.setRenderObjectFunction(null);
        _sheet ||= wipe();
        renderer.render(_sheet, _flat);
        renderer.setRenderObjectFunction(draw);
      }
      const v = shadow.getViewport(i);
      shadowMap.viewport.set(width * v.x, shadowMap.height - height * (v.y + v.w), width * v.z, height * v.w);
      renderer.render(scene, shadow.getCamera(i));
    }
    scene.name = name;
  }

  /** How much of the sun arrives at a place in the maps; size: see Cascades.sizes */
  soften(depthTexture, at, size) {
    const { soft } = this.shadow;
    return Fn(() => {
      const turn = interleavedGradientNoise(screenCoordinate.xy).mul(6.2831853).toVar(), out = float(0).toVar(), wide = float(1.6).toVar();
      const metre = vec2(size.z, size.w).div(size.x).toVar(); // a metre in the map
      If(soft.greaterThan(0.5), () => {
        // How far off, in the mean, is what stands between here and the sun? Looked for as far to the side as its half shadow may reach
        const sum = float(0).toVar(), many = float(0).toVar(), map = vec2(textureSize(textureLoad(depthTexture, ivec2(0))));
        for (let i = 0; i < LOOKS; i++) {
          const uv = at.xy.add(vogelDiskSample(int(i), int(LOOKS), turn).mul(metre).mul(0.11));
          const d = textureLoad(depthTexture, ivec2(uv.mul(map))).r.toVar(), closer = at.z.sub(d).mul(size.y).toVar();
          If(closer.greaterThan(0.03), () => { sum.addAssign(closer); many.addAssign(1); });
        }
        wide.assign(max(sum.div(max(many, 1)).mul(SUN_WIDE).div(size.x), 1.1).min(14));
      });
      const step = vec2(size.z, size.w).mul(wide).toVar();
      If(soft.greaterThan(0.5), () => {
        for (let i = 0; i < TAPS; i++) out.addAssign(texture(depthTexture, at.xy.add(vogelDiskSample(int(i), int(TAPS), turn).mul(step))).compare(at.z));
        out.mulAssign(1 / TAPS);
      }).Else(() => {
        for (let i = 0; i < 5; i++) out.addAssign(texture(depthTexture, at.xy.add(vogelDiskSample(int(i), int(5), turn).mul(step))).compare(at.z));
        out.mulAssign(1 / 5);
      });
      return out;
    })();
  }

  setupShadowFilter(builder, { depthTexture, shadowCoord, i }) {
    const { shadow } = this, size = uniform('vec4').setGroup(renderGroup).onRenderUpdate(() => shadow.sizes[i]);
    const inside = min(min(shadowCoord.x, shadowCoord.y), min(shadowCoord.x.oneMinus(), shadowCoord.y.oneMinus())).greaterThan(0).and(shadowCoord.z.lessThanEqual(1));
    return inside.select(this.soften(depthTexture, shadowCoord, size), float(1));
  }

  _setupCascades(builder) {
    builder.observer.hasNode = true;
    const { shadow, shadowMap } = this, bias = uniform(0).setGroup(renderGroup).onRenderUpdate(() => shadow.normalBias);
    const position = shadowPositionWorld, normal = normalWorld, depth = positionView.z.negate().toVar(), value = float(1).toVar('shadowValue');
    // (more of it where the sun runs along the cloth: there the points of the map are longer than its folds are deep, and it would throw spots on itself)
    const past = max(dot(normal, skyUniforms.uSunDir), 0).oneMinus(), slant = past.mul(past).mul(2.4).add(1).toVar();
    for (let i = COUNT - 1; i >= 0; i--) {
      const matrix = uniform('mat4').setGroup(renderGroup).onRenderUpdate(() => shadow.getMatrix(i)), range = uniform('vec4').setGroup(renderGroup).onRenderUpdate(() => shadow._cascadeData[i]);
      If(depth.greaterThanEqual(range.x).and(depth.lessThan(range.y)), () => {
        // (the closer the map, the closer to the thing its shadow may begin)
        const at = this.setupShadowCoord(builder, matrix.mul(vec4(position.add(normal.mul(bias.mul([0.35, 0.7, 1.6][i]).mul(slant))), 1)));
        value.assign(mix(this.setupShadowFilter(builder, { depthTexture: shadowMap.depthTexture, shadowCoord: at.toVar(), i }), value, smoothstep(range.z, range.y, depth)));
      });
    }
    // (under the mats of the souq the sun falls in as covers.js has it, steeper than it does: what stands in its true way must not take it off again)
    return mix(1, max(value, under().x.mul(uYard.oneMinus())), uniform(1).setGroup(renderGroup).onRenderUpdate(() => shadow.intensity));
  }
}

const RIM = 5;
/** What of the sun arrives at the surface that is drawn, 0 .. 1, with the slope of the surface: for engine/fine.js, which darkens only that part where something close stands in the way */
const sunArrives = property('float', 'SunArrives');

class CascadesLightNode extends SunLightNode {
  static get type() { return 'CascadesLightNode'; }

  setupShadowNode() { return this.near ? new NearShadowNode(this.light) : new CascadesNode(this.light); }

  get near() { return this.light.shadow instanceof NearShadow; } // (phones)

  setupDirect(builder) {
    const direct = super.setupDirect(builder), edge = max(dot(normalView, positionViewDirection), 0).oneMinus(), against = max(dot(positionViewDirection.negate(), direct.lightDirection), 0);
    // Against the light, hair, cloth and skin pass some of it on at their edges: a bright line round whoever stands before a low sun
    const rim = edge.mul(edge).mul(edge).mul(against.mul(against)).mul(smoothstep(0.75, 0.4, normalWorld.y)).mul(RIM), lightColor = vec3(direct.lightColor).mul(rim.add(1)).toVar();
    if (this.light.castShadow && !this.near) sunArrives.assign(dot(lightColor, LUMA).div(max(dot(this.full, LUMA), 1e-4)).mul(max(dot(normalView, direct.lightDirection), 0)));
    return { ...direct, lightColor };
  }

  /** The sun's light where nothing stands in the way */
  get full() { return (this._full ||= uniform(new THREE.Color()).setGroup(renderGroup).onRenderUpdate((_, self) => self.value.copy(this.light.color).multiplyScalar(this.light.intensity))); }
}

/** For any place in the air, not only on a surface: how much of the sun arrives there, from one look into the map. depth: m in front of the eye */
const sunAt = (shadow, place, depth) => {
  const out = float(1).toVar();
  for (let i = COUNT - 1; i >= 0; i--) {
    const matrix = uniform('mat4').setGroup(renderGroup).onRenderUpdate(() => shadow.getMatrix(i)), range = uniform('vec4').setGroup(renderGroup).onRenderUpdate(() => shadow._cascadeData[i]);
    If(depth.greaterThanEqual(range.x).and(depth.lessThan(range.y)), () => {
      const at = matrix.mul(vec4(place, 1)).xyz.toVar();
      out.assign(texture(shadow.depths, vec2(at.x, at.y.oneMinus())).compare(at.z));
    });
  }
  return out;
};
const LUMA = vec3(0.2126, 0.7152, 0.0722);

export { Cascades, CascadesLightNode, sunArrives, sunAt };

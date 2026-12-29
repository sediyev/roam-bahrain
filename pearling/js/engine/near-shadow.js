import * as THREE from 'three/webgpu';
import {
  Fn, If, dot, float, int, interleavedGradientNoise, ivec2, length, max, min, mix, normalWorld, positionWorld, renderGroup, screenCoordinate, shadowPositionWorld, smoothstep, texture, textureLoad, textureSize, uniform, vec2, vec4, vogelDiskSample
} from 'three/tsl';
import { SunLightShadow } from 'three/addons/lights/SunLightShadow.js';
import { SunShadowNode } from 'three/addons/lights/SunShadowNode.js';
import { skyUniforms } from './shading.js';

// The one shadow map of phones: only what moves or stands close by throws a shadow into it (people in their simplest shape, animals, boats,
// jars), on the ground just before the camera. The houses' shade is worked out once and costs nothing (engine/shade.js). Every shader looks
// into the map from the beginning, so that nothing has to be built again when a phone that cannot keep up stops filling it (engine/stage.js).

const SIZE = 1024, ROUND = 13.5, AHEAD = 10.5; // points a side; m round a place so far before the eye
const DOWN = 7, UP = 3.5; // m below and above the eye in which there is ground, or somebody to fall on
const TOWARDS = 70; // m towards the sun from which a shadow may come
const SUN_WIDE = 0.018, LOOKS = 3, TAPS = 7; // see engine/cascades.js
const HEAVY = 19000; // triangles: nothing larger than a boat is drawn for its shadow alone

const _dir = new THREE.Vector3(), _up = new THREE.Vector3(), _middle = new THREE.Vector3(), _zero = new THREE.Vector3(), _ahead = new THREE.Vector3(), _turn = new THREE.Matrix4(), _back = new THREE.Matrix4();

class NearShadow extends SunLightShadow {
  constructor() {
    super();
    this._viewportCount = 1;
    this._frameExtents.set(1, 1);
    this.mapSize.set(SIZE, SIZE);
    this.size = new THREE.Vector4(1, 1, 1, 0); // m across the map, m up it, m deep
    this.round = new THREE.Vector4(0, 0, 0, ROUND);
    this.strength = uniform(0).setGroup(renderGroup); // 0: nothing is drawn into it, and nobody looks into it either
    this.fresh = 4; // pictures in which everything is drawn into it, however far: so that its shaders are there before the chapter begins
    this.drawn = { calls: 0, triangles: 0 }; // (for tests/speed.cjs, which counts them apart)
    this.autoUpdate = false;
    this.every = 1; // 2: only for each second picture; 0: not at all (engine/stage.js, where a phone cannot keep up)
    this.count = 0;
    this.wanted = false;
    this.held = null; // 1 or 0: there, or left out, whatever else is wanted (js/check.js)
    this.empty = false; // nothing throws a shadow: then nothing may get darker by it (js/check.js)
  }

  /** Before each picture. wanted: is there a sun at all? It fades in and out, and costs nothing while it is out */
  tick(wanted) {
    this.wanted = wanted;
    const { strength } = this, to = wanted && this.every ? 1 : 0;
    if (this.held !== null) {
      strength.value = this.held;
      this.needsUpdate = this.held > 0;
      return;
    }
    strength.value = this.fresh > 0 ? 1 : to > strength.value ? Math.min(1, strength.value + 0.06) : Math.max(to, strength.value - 0.06);
    this.needsUpdate = this.fresh > 0 || (strength.value > 0 && ++this.count % Math.max(1, this.every) === 0);
    if (!this.needsUpdate) this.drawn.calls = this.drawn.triangles = 0;
  }

  updateMatrices(light, view) {
    if (view === undefined) return;
    const { mapSize, camera } = this, inset = 2 / mapSize.x, wide = this.fresh > 0 ? 400 : 1;
    this._viewports[0].set(0, 0, 1, 1);
    _dir.setFromMatrixPosition(light.matrixWorld).negate().normalize();
    _up.set(0, 1, 0);
    if (Math.abs(_dir.y) > 0.995) _up.set(0, 0, 1);
    _turn.lookAt(_zero, _dir, _up);
    view.getWorldDirection(_ahead).setY(0);
    if (_ahead.lengthSq() > 1e-4) _ahead.normalize();
    _middle.setFromMatrixPosition(view.matrixWorld).addScaledVector(_ahead, AHEAD);
    this.round.set(_middle.x, _middle.y, _middle.z, ROUND);
    _middle.y += (UP - DOWN) / 2;
    // The lower the sun, the flatter the ground lies before it: the map's points go where they are needed
    const high = -_dir.y, across = ROUND, up = ROUND * high + (UP + DOWN) / 2 * Math.sqrt(1 - high * high), px = 2 * across / mapSize.x, py = 2 * up / mapSize.y;
    _middle.applyMatrix4(_back.copy(_turn).transpose());
    _middle.x = Math.round(_middle.x / px) * px;
    _middle.y = Math.round(_middle.y / py) * py;
    _middle.z += TOWARDS;
    _middle.applyMatrix4(_turn);
    const cam = this._cameras[0];
    cam.position.copy(_middle);
    cam.quaternion.setFromRotationMatrix(_turn);
    cam.left = -across * wide; cam.right = across * wide; cam.top = up * wide; cam.bottom = -up * wide;
    cam.near = 0;
    cam.far = TOWARDS + ROUND + DOWN + 4;
    if (wide > 1) { cam.near = -900; cam.far = 900; }
    cam.coordinateSystem = camera.coordinateSystem;
    cam._reversedDepth = camera.reversedDepth;
    cam.updateProjectionMatrix();
    cam.updateMatrixWorld();
    this.size.set(2 * across, 2 * up, cam.far - cam.near, inset);
    this._updateMatrix(cam, this._matrices[0], this._frustums[0], this._viewports[0]);
  }
}

/** Is it worth a shadow of its own on a phone? People and animals have a simple shape for it (layer 1). A thing can say so itself: userData.near */
const light = (object) => {
  if (object.layers.mask & 2) return true;
  if (object.userData.near !== undefined) return object.userData.near;
  const { index, attributes } = object.geometry;
  return (object.userData.near = !object.isSkinnedMesh && (index ? index.count : attributes.position?.count ?? 0) / 3 * (object.count ?? 1) < HEAVY);
};

class NearShadowNode extends SunShadowNode {
  static get type() { return 'NearShadowNode'; }

  getShadowRenderObjectFunction(renderer, shadow) {
    const draw = super.getShadowRenderObjectFunction(renderer, shadow), { drawn } = shadow;
    return (this._draw ||= (object, scene, camera, geometry, ...rest) => {
      if (shadow.empty || !object.castShadow || !light(object)) return;
      drawn.calls++;
      drawn.triangles += (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3 * (object.count ?? 1);
      draw(object, scene, camera, geometry, ...rest);
    });
  }

  renderShadow(frame) {
    const { shadow } = this;
    shadow.drawn.calls = shadow.drawn.triangles = 0;
    super.renderShadow(frame);
    if (shadow.fresh > 0) shadow.fresh--;
  }

  _setupCascades(builder) {
    builder.observer.hasNode = true;
    const { shadow, shadowMap } = this, map = shadowMap.depthTexture, each = (type, get) => uniform(type).setGroup(renderGroup).onRenderUpdate(get);
    const matrix = each('mat4', () => shadow.getMatrix(0)), size = each('vec4', () => shadow.size), round = each('vec4', () => shadow.round);
    const place = shadowPositionWorld, facing = normalWorld, out = float(1).toVar('nearShadow'), { strength } = shadow;
    If(strength.greaterThan(0), () => {
      const here = smoothstep(1, 0.8, length(positionWorld.xz.sub(round.xz)).div(round.w)).mul(strength).toVar();
      If(here.greaterThan(0), () => {
        const slant = max(dot(facing, skyUniforms.uSunDir), 0).oneMinus().toVar(); // (cloth along the sun would throw spots on itself: the points of the map are longer on it than its folds are deep)
        const at = this.setupShadowCoord(builder, matrix.mul(vec4(place.add(facing.mul(slant.mul(slant).mul(0.045).add(0.022))), 1))).toVar(), metre = vec2(1).div(size.xy).toVar(), turn = interleavedGradientNoise(screenCoordinate.xy).mul(6.2831853).toVar();
        // How far off what stands in the sun is: the further, the softer its edge
        const sum = float(0).toVar(), many = float(0).toVar(), points = vec2(textureSize(textureLoad(map, ivec2(0))));
        for (let i = 0; i < LOOKS; i++) {
          const closer = at.z.sub(textureLoad(map, ivec2(at.xy.add(vogelDiskSample(int(i), int(LOOKS), turn).mul(metre).mul(0.09)).mul(points))).r).mul(size.z).toVar();
          If(closer.greaterThan(0.03), () => { sum.addAssign(closer); many.addAssign(1); });
        }
        const step = max(metre.mul(min(sum.div(max(many, 1)).mul(SUN_WIDE), 0.4)), vec2(1.15).div(points)).toVar(), sun = float(0).toVar();
        for (let i = 0; i < TAPS; i++) sun.addAssign(texture(map, at.xy.add(vogelDiskSample(int(i), int(TAPS), turn).mul(step))).compare(at.z));
        out.assign(mix(1, sun.div(TAPS), here));
      });
    });
    return out;
  }
}

export { NearShadow, NearShadowNode };
